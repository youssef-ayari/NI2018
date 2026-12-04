import { describe, expect, it } from 'vitest';
import { assessReading, connectivityLevels, deviceConnectivity, signalLevels } from '../../src/telemetry/policy';

const signal = (payload: Record<string, unknown>, key: string) =>
  assessReading('STATUS', payload, 'EXTERNAL', true).find(item => item.signal === key)?.severity;

describe('telemetry severity', () => {
  it.each([[36, 'NORMAL'], [35, 'WARNING'], [20, 'DANGER'], [10, 'CRITICAL'], [undefined, 'UNKNOWN']])(
    'classifies %s percent fuel as %s', (fuelPercent, severity) => {
      expect(signal({ fuelPercent }, 'fuelPercent')).toBe(severity);
    },
  );

  it('preserves an explicit equipment fault without treating a missing field as a fault', () => {
    expect(signal({ operational: false }, 'operational')).toBe('DANGER');
    expect(signal({}, 'operational')).toBe('UNKNOWN');
  });

  it('limits the high heart rate demonstration to fresh simulated observations', () => {
    const reading = { heartRateBpm: 166 };
    expect(assessReading('HEALTH', reading, 'SIMULATED', true)[0]?.severity).toBe('CRITICAL');
    expect(assessReading('HEALTH', reading, 'EXTERNAL', true)[0]?.severity).toBe('UNKNOWN');
    expect(assessReading('HEALTH', reading, 'SIMULATED', false)[0]?.severity).toBe('UNKNOWN');
  });

  it('distinguishes an unseen device, stale connection, offline connection, and administrative disable', () => {
    const now = new Date('2026-01-01T12:00:00Z');
    expect(deviceConnectivity({ enabled: true, lastSeenAt: null }, now)).toBe('UNKNOWN');
    expect(deviceConnectivity({ enabled: true, lastSeenAt: new Date(+now - 119_999) }, now)).toBe('ONLINE');
    expect(deviceConnectivity({ enabled: true, lastSeenAt: new Date(+now - 120_000) }, now)).toBe('STALE');
    expect(deviceConnectivity({ enabled: true, lastSeenAt: new Date(+now - 300_000) }, now)).toBe('OFFLINE');
    expect(deviceConnectivity({ enabled: false, lastSeenAt: now }, now)).toBe('DISABLED');
  });
});

describe('telemetry contracts', () => {
  it('keeps the ordered severity and connectivity levels immutable', () => {
    expect(Object.isFrozen(signalLevels)).toBe(true);
    expect(Object.isFrozen(connectivityLevels)).toBe(true);
  });
});
