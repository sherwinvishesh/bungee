// Claude, for real. Needs ANTHROPIC_API_KEY; skipped without it.
// Each test costs a fraction of a cent with the default model, and about a cent with a Sonnet.
// BUNGEE_ANTHROPIC_MODEL picks another model: what a request may carry differs between them
// (one cannot turn thinking off, another cannot take the reply's format), so run this for each.

import { describe, expect, it } from 'vitest';
import type { ModelAction, TurnRequest } from '@bungee/core';
import { AnthropicProvider } from '../../src/anthropic';
import { collect, record, signupRequest } from './helpers';

const key = process.env.ANTHROPIC_API_KEY ?? '';
const model = process.env.BUNGEE_ANTHROPIC_MODEL ?? 'claude-haiku-5-5';
const live = describe.skipIf(!key);

const provider = () => new AnthropicProvider({ apiKey: key, model });
const actionsOf = (r: Awaited<ReturnType<typeof collect>>): ModelAction[] => r.events.flatMap((e) => (e.type === 'action' ? [e.action] : []));

function expectSignedUp(r: Awaited<ReturnType<typeof collect>>): void {
  const actions = actionsOf(r);
  expect(r.events.filter((e) => e.type === 'bad-action')).toEqual([]);
  const fills = actions.filter((a): a is Extract<ModelAction, { do: 'fill' }> => a.do === 'fill');
  expect(fills.map((f) => f.ref).sort()).toEqual(['e2', 'e3']);
  expect(fills.find((f) => f.ref === 'e2')?.text).toMatch(/Ada Lovelace/);
  expect(fills.find((f) => f.ref === 'e3')?.text).toBe('ada@example.com');
  expect(actions.some((a) => a.do === 'select' && a.ref === 'e4' && /pro/i.test(a.option))).toBe(true);
  expect(r.usage?.inputTokens).toBeGreaterThan(500);
  expect(r.usage?.costUsd).toBeGreaterThan(0);
  expect(r.events.at(-1)).toMatchObject({ type: 'done', stop: 'end', problem: null });
}

live(`Claude ${model}, live`, () => {
  it('answers the smallest request, the one that checks a newly saved key', async () => {
    const req: TurnRequest = { system: 'Answer with one word.', messages: [{ role: 'user', content: [{ type: 'text', text: 'Say ok.' }] }], maxOutputTokens: 16, temperature: 0, thinking: 'off' };
    const r = await collect(provider(), req);
    record('anthropic', model, 'key-check', r.usage);
    expect(r.events.at(-1)).toMatchObject({ type: 'done' });
    expect(r.text.toLowerCase()).toContain('ok');
  });

  it('fills in the sign-up form in one reply, as valid actions, with thinking off', async () => {
    const r = await collect(provider(), signupRequest());
    record('anthropic', model, 'signup', r.usage);
    expectSignedUp(r);
    console.log(`signup, thinking off: ${actionsOf(r).length} actions, first action ${r.firstActionMs} ms, total ${r.totalMs} ms, $${r.usage?.costUsd?.toFixed(6)}`);
  });

  it('does the same with the engine’s own setting, a little thinking', async () => {
    const r = await collect(provider(), { ...signupRequest(), thinking: 'low', maxOutputTokens: 1400 });
    record('anthropic', model, 'signup-low', r.usage);
    expectSignedUp(r);
    console.log(`signup, thinking low: ${actionsOf(r).length} actions, first action ${r.firstActionMs} ms, total ${r.totalMs} ms, $${r.usage?.costUsd?.toFixed(6)}`);
  });

  it('asks a question instead of guessing when the request is unclear', async () => {
    const r = await collect(provider(), signupRequest('Sign me up.'));
    record('anthropic', model, 'ask', r.usage);
    const actions = actionsOf(r);
    expect(actions.some((a) => a.do === 'ask')).toBe(true);
    expect(actions.some((a) => a.do === 'fill' && a.ref === 'e2' && a.text.trim() !== '')).toBe(false);
  });

  it('sees a picture and calls a tool, as the check of a new model asks', async () => {
    const c = await provider().probe(new AbortController().signal);
    console.log(`probe: ${JSON.stringify(c)}`);
    expect(c.vision).toBe(true);
    expect(c.tools).toBe(true);
  });
});
