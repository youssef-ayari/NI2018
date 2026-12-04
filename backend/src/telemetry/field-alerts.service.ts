import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Prisma, TelemetryDevice } from '../generated/prisma/client';
import { lockExplorer } from '../field/scope.service';
import { NotificationsGateway } from '../notifications.gateway';
import { PrismaService } from '../prisma.service';
import { remindHydration } from './hydration';
import { assessReading, deviceConnectivity, freshnessMs, readingOrder, signalLevels, type SignalLevel } from './policy';

type Signal = { signal: string; label: string; severity: SignalLevel };
const rank = (level: SignalLevel | 'INFO') => level === 'INFO' ? 0 : signalLevels.indexOf(level);

@Injectable()
export class FieldAlertsService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(private db: PrismaService, private gateway: NotificationsGateway) {}

  onModuleInit() {
    this.timer = setInterval(() => { void this.tick().catch(() => console.warn('Telemetry alert pass unavailable')); }, 60_000);
  }

  onModuleDestroy() { clearInterval(this.timer); }

  async tick(now = new Date()) {
    if (this.running) return;
    this.running = true;
    try {
      let cursor: string | undefined;
      for (;;) {
        const profiles = await this.db.explorerProfile.findMany({
          where: { user: { isActive: true, role: 'EXPLORER' }, devices: { some: { enabled: true } } },
          select: { id: true, userId: true }, orderBy: { id: 'asc' }, take: 100,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });
        for (const profile of profiles) {
          const changed = await this.db.$transaction(async tx => {
            await lockExplorer(tx, profile.id);
            const devices = await tx.telemetryDevice.findMany({ where: { explorerId: profile.id, enabled: true } });
            const staff = await tx.explorerAssignment.findMany({
              where: { explorerId: profile.id, revokedAt: null, operator: { isActive: true, role: 'COMMAND_CENTER' } },
              select: { operatorId: true },
            });
            // The same staff list is reused for every signal of every device:
            // map it once per profile instead of once per alert.
            const staffIds = staff.map(item => item.operatorId);
            let updated = await remindHydration(tx, profile.id, profile.userId, now);
            for (const device of devices) {
              const signals = await this.signals(tx, device, now);
              for (const signal of signals) {
                if (await this.updateEpisode(tx, device, signal, profile.userId, staffIds, now)) updated = true;
              }
            }
            return updated;
          }, { timeout: 15_000 });
          if (changed) void this.gateway.publish(profile.id, 'telemetry.updated').catch(() => undefined);
        }
        if (profiles.length < 100) break;
        cursor = profiles.at(-1)?.id;
      }
    } finally { this.running = false; }
  }

  private async signals(tx: Prisma.TransactionClient, device: TelemetryDevice, now: Date): Promise<Signal[]> {
    const connectivity = deviceConnectivity(device, now);
    const signals: Signal[] = [{
      signal: 'connectivity', label: 'Device offline',
      severity: connectivity === 'OFFLINE' ? 'WARNING' : connectivity === 'ONLINE' ? 'NORMAL' : 'UNKNOWN',
    }];
    if (connectivity !== 'ONLINE') return signals;
    const kinds = device.capabilities.filter(kind => kind === 'WEATHER' || kind === 'HEALTH' || kind === 'STATUS');
    const readings = await Promise.all(kinds.map(kind => tx.telemetryEvent.findFirst({
      where: { deviceId: device.id, kind, observedAt: { gte: new Date(+now - freshnessMs), lte: now } }, orderBy: readingOrder,
    })));
    for (const reading of readings) {
      if (!reading) continue;
      for (const signal of assessReading(reading.kind, reading.payload, reading.source, true)) {
        if (signal.sustained && rank(signal.severity) >= rank('WARNING')) {
          const earlier = await tx.telemetryEvent.findFirst({
            where: { deviceId: device.id, kind: reading.kind, observedAt: { gte: new Date(+now - freshnessMs), lte: new Date(+reading.observedAt - 30_000) } },
            orderBy: readingOrder,
          });
          if (!earlier || !assessReading(earlier.kind, earlier.payload, earlier.source, true)
            .some(previous => previous.signal === signal.signal && rank(previous.severity) >= rank('WARNING'))) continue;
        }
        signals.push(signal);
      }
    }
    return signals;
  }

  private async updateEpisode(tx: Prisma.TransactionClient, device: TelemetryDevice, signal: Signal, owner: string, staff: string[], now: Date) {
    const { severity, label } = signal;
    if (severity === 'UNKNOWN') return false;
    const key = { deviceId: device.id, signal: signal.signal };
    const where = { deviceId_signal: key };
    const previous = await tx.deviceAlertEpisode.findUnique({ where });
    if (severity === 'NORMAL') {
      if (!previous || previous.closedAt) return false;
      await tx.deviceAlertEpisode.update({ where, data: { closedAt: now, updatedAt: now } });
      return true;
    }
    if (previous && !previous.closedAt && rank(severity) <= rank(previous.severity)) return false;
    const data = { severity, label, updatedAt: now, closedAt: null, openedAt: previous?.closedAt ? now : previous?.openedAt ?? now };
    await tx.deviceAlertEpisode.upsert({ where, create: { ...key, ...data }, update: data });
    for (const userId of new Set([owner, ...(severity === 'WARNING' ? [] : staff)])) {
      await tx.notification.create({ data: {
        userId, title: label, message: device.source + ' device alert. See Equipment for details.',
        severity, type: 'telemetry.alert', deliveries: { create: {} },
      } });
    }
    return true;
  }
}
