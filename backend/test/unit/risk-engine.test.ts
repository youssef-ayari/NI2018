import { describe, expect, it } from 'vitest';
import { evaluateRisk, RISK_CONFIG } from '../../src/field/risk-engine';

const at = new Date('2026-01-01T12:00:00Z');
const input = {
  weather: { id: 'w', source: 'EXTERNAL', temperature: 32, humidity: 40, windSpeed: 10, observedAt: at },
  health: { id: 'h', source: 'MANUAL', fatigueLevel: 2, hydrationLevel: 8, recordedAt: at },
  activity: { id: 'a', source: 'MANUAL', recordedAt: at },
  hazards: [
    { id: 'old', source: 'MANUAL', severity: 'CRITICAL', status: 'RESOLVED', observedAt: at },
    { id: 'warn', source: 'MANUAL', severity: 'WARNING', status: 'ACTIVE', observedAt: at },
    { id: 'danger', source: 'MANUAL', severity: 'DANGER', status: 'ACTIVE', observedAt: at },
  ],
};

describe('risk snapshots', () => {
  it('keeps the highest active fresh hazard without counting resolved ones', () => {
    const snapshot = evaluateRisk(input, at);
    expect(snapshot.factors.find(factor => factor.name === 'hazards')?.score).toBe(65);
    expect(snapshot.dataQuality.ignoredHazardCount).toBe(1);
  });

  it('keeps the demo risk configuration immutable', () => {
    expect(Object.isFrozen(RISK_CONFIG)).toBe(true);
  });
});
