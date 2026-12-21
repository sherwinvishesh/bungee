import { describe, expect, it } from 'vitest';
import { achieved, beyond, MEASURED, type MeasuredFile } from '../src/shared/measured';

const file: MeasuredFile = {
  longFrom: 4,
  models: [
    { model: 'openai:small', round: 'Round 0', date: '2026-01-02', pass: [50, 100], long: [4, 20] },
    { model: 'openai:large', round: 'Round 0', date: '2026-01-02', pass: [70, 100], long: [12, 20] },
    { model: 'openai:untried', round: 'Round 0', date: '2026-01-02', pass: [1, 2], long: [0, 2] },
    { model: 'anthropic:other', round: 'Round 0', date: '2026-01-02', pass: [90, 100], long: [19, 20] },
  ],
};

describe('what Bungee says about a model', () => {
  it('tells what the model did in the tests, and says when it was never tested', () => {
    expect(achieved('openai', 'small', file)).toBe('In Bungee’s own tests, small finished 50 of 100 practice runs, and 4 of 20 with 4 actions or more.');
    expect(achieved('openai', 'new-one', file)).toBe('Bungee has not been tested with new-one yet.');
    // The same name at another provider is another model.
    expect(achieved('openai-compatible', 'small', file)).toContain('has not been tested');
    expect(achieved('openai', 'small', { longFrom: 4, models: [] })).toBe('');
  });

  it('speaks up on a long task only when the model usually fails those, and names a better one of the same provider', () => {
    expect(beyond('openai', 'small', 3, file)).toBeNull();
    expect(beyond('openai', 'small', 4, file)).toBe('Long tasks are hard for small: it finished 4 of 20 in Bungee’s tests. large finished 12 of 20. You can change the model in Settings.');
    expect(beyond('openai', 'large', 40, file)).toBeNull();
    expect(beyond('openai', 'new-one', 40, file)).toBeNull();
    // Two runs prove nothing.
    expect(beyond('openai', 'untried', 40, file)).toBeNull();
  });

  it('ships a readable file', () => {
    expect(MEASURED.longFrom).toBeGreaterThan(1);
    for (const m of MEASURED.models) expect(m.pass[0] <= m.pass[1] && m.long[0] <= m.long[1] && m.long[1] <= m.pass[1]).toBe(true);
  });
});
