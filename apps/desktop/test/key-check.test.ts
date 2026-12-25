import { ProviderError, type TurnEvent } from '@bungee/core';
import { describe, expect, it } from 'vitest';
import { checkKey } from '../src/engine/key-check';

/** A model whose stream gives these events, or throws this error first. */
function model(out: TurnEvent[] | Error) {
  return {
    stream: () => ({
      async *[Symbol.asyncIterator]() {
        if (out instanceof Error) throw out;
        yield* out;
      },
    }),
  };
}

const signal = new AbortController().signal;

describe('checking a key just saved', () => {
  it('says it works only when the model answered', async () => {
    const c = await checkKey(model([{ type: 'text', delta: 'ok' }, { type: 'done', stop: 'end', problem: null }]), signal);
    expect(c).toEqual({ ok: true, checked: true, message: '' });
  });

  it.each([
    ['auth', 'OpenAI turned the key down. Check it and paste it again.'],
    ['quota', 'This OpenAI account has no credit left.'],
    ['model-missing', 'This key cannot use gpt-6-luna.'],
  ] as const)('reports a %s problem as the key’s, with the provider’s words', async (code, message) => {
    expect(await checkKey(model(new ProviderError(code, message)), signal)).toEqual({ ok: false, checked: true, message, ...(code === 'auth' ? { paste: true } : {}) });
  });

  it.each(['network', 'timeout', 'server', 'rate-limit'] as const)('after a %s error, says the key could not be checked, not that it works', async (code) => {
    const c = await checkKey(model(new ProviderError(code, `Could not reach OpenAI (${code}).`)), signal);
    expect(c).toEqual({ ok: true, checked: false, message: `Could not reach OpenAI (${code}).` });
  });

  it('treats an unexpected error as unchecked, with a plain message', async () => {
    const c = await checkKey(model(new TypeError('fetch failed')), signal);
    expect(c).toEqual({ ok: true, checked: false, message: 'The check did not finish.' });
  });
});
