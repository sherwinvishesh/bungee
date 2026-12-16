// Ollama on this computer, for real. Skipped when Ollama is not running.
// Uses whatever model BUNGEE_OLLAMA_MODEL names (default qwen3-vl:2b).

import { describe, expect, it } from 'vitest';
import { ProviderError } from '@bungee/core';
import { OllamaProvider } from '../../src/ollama';
import { collect, record, signupRequest } from './helpers';

const model = process.env.BUNGEE_OLLAMA_MODEL ?? 'qwen3-vl:2b-instruct';
const running = await fetch('http://127.0.0.1:11434/api/version', { signal: AbortSignal.timeout(1000) }).then(
  (r) => r.ok,
  () => false,
);
const live = describe.skipIf(!running);

live(`Ollama ${model}, live`, () => {
  const p = new OllamaProvider({ model, contextTokens: 8192 });

  it('fills in the sign-up form as valid actions', async () => {
    const r = await collect(p, signupRequest());
    record('ollama', model, 'signup', r.usage);
    const actions = r.events.flatMap((e) => (e.type === 'action' ? [e.action] : []));
    console.log(`signup: ${JSON.stringify(actions)}; text ${JSON.stringify(r.text.slice(0, 600))}; first action ${r.firstActionMs} ms, total ${r.totalMs} ms`);
    expect(r.events.filter((e) => e.type === 'bad-action')).toEqual([]);
    // Small models often give one step per reply; the engine loops. Every step must be on screen.
    expect(actions.length).toBeGreaterThan(0);
    for (const a of actions) if ('ref' in a && a.ref) expect(['e2', 'e3', 'e4', 'e5', 'e6']).toContain(a.ref);
    expect(actions.some((a) => a.do === 'fill' && ((a.ref === 'e2' && /Ada Lovelace/.test(a.text)) || (a.ref === 'e3' && a.text === 'ada@example.com')))).toBe(true);
    expect(r.usage?.costUsd).toBe(0);
  }, 180_000);

  it('stops within 100 ms when cancelled mid-reply', async () => {
    const ac = new AbortController();
    let abortedAt = 0;
    let last: unknown = null;
    for await (const e of p.stream(signupRequest(), ac.signal)) {
      last = e;
      if (e.type === 'text' && !abortedAt) {
        abortedAt = performance.now();
        ac.abort();
      }
    }
    const took = performance.now() - abortedAt;
    console.log(`cancel: ${took.toFixed(1)} ms`);
    expect(last).toMatchObject({ type: 'done', stop: 'aborted' });
    expect(took).toBeLessThan(100);
  }, 120_000);

  it('refuses up front a request that would not fit, rather than letting the start be dropped', async () => {
    const small = new OllamaProvider({ model, contextTokens: 512 });
    const err = await collect(small, signupRequest()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).code).toBe('context-too-long');
  });

  it('a missing model says how to get it', async () => {
    const err = await collect(new OllamaProvider({ model: 'bungee-no-such-model:1b' }), signupRequest()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).code).toBe('model-missing');
    expect((err as Error).message).toMatch(/ollama pull bungee-no-such-model:1b/);
  });

  it('probes what the model can do', async () => {
    const caps = await p.probe(new AbortController().signal);
    console.log(`probe: ${JSON.stringify(caps)}`);
    expect(caps.contextWindow).toBeGreaterThan(8000);
    expect(caps.structuredOutput).toBe('json-schema');
  }, 240_000);

  it('a text-only model is marked as such', async () => {
    const caps = await new OllamaProvider({ model: 'llama3.2:1b' }).probe(new AbortController().signal);
    console.log(`text-only probe: ${JSON.stringify(caps)}`);
    expect(caps.vision).toBe(false);
  }, 240_000);
});
