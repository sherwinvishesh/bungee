// OpenAI, for real. Needs OPENAI_API_KEY; skipped without it.
// Each test costs a fraction of a cent with the default model.

import { describe, expect, it } from 'vitest';
import { ProviderError, type ModelAction } from '@bungee/core';
import { OpenAIProvider } from '../../src/openai';
import { collect, median, record, signupRequest } from './helpers';

const key = process.env.OPENAI_API_KEY ?? '';
const model = process.env.BUNGEE_OPENAI_MODEL ?? 'gpt-6-luna';
const live = describe.skipIf(!key);

function provider(m = model) {
  return new OpenAIProvider({ apiKey: key, model: m });
}

live(`OpenAI ${model}, live`, () => {
  it('fills in the sign-up form in one reply, as valid actions', async () => {
    const r = await collect(provider(), signupRequest());
    record('openai', model, 'signup', r.usage);
    const actions = r.events.flatMap((e) => (e.type === 'action' ? [e.action] : []));
    const bad = r.events.filter((e) => e.type === 'bad-action');
    expect(bad).toEqual([]);
    const fills = actions.filter((a): a is Extract<ModelAction, { do: 'fill' }> => a.do === 'fill');
    expect(fills.map((f) => f.ref).sort()).toEqual(['e2', 'e3']);
    expect(fills.find((f) => f.ref === 'e2')?.text).toMatch(/Ada Lovelace/);
    expect(fills.find((f) => f.ref === 'e3')?.text).toBe('ada@example.com');
    expect(actions.some((a) => a.do === 'select' && a.ref === 'e4' && /pro/i.test(a.option))).toBe(true);
    expect(r.usage?.inputTokens).toBeGreaterThan(500);
    expect(r.usage?.costUsd).toBeGreaterThan(0);
    expect(r.events.at(-1)).toMatchObject({ type: 'done', stop: 'end', problem: null });
    console.log(`signup: ${actions.length} actions, first action ${r.firstActionMs} ms, total ${r.totalMs} ms, $${r.usage?.costUsd?.toFixed(6)}`);
  });

  it('asks a question instead of guessing when the request is unclear', async () => {
    const r = await collect(provider(), signupRequest('Sign me up.'));
    record('openai', model, 'ask', r.usage);
    const actions = r.events.flatMap((e) => (e.type === 'action' ? [e.action] : []));
    expect(actions.some((a) => a.do === 'ask')).toBe(true);
    expect(actions.some((a) => a.do === 'fill' && a.ref === 'e2' && a.text.trim() !== '')).toBe(false);
  });

  it('hands over the first action before the reply has finished', async () => {
    const r = await collect(provider(), signupRequest());
    record('openai', model, 'streaming', r.usage);
    const firstAction = r.events.findIndex((e) => e.type === 'action');
    const lastText = r.events.map((e) => e.type).lastIndexOf('text');
    expect(firstAction).toBeGreaterThan(-1);
    expect(firstAction).toBeLessThan(lastText);
  });

  it('stops within 100 ms when cancelled mid-reply', async () => {
    const ac = new AbortController();
    const p = provider();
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
    expect(abortedAt).toBeGreaterThan(0);
    expect(last).toMatchObject({ type: 'done', stop: 'aborted' });
    expect(took).toBeLessThan(100);
    console.log(`cancel: stream ended ${took.toFixed(1)} ms after abort`);
  });

  it('reports a reply cut short by the output limit', async () => {
    const r = await collect(provider(), { ...signupRequest(), maxOutputTokens: 16 });
    record('openai', model, 'length', r.usage);
    expect(r.events.at(-1)).toMatchObject({ type: 'done', stop: 'length' });
  });

  it('first action median over five runs', async () => {
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await collect(provider(), signupRequest());
      record('openai', model, 'latency', r.usage);
      if (r.firstActionMs !== null) times.push(r.firstActionMs);
    }
    console.log(`first action ms: ${times.join(', ')}; median ${median(times)}`);
    expect(times.length).toBe(5);
  });

  it('probes vision, tools, structured output and timing', async () => {
    const caps = await provider().probe(new AbortController().signal);
    console.log(`probe: ${JSON.stringify(caps)}`);
    expect(caps.vision).toBe(true);
    expect(caps.tools).toBe(true);
    expect(caps.structuredOutput).toBe('json-schema');
    expect(caps.firstTokenMs).toBeGreaterThan(0);
  });

  it('a rejected key gives a message a person can act on and is sent once', async () => {
    const p = new OpenAIProvider({ apiKey: 'sk-bungee-test-not-a-real-key-000000000000', model });
    const err = await collect(p, signupRequest()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ code: 'auth', attempts: 1 });
    expect((err as Error).message).toMatch(/OpenAI key was rejected/);
    expect((err as Error).message).not.toMatch(/sk-bungee-test/);
  });

  it('a model that does not exist is named, not retried', async () => {
    const err = await collect(provider('gpt-bungee-no-such-model'), signupRequest()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).attempts).toBe(1);
    expect(['model-missing', 'bad-request']).toContain((err as ProviderError).code);
    console.log(`missing model: ${(err as ProviderError).code}: ${(err as Error).message}`);
  });
});
