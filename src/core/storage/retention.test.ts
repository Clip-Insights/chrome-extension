import { describe, expect, it } from 'vitest';
import { isPurgeDue, purgeRange, RETENTION_MS } from './retention';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

/** IndexedDB array-key order for `[status, createdAt]`, enough to test the range. */
function inRange(key: [string, number], cutoff: number): boolean {
  const { lower, upper, upperOpen } = purgeRange(cutoff);
  const cmp = (a: [string, number], b: [string, number]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]);
  return cmp(key, lower) >= 0 && (upperOpen ? cmp(key, upper) < 0 : cmp(key, upper) <= 0);
}

describe('purgeRange', () => {
  const cutoff = NOW - RETENTION_MS;

  it('selects local records created before the cutoff', () => {
    expect(inRange(['local', cutoff - 1], cutoff)).toBe(true);
    expect(inRange(['local', 0], cutoff)).toBe(true);
    expect(inRange(['local', -5], cutoff)).toBe(true);
  });

  it('keeps local records at or after the cutoff', () => {
    expect(inRange(['local', cutoff], cutoff)).toBe(false);
    expect(inRange(['local', NOW], cutoff)).toBe(false);
  });

  it('never selects pending, synced or error records, however old', () => {
    for (const status of ['pending', 'synced', 'error']) {
      expect(inRange([status, 0], cutoff)).toBe(false);
      expect(inRange([status, cutoff - DAY], cutoff)).toBe(false);
    }
  });

  it('is five days by default', () => {
    expect(RETENTION_MS).toBe(5 * DAY);
  });
});

describe('isPurgeDue', () => {
  it('is due when no purge has run yet', () => {
    expect(isPurgeDue(undefined, NOW)).toBe(true);
    expect(isPurgeDue(null, NOW)).toBe(true);
    expect(isPurgeDue('', NOW)).toBe(true);
  });

  it('is due when the stored value is corrupt', () => {
    expect(isPurgeDue('not-a-number', NOW)).toBe(true);
    expect(isPurgeDue(Number.NaN, NOW)).toBe(true);
    expect(isPurgeDue({}, NOW)).toBe(true);
  });

  it('is not due within a day of the last purge', () => {
    expect(isPurgeDue(NOW, NOW)).toBe(false);
    expect(isPurgeDue(NOW - DAY + 1, NOW)).toBe(false);
    // Values written as strings by older code still count.
    expect(isPurgeDue(String(NOW - DAY + 1), NOW)).toBe(false);
  });

  it('is due exactly one day after the last purge, and later', () => {
    expect(isPurgeDue(NOW - DAY, NOW)).toBe(true);
    expect(isPurgeDue(NOW - 10 * DAY, NOW)).toBe(true);
  });

  it('is due when the last purge is in the future (clock moved back)', () => {
    expect(isPurgeDue(NOW + DAY, NOW)).toBe(true);
  });
});
