// What Bungee does when a Gemini model will not take an optional part of a request.
// No Gemini key was at hand, so the refusals here are in the shape of Google's errors with
// words of the kind it uses; they are not copied from the service. What is tested is that a
// refusal which names a part Bungee can do without is not the end of the task.

import { afterAll, describe, expect, it } from 'vitest';
import { INSTRUCTIONS, ProviderError, REPLY_SCHEMA, type TurnEvent, type TurnRequest } from '@bungee/core';
import { GeminiProvider } from '../src/gemini';
import { FakeServer, type Reply } from './support/fake-server';
import { frames, pieces } from './support/frames';

const REPLY = '{"thought":"Fill in the form.","actions":[{"do":"fill","ref":"e2","text":"Ada Lovelace"},{"do":"fill","ref":"e3","text":"ada@example.com"}]}';
const OK: Reply = { status: 200, headers: { 'content-type': 'text/event-stream' }, body: frames('gemini', pieces(REPLY, 12)) };
const refusal = (message: string): Reply => ({ status: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: 400, message, status: 'INVALID_ARGUMENT' } }) });

interface Sent {
  generationConfig: { temperature?: number; maxOutputTokens: number; thinkingConfig?: object; responseMimeType?: string; responseJsonSchema?: object };
}

const servers: FakeServer[] = [];
afterAll(async () => {
  await Promise.all(servers.map((s) => s.stop()));
});

let made = 0;
/** A server with its replies queued and an adapter for a model no other test has used: what a model refuses is remembered by model. */
async function setup(...replies: Reply[]) {
  const s = await new FakeServer().start();
  servers.push(s);
  s.reply(...replies);
  const p = new GeminiProvider({ apiKey: 'test-0000', model: `gemini-test-${++made}`, baseUrl: s.url, timeouts: { connectMs: 1000, firstByteMs: 800, idleMs: 800 }, retry: { retries: 0, baseMs: 10, maxWaitMs: 100 } });
  const sent = (): Sent[] => s.requests.map((r) => JSON.parse(r.body) as Sent);
  return { s, p, sent };
}

function request(thinking: TurnRequest['thinking'] = 'low'): TurnRequest {
  return { system: INSTRUCTIONS, messages: [{ role: 'user', content: [{ type: 'text', text: 'Task: sign up as Ada Lovelace.' }] }], schema: REPLY_SCHEMA, maxOutputTokens: 900, temperature: 0, thinking };
}

async function run(p: GeminiProvider, req = request()): Promise<TurnEvent[]> {
  const out: TurnEvent[] = [];
  for await (const e of p.stream(req, new AbortController().signal)) out.push(e);
  return out;
}

const refs = (ev: TurnEvent[]) => ev.flatMap((e) => (e.type === 'action' && 'ref' in e.action ? [e.action.ref] : []));

describe('a Gemini model that refuses a part of the request', () => {
  it('is sent every part first', async () => {
    const { p, sent } = await setup(OK);
    expect(refs(await run(p))).toEqual(['e2', 'e3']);
    const c = sent()[0]!.generationConfig;
    expect(c).toMatchObject({ temperature: 0, maxOutputTokens: 900, responseMimeType: 'application/json' });
    expect(c.thinkingConfig).toBeDefined();
    expect(c.responseJsonSchema).toBeDefined();
  });

  it('gets the request again without the reply’s format when that is what it refuses, and is not asked again', async () => {
    const { p, sent } = await setup(refusal('Invalid JSON payload received. Unknown name "maxItems" at \'generation_config.response_json_schema.properties[2].value\': Cannot find field.'), OK);
    expect(refs(await run(p))).toEqual(['e2', 'e3']);
    await run(p);
    expect(sent().map((b) => !!b.generationConfig.responseJsonSchema)).toEqual([true, false, false]);
    expect(sent().map((b) => b.generationConfig.responseMimeType)).toEqual(['application/json', undefined, undefined]);
    // Nothing else about the request changed.
    expect(sent()[1]!.generationConfig).toMatchObject({ temperature: 0, maxOutputTokens: 900 });
    expect(sent()[1]!.generationConfig.thinkingConfig).toBeDefined();
  });

  it('gets the request without the thinking setting, and room to think, when that is what it refuses', async () => {
    const { p, sent } = await setup(refusal('Thinking level MINIMAL is not supported for this model.'), OK);
    expect(refs(await run(p))).toEqual(['e2', 'e3']);
    await run(p);
    expect(sent().map((b) => !!b.generationConfig.thinkingConfig)).toEqual([true, false, false]);
    expect(sent().map((b) => b.generationConfig.maxOutputTokens)).toEqual([900, 900 + 3000, 900 + 3000]);
    expect(sent()[1]!.generationConfig.responseJsonSchema).toBeDefined();
  });

  it('gets the request without a temperature when that is what it refuses', async () => {
    const { p, sent } = await setup(refusal('Invalid value at \'generation_config.temperature\': this model chooses its own.'), OK);
    expect(refs(await run(p))).toEqual(['e2', 'e3']);
    expect(sent().map((b) => 'temperature' in b.generationConfig)).toEqual([true, false]);
  });

  it('is told once, and its words passed on, when what it refuses is not Bungee’s to leave out', async () => {
    const { p, sent } = await setup(refusal('Unable to process input image. Please retry or report in https://developers.generativeai.google/guide/troubleshooting'));
    const e = await run(p).then(
      () => null,
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(ProviderError);
    expect((e as ProviderError).code).toBe('bad-request');
    expect(sent()).toHaveLength(1);
  });

  it('is not asked for ever', async () => {
    const { p, sent } = await setup(refusal('Thinking is not supported.'), refusal('response_json_schema is not supported.'), refusal('temperature is not supported.'), refusal('response_json_schema is not supported.'));
    const e = await run(p).then(
      () => null,
      (x: unknown) => x,
    );
    expect((e as ProviderError).code).toBe('bad-request');
    expect(sent()).toHaveLength(4);
  });
});
