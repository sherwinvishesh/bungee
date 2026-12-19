import { describe, expect, it } from 'vitest';
import { Turnstile } from '../src/engine/turnstile';

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Turnstile', () => {
  it('starts the second call only after the first has finished', async () => {
    const t = new Turnstile();
    const log: string[] = [];
    const a = t.pass(async () => {
      log.push('a start');
      await tick(20);
      log.push('a end');
      return 'a';
    });
    const b = t.pass(async () => {
      log.push('b start');
      return 'b';
    });
    expect(await Promise.all([a, b])).toEqual(['a', 'b']);
    expect(log).toEqual(['a start', 'a end', 'b start']);
  });

  it('lets the next call through after one fails, and gives each its own error', async () => {
    const t = new Turnstile();
    const a = t.pass(() => Promise.reject(new Error('first')));
    const b = t.pass(async () => 'second');
    await expect(a).rejects.toThrow('first');
    await expect(b).resolves.toBe('second');
  });
});
