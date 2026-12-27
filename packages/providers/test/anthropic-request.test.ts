// What Bungee sends to Claude, and what it does when a model will not take a part of it.
// The refusals are Anthropic's own words, copied from its answers to these requests on
// 27 December 2026: Claude Haiku 5.5 for the reply's format, Claude Sonnet 5.6 for thinking.

import { afterAll, describe, expect, it } from 'vitest';
import { INSTRUCTIONS, ProviderError, REPLY_SCHEMA, type TurnEvent, type TurnRequest } from '@bungee/core';
import { AnthropicProvider } from '../src/anthropic';
import { FakeServer, type Reply } from './support/fake-server';
import { frames, pieces } from './support/frames';

const TOO_MANY = 'Schemas contains too many optional parameters (26), which would make grammar compilation inefficient. Reduce the number of optional parameters in your tool schemas (limit: 24).';
const TOO_COMPLEX = 'Schema is too complex.';
const NO_MAX_ITEMS = "output_config.format.schema: For 'array' type, property 'maxItems' is not supported";
const NO_THINKING_OFF = '"thinking.type.disabled" is not supported for this model. Use "thinking.type.adaptive" and to minimize thinking, set "output_config.effort" to "low".';

const REPLY = '{"thought":"Fill in the form.","actions":[{"do":"fill","ref":"e2","text":"Ada Lovelace"},{"do":"fill","ref":"e3","text":"ada@example.com"}]}';
const OK: Reply = { status: 200, headers: { 'content-type': 'text/event-stream' }, body: frames('anthropic', pieces(REPLY)) };
const refusal = (message: string): Reply => ({ status: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }) });

interface Sent {
  model: string;
  max_tokens: number;
  temperature?: number;
  thinking?: { type: string };
  tool_choice?: { type: string };
  output_config?: { effort?: string; format?: { type: string; schema: { properties: { actions: Record<string, unknown> & { items: { properties: object } } } } } };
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
  const p = new AnthropicProvider({ apiKey: 'sk-ant-test-0000', model: `claude-test-${++made}`, baseUrl: s.url, timeouts: { connectMs: 1000, firstByteMs: 800, idleMs: 800 }, retry: { retries: 0, baseMs: 10, maxWaitMs: 100 } });
  const sent = (): Sent[] => s.requests.map((r) => JSON.parse(r.body) as Sent);
  return { s, p, sent };
}

function request(thinking: TurnRequest['thinking'] = 'off', schema: object | undefined = REPLY_SCHEMA): TurnRequest {
  return { system: INSTRUCTIONS, messages: [{ role: 'user', content: [{ type: 'text', text: 'Task: sign up as Ada Lovelace.' }] }], ...(schema ? { schema } : {}), maxOutputTokens: 900, temperature: 0, thinking };
}

async function run(p: AnthropicProvider, req = request()): Promise<TurnEvent[]> {
  const out: TurnEvent[] = [];
  for await (const e of p.stream(req, new AbortController().signal)) out.push(e);
  return out;
}

const refs = (ev: TurnEvent[]) => ev.flatMap((e) => (e.type === 'action' && 'ref' in e.action ? [e.action.ref] : []));

describe('what Bungee sends to Claude', () => {
  it('never sets a temperature: Claude’s current models refuse any', async () => {
    const { p, sent } = await setup(OK);
    for (const thinking of ['off', 'low', 'most', 'default'] as const) await run(p, request(thinking));
    expect(sent().map((b) => 'temperature' in b)).toEqual([false, false, false, false]);
  });

  it('sends the reply’s format without the limits Claude refuses, and with everything else', async () => {
    const { p, sent } = await setup(OK);
    await run(p);
    const actions = sent()[0]!.output_config!.format!.schema.properties.actions;
    expect(sent()[0]!.output_config!.format!.type).toBe('json_schema');
    expect('maxItems' in actions).toBe(false);
    expect(actions.minItems).toBe(1);
    // The limit is still told to the model, in words.
    expect(String(actions.description)).toContain('maxItems');
    expect(Object.keys(actions.items.properties)).toEqual(Object.keys(REPLY_SCHEMA.properties.actions.items.properties));
    // The schema the engine handed over is left as it was.
    expect(REPLY_SCHEMA.properties.actions.maxItems).toBe(8);
  });

  it('asks for no thinking when told "off", and adds no room for it', async () => {
    const { p, sent } = await setup(OK);
    await run(p, request('off'));
    expect(sent()[0]).toMatchObject({ thinking: { type: 'disabled' }, max_tokens: 900 });
    expect(sent()[0]!.output_config?.effort).toBeUndefined();
  });

  it('asks for low effort when told "low", the most when told "most", and leaves "default" to the model, each with room to think', async () => {
    const { p, sent } = await setup(OK);
    for (const thinking of ['low', 'most', 'default'] as const) await run(p, request(thinking));
    const [low, most, def] = sent();
    expect(low!.output_config?.effort).toBe('low');
    expect(most!.output_config?.effort).toBe('max');
    expect(def!.output_config?.effort).toBeUndefined();
    expect([low, most, def].map((b) => b!.thinking)).toEqual([undefined, undefined, undefined]);
    expect(low!.max_tokens).toBe(900 + 3000);
    expect(most!.max_tokens).toBe(900 + 60_000);
    expect(def!.max_tokens).toBe(900 + 60_000);
  });
});

describe('a Claude model that refuses a part of the request', () => {
  for (const [what, words] of [
    ['more optional fields than it allows', TOO_MANY],
    ['a format too large for it', TOO_COMPLEX],
    ['a keyword it does not know', NO_MAX_ITEMS],
  ] as const) {
    it(`gets the request again without the format when the format has ${what}, and is not asked again`, async () => {
      const { p, sent } = await setup(refusal(words), OK);
      const first = await run(p);
      const second = await run(p);
      expect(refs(first)).toEqual(['e2', 'e3']);
      expect(refs(second)).toEqual(['e2', 'e3']);
      expect(first.at(-1)).toMatchObject({ type: 'done', stop: 'end', problem: null });
      expect(sent().map((b) => !!b.output_config?.format)).toEqual([true, false, false]);
      // Nothing else about the request changed.
      expect(sent()[1]).toMatchObject({ thinking: { type: 'disabled' }, max_tokens: 900 });
    });
  }

  it('is still offered another format: a model can take a small one and refuse a large one', async () => {
    const { p, sent } = await setup(refusal(TOO_MANY), OK);
    await run(p);
    const small = { type: 'object', properties: { colour: { type: 'string' } }, required: ['colour'], additionalProperties: false };
    await run(p, request('off', small));
    expect(sent().map((b) => !!b.output_config?.format)).toEqual([true, false, true]);
  });

  it('gets low effort and room to think when it cannot turn thinking off, and is not asked again', async () => {
    const { p, sent } = await setup(refusal(NO_THINKING_OFF), OK);
    expect(refs(await run(p))).toEqual(['e2', 'e3']);
    await run(p);
    const [first, again, later] = sent();
    expect(first).toMatchObject({ thinking: { type: 'disabled' }, max_tokens: 900 });
    for (const b of [again, later]) {
      expect(b!.thinking).toBeUndefined();
      expect(b!.output_config?.effort).toBe('low');
      expect(b!.max_tokens).toBe(900 + 3000);
      // The format was not what it refused.
      expect(b!.output_config?.format).toBeDefined();
    }
    expect(sent()).toHaveLength(3);
  });

  it('gets the request without an effort when it has no such setting', async () => {
    const { p, sent } = await setup(refusal('output_config.effort: Extra inputs are not permitted'), OK);
    expect(refs(await run(p, request('low')))).toEqual(['e2', 'e3']);
    expect(sent().map((b) => b.output_config?.effort)).toEqual(['low', undefined]);
    expect(sent()[1]!.output_config?.format).toBeDefined();
  });

  it('can refuse two parts, one after the other', async () => {
    const { p, sent } = await setup(refusal(NO_THINKING_OFF), refusal(TOO_MANY), OK);
    expect(refs(await run(p))).toEqual(['e2', 'e3']);
    expect(sent()).toHaveLength(3);
    expect(sent()[2]!.thinking).toBeUndefined();
    expect(sent()[2]!.output_config).toEqual({ effort: 'low' });
  });

  it('is told once, and its words passed on, when what it refuses is not Bungee’s to leave out', async () => {
    const { p, sent } = await setup(refusal('messages.0.content: Input should be a valid list'));
    const e = await run(p).then(
      () => null,
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(ProviderError);
    expect((e as ProviderError).code).toBe('bad-request');
    expect((e as ProviderError).message).toBe('Anthropic refused the request: messages.0.content: Input should be a valid list.');
    expect(sent()).toHaveLength(1);
  });

  it('is not asked for ever: a model that refuses everything is reported with its last words', async () => {
    const { p, sent } = await setup(refusal(NO_THINKING_OFF), refusal(TOO_MANY), refusal('output_config.effort: Extra inputs are not permitted'), refusal(TOO_COMPLEX));
    const e = await run(p).then(
      () => null,
      (x: unknown) => x,
    );
    expect((e as ProviderError).code).toBe('bad-request');
    expect(sent()).toHaveLength(4);
  });
});

describe('a reply from Claude', () => {
  it('that could not be made to fit the format ends as a reply that was cut off, with what did arrive', async () => {
    const body = frames('anthropic', pieces(REPLY), 'length').replace('"max_tokens"', '"schema_enforcement_failed"');
    expect(body).toContain('schema_enforcement_failed');
    const { p } = await setup({ ...OK, body });
    const ev = await run(p);
    expect(ev.at(-1)).toMatchObject({ type: 'done', stop: 'length' });
  });
});

describe('the tool check', () => {
  it('asks for a tool without forcing one, which Claude’s current models refuse, and leaves room to think', async () => {
    const reply = { id: 'msg_test', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'tool_use', id: 'toolu_1', name: 'set_colour', input: { colour: 'red' } }], stop_reason: 'tool_use', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } };
    const { p, sent } = await setup({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(reply) });
    expect(await p.probeTools(new AbortController().signal)).toBe(true);
    expect(sent()[0]!.tool_choice).toEqual({ type: 'auto' });
    expect('temperature' in sent()[0]!).toBe(false);
    expect(sent()[0]!.max_tokens).toBeGreaterThanOrEqual(3000);
  });
});
