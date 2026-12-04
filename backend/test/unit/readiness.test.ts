import { describe, expect, it } from 'vitest';
import type { Prisma } from '../../src/generated/prisma/client';
import { readiness, tripInclude } from '../../src/work/readiness';

const now = new Date('2026-01-01T12:00:00Z');
const checkedAt = new Date('2026-01-01T09:00:00Z');
const gear = (category: string, batteryLevel: number | null) => ({
  id: 'g-' + category, explorerId: 'e1', name: category, category, status: 'OPERATIONAL',
  batteryLevel, operational: true, lastCheckedAt: checkedAt, source: 'MANUAL', updatedAt: checkedAt,
});
const item = (category: string, required: boolean, checked: boolean, batteryLevel: number | null) => ({
  id: 'i-' + category, checklistId: 'c1', explorerId: 'e1', equipmentId: 'g-' + category,
  name: category, category, required, checked, operational: true, quantity: 1, unit: null, notes: null,
  connectorVerified: true, verifiedAt: checkedAt, equipment: gear(category, batteryLevel),
});
const trip = {
  id: 'c1', explorerId: 'e1', name: 'Desert crossing', departureAt: new Date('2026-01-02T00:00:00Z'),
  durationHours: 4, difficulty: 'EASY', status: 'NOT_EVALUATED', readiness: null, evaluatedAt: null, createdAt: now,
  items: [item('COMMUNICATION', true, true, 80), item('SAFETY', true, true, null), item('GENERAL', false, false, null)],
} as unknown as Prisma.ChecklistGetPayload<{ include: typeof tripInclude }>;
const stock = [
  { type: 'WATER', unit: 'L', currentQuantity: 5, source: 'MANUAL' },
  { type: 'FOOD', unit: 'portion', currentQuantity: 2, source: 'MANUAL' },
] as unknown as Parameters<typeof readiness>[1];

describe('departure readiness', () => {
  it('stays ready and counts checked items without a second filter', () => {
    const result = readiness(trip, stock, now);
    expect(result.ready).toBe(true);
    expect(result.completionPercent).toBe(67);
    expect(result.provisions).toEqual([
      { type: 'WATER', unit: 'L', required: 2, available: 5 },
      { type: 'FOOD', unit: 'portion', required: 1, available: 2 },
    ]);
  });

  it('keeps the shared checklist include immutable', () => {
    expect(Object.isFrozen(tripInclude)).toBe(true);
  });
});
