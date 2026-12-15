import { describe, expect, it } from 'vitest';
import { ProviderError, type TurnEvent, type TurnRequest } from '@bungee/core';
import { ScriptedModel } from '../src/index';

const req: TurnRequest = { system: 's', messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }], maxOutputTokens: 256, temperature: 0, thinking: 'off' };

async function collect(it: AsyncIterable<TurnEvent>): Promise<TurnEvent[]> {
  const out: TurnEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

describe('ScriptedModel', () => {
  it('streams scripted actions as action events', async () => {
    const m = new ScriptedModel({ turns: [{ actions: [{ do: 'click', ref: 'e1' }, { do: 'done', summary: 'ok' }], usage: { inputTokens: 10, outputTokens: 5 } }] });
    const events = await collect(m.stream(req, new AbortController().signal));
    expect(events.filter((e) => e.type === 'action').map((e) => (e as { action: unknown }).action)).toEqual([{ do: 'click', ref: 'e1' }, { do: 'done', summary: 'ok' }]);
    expect(events.find((e) => e.type === 'usage')).toEqual({ type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } });
    expect(events.at(-1)).toEqual({ type: 'done', stop: 'end', problem: null });
    expect(m.requests).toHaveLength(1);
  });

  it('replays messy text through the real parser', async () => {
    const m = new ScriptedModel({ turns: [{ text: '<think>hmm</think>```json\n{"action":"press","element":"[e4]"}\n```', chunkSize: 3 }] });
    const events = await collect(m.stream(req, new AbortController().signal));
    expect(events.find((e) => e.type === 'action')).toMatchObject({ action: { do: 'click', ref: 'e4' }, repaired: expect.arrayContaining([expect.stringMatching(/press/)]) });
  });

  it('reports a truncated reply and keeps its half action back', async () => {
    const m = new ScriptedModel({ turns: [{ text: '{"actions":[{"do":"click","ref":"e1"},{"do":"fill","ref":"e2","te', stop: 'length' }] });
    const events = await collect(m.stream(req, new AbortController().signal));
    expect(events.filter((e) => e.type === 'action')).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: 'done', stop: 'length', problem: expect.stringMatching(/cut off/) });
  });

  it('can choose a reply from the request', async () => {
    const m = new ScriptedModel({ turns: [(r) => ({ actions: [{ do: 'ask', question: `you said ${(r.messages[0]?.content[0] as { text: string }).text}` }] })] });
    const events = await collect(m.stream(req, new AbortController().signal));
    expect(events.find((e) => e.type === 'action')).toMatchObject({ action: { do: 'ask', question: 'you said go' } });
  });

  it('stops quickly when aborted mid-stream', async () => {
    const m = new ScriptedModel({ turns: [{ actions: [{ do: 'click', ref: 'e1' }, { do: 'click', ref: 'e2' }], chunkSize: 4, chunkDelayMs: 50 }] });
    const ac = new AbortController();
    const started = performance.now();
    setTimeout(() => ac.abort(), 30);
    const events = await collect(m.stream(req, ac.signal));
    expect(performance.now() - started).toBeLessThan(200);
    expect(events.at(-1)).toEqual({ type: 'done', stop: 'aborted', problem: null });
    expect(m.aborted).toBe(1);
  });

  it('a hung turn ends on abort', async () => {
    const m = new ScriptedModel({ turns: [{ hang: true }] });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 10);
    const events = await collect(m.stream(req, ac.signal));
    expect(events).toEqual([{ type: 'done', stop: 'aborted', problem: null }]);
  });

  it('throws scripted errors and fails loudly when the script runs out', async () => {
    const m = new ScriptedModel({ turns: [{ error: new ProviderError('auth', 'Your key was rejected.') }] });
    await expect(collect(m.stream(req, new AbortController().signal))).rejects.toMatchObject({ code: 'auth' });
    await expect(collect(m.stream(req, new AbortController().signal))).rejects.toThrow(/no turn 2/);
  });

  it('describes itself as staying on this computer', () => {
    expect(new ScriptedModel({ turns: [] }).describe()).toMatchObject({ where: 'this-computer', receives: { audio: false } });
  });
});
