import { describe, expect, it } from 'vitest';
import { isPurgeDue } from './retention';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

describe('isPurgeDue', () => {
  it('is due when no purge has run yet', () => {
    expect(isPurgeDue(null, NOW)).toBe(true);
    expect(isPurgeDue('', NOW)).toBe(true);
  });

  it('is due when the stored value is corrupt', () => {
    expect(isPurgeDue('not-a-number', NOW)).toBe(true);
  });

  it('is not due within a day of the last purge', () => {
    expect(isPurgeDue(String(NOW), NOW)).toBe(false);
    expect(isPurgeDue(String(NOW - DAY + 1), NOW)).toBe(false);
  });

  it('is due exactly one day after the last purge, and later', () => {
    expect(isPurgeDue(String(NOW - DAY), NOW)).toBe(true);
    expect(isPurgeDue(String(NOW - 10 * DAY), NOW)).toBe(true);
  });

  it('is due when the last purge is in the future (clock moved back)', () => {
    expect(isPurgeDue(String(NOW + DAY), NOW)).toBe(true);
  });
});
