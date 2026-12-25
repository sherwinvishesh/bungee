import { describe, expect, it } from 'vitest';
import { saidRetryMs } from '../src/shared/http';

describe('the wait a vendor puts only in its words', () => {
  it('is read in seconds, minutes and milliseconds', () => {
    expect(saidRetryMs('Please retry in 39.5s.')).toBe(39_500);
    expect(saidRetryMs('Please try again in 1m2s.')).toBe(62_000);
    expect(saidRetryMs('Try again in 850ms.')).toBe(850);
    expect(saidRetryMs('Please retry after 20 seconds')).toBe(20_000);
    expect(saidRetryMs('Try again in 2m')).toBe(120_000);
  });

  it('is nothing when no time is given', () => {
    for (const s of ['', 'Try again in a moment.', 'You exceeded your current quota.', 'Retry in the morning']) expect(saidRetryMs(s), s).toBeNull();
  });
});
