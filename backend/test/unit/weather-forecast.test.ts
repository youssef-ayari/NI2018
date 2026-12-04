import { describe, expect, it } from 'vitest';

// The service imports the validated app config, so provide the minimal test values
// before loading it. Unit tests never open a database connection.
process.env.DATABASE_URL ??= 'postgresql://test:test@127.0.0.1:5432/explorer_test';
process.env.JWT_ACCESS_SECRET ??= 'test-only-secret-that-is-long-enough-1234567890';
process.env.FRONTEND_URL ??= 'http://localhost:5173';
const { forecastIndexes, WEATHER_ALERTS } = await import('../../src/field/weather.service');

const now = Date.parse('2026-01-01T12:00:00Z');
const times = Array.from({ length: 30 }, (_, index) => (now + (index - 2) * 3600_000) / 1000);

describe('weather forecast window', () => {
  it('keeps the next 24 hours from the first point at or after now', () => {
    expect(forecastIndexes(times, now)).toEqual(Array.from({ length: 24 }, (_, index) => index + 2));
    expect(forecastIndexes(times, now, 3)).toEqual([2, 3, 4]);
    expect(forecastIndexes([now / 1000 - 1], now)).toEqual([]);
  });

  it('keeps the shared weather alert thresholds immutable', () => {
    expect(Object.isFrozen(WEATHER_ALERTS)).toBe(true);
  });
});
