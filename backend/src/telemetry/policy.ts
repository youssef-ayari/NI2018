import type { DataSource, TelemetryKind } from '../generated/prisma/enums';
import type { TelemetryDevice } from '../generated/prisma/client';

export const signalLevels = ['UNKNOWN', 'NORMAL', 'WARNING', 'DANGER', 'CRITICAL'] as const;
export type SignalLevel = typeof signalLevels[number];
export const connectivityLevels = ['UNKNOWN', 'ONLINE', 'STALE', 'OFFLINE', 'DISABLED'] as const;
export const alertLevels = ['WARNING', 'DANGER', 'CRITICAL'] as const;
export const freshnessMs = 120_000;
export const offlineMs = 300_000;

export function deviceConnectivity(device: Pick<TelemetryDevice, 'enabled' | 'lastSeenAt'>, now: Date) {
  if (!device.enabled) return 'DISABLED';
  if (!device.lastSeenAt) return 'UNKNOWN';
  const age = now.getTime() - device.lastSeenAt.getTime();
  return age >= offlineMs ? 'OFFLINE' : age >= freshnessMs ? 'STALE' : 'ONLINE';
}

type Rule = {
  label: string;
  test: (value: unknown) => SignalLevel;
  simulated?: boolean;
  sustained?: boolean;
};
const bands = (warning: number, danger: number, critical: number, low = false) => (value: unknown): SignalLevel => {
  if (typeof value !== 'number') return 'UNKNOWN';
  const reached = (limit: number) => low ? value <= limit : value >= limit;
  return reached(critical) ? 'CRITICAL' : reached(danger) ? 'DANGER' : reached(warning) ? 'WARNING' : 'NORMAL';
};
const rules: Partial<Record<TelemetryKind, Record<string, Rule>>> = {
  WEATHER: {
    temperatureC: { label: 'Heat', test: bands(35, 40, 45), sustained: true },
    humidityPercent: { label: 'Low humidity', test: bands(15, 10, 5, true) },
    windKph: { label: 'High wind', test: bands(45, 60, 85) },
  },
  HEALTH: {
    heartRateBpm: { label: 'Simulated high heart rate', test: bands(125, 145, 165), simulated: true },
    bodyTemperatureC: { label: 'Simulated body temperature', test: bands(38, 39, 40), simulated: true },
  },
  STATUS: {
    batteryPercent: { label: 'Low battery', test: bands(35, 20, 10, true) },
    fuelPercent: { label: 'Low fuel', test: bands(35, 20, 10, true) },
    operational: { label: 'Equipment fault', test: value => value === false ? 'DANGER' : value === true ? 'NORMAL' : 'UNKNOWN' },
    robotState: { label: 'Robot status', test: value => value === 'OFFLINE' ? 'DANGER' : value === 'MAINTENANCE' ? 'WARNING' : value === 'READY' || value === 'IN_USE' ? 'NORMAL' : 'UNKNOWN' },
  },
};

export const readingOrder = [{ observedAt: 'desc' as const }, { eventId: 'desc' as const }];
type PreparedRule = { signal: string; label: string; sustained: boolean; simulated: boolean; test: Rule['test'] };
// Readings arrive continuously: flatten each kind once instead of rebuilding the
// same entries and default flags on every assessment.
const preparedRules = Object.fromEntries(
  Object.entries(rules).map(([kind, bySignal]) => [kind, Object.entries(bySignal ?? {}).map(([signal, rule]): PreparedRule => ({
    signal, label: rule.label, sustained: rule.sustained ?? false, simulated: rule.simulated ?? false, test: rule.test,
  }))]),
) as Partial<Record<TelemetryKind, PreparedRule[]>>;
export function assessReading(kind: TelemetryKind, payload: unknown, source: DataSource, fresh: boolean) {
  const values = payload as Record<string, unknown>;
  return (preparedRules[kind] ?? []).map(rule => ({
    signal: rule.signal, label: rule.label, sustained: rule.sustained,
    severity: fresh && (!rule.simulated || source === 'SIMULATED') ? rule.test(values[rule.signal]) : 'UNKNOWN' as const,
  }));
}
