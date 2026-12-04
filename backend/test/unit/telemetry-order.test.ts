import { describe, expect, it } from 'vitest';
import { readingOrder } from '../../src/telemetry/policy';

describe('telemetry alert queries', () => {
  it('reads the most recent event first', () => {
    expect(readingOrder).toEqual([{ observedAt: 'desc' }, { eventId: 'desc' }]);
  });

  it('keeps the shared reading order immutable', () => {
    expect(Object.isFrozen(readingOrder)).toBe(true);
  });
});
