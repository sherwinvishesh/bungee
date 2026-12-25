// Contract tests: every adapter, against a fake server speaking its API's
// wire format, on the cases that matter (section 16.3). OpenAI Responses,
// Chat Completions and Ollama replay streams recorded from the real servers
// (test/fixtures); Anthropic and Gemini replay streams built from their SDKs'
// published types, since no key was available to record them.

import { readFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INSTRUCTIONS, ProviderError, REPLY_SCHEMA, type ModelAction, type ModelProvider, type TurnEvent, type TurnRequest } from '@bungee/core';
import { AnthropicProvider } from '../src/anthropic';
import { GeminiProvider } from '../src/gemini';
import { OllamaProvider } from '../src/ollama';
import { CompatibleProvider, OpenAIProvider } from '../src/openai';
import type { HttpProvider } from '../src/shared/base';
import { FakeServer } from './support/fake-server';
import { CONTENT_TYPE, frames, pieces, rejectedKey, type ShapeName } from './support/frames';

const FIX = join(__dirname, 'fixtures');
const TIMEOUTS = { connectMs: 1000, firstByteMs: 400, idleMs: 400 };
const RETRY = { retries: 2, baseMs: 20, maxWaitMs: 3000 };

interface Shape {
  name: ShapeName;
  make(url: string): HttpProvider;
  /** The streamed reply to replay, and where it came from. */
  replay: string;
  recorded: boolean;
  path: RegExp;
}

const REPLY = '{"actions":[{"do":"fill","ref":"e2","text":"Ada Lovelace"},{"do":"fill","ref":"e3","text":"ada@example.com"},{"do":"select","ref":"e4","option":"Pro"}]}';

const SHAPES: Shape[] = [
  {
    name: 'openai',
    make: (u) => new OpenAIProvider({ apiKey: 'sk-test-0000', model: 'gpt-6-luna', baseUrl: `${u}/v1`, timeouts: TIMEOUTS, retry: RETRY }),
    replay: readFileSync(join(FIX, 'openai-responses.sse'), 'utf8'),
    recorded: true,
    path: /^\/v1\/responses$/,
  },
  {
    name: 'compatible',
    make: (u) => new CompatibleProvider({ apiKey: 'sk-test-0000', model: 'm', baseUrl: `${u}/v1`, timeouts: TIMEOUTS, retry: RETRY, structuredOutput: 'json-schema' }),
    replay: readFileSync(join(FIX, 'chat-completions.sse'), 'utf8'),
    recorded: true,
    path: /^\/v1\/chat\/completions$/,
  },
  {
    name: 'anthropic',
    make: (u) => new AnthropicProvider({ apiKey: 'sk-ant-test-0000', model: 'claude-haiku-5-5', baseUrl: u, timeouts: TIMEOUTS, retry: RETRY }),
    replay: frames('anthropic', pieces(REPLY)),
    recorded: false,
    path: /^\/v1\/messages$/,
  },
  {
    name: 'gemini',
    make: (u) => new GeminiProvider({ apiKey: 'test-0000', model: 'gemini-2.5-flash-lite', baseUrl: u, timeouts: TIMEOUTS, retry: RETRY }),
    replay: frames('gemini', pieces(REPLY, 12)),
    recorded: false,
    path: /^\/v1beta\/models\/gemini-2\.5-flash-lite:streamGenerateContent\?alt=sse$/,
  },
  {
    name: 'ollama',
    make: (u) => new OllamaProvider({ model: 'qwen3-vl:2b-instruct', baseUrl: u, timeouts: TIMEOUTS, retry: RETRY }),
    replay: readFileSync(join(FIX, 'ollama-native.ndjson'), 'utf8'),
    recorded: true,
    path: /^\/api\/chat$/,
  },
];

function request(): TurnRequest {
  return {
    system: INSTRUCTIONS,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Task: sign up as Ada Lovelace.\n\n<screen>\ne2 textfield "Full name"\ne3 textfield "Email"\ne4 popup "Plan"\n</screen>' }] }],
    schema: REPLY_SCHEMA,
    maxOutputTokens: 900,
    temperature: 0,
    thinking: 'off',
  };
}

async function run(p: HttpProvider, signal = new AbortController().signal): Promise<TurnEvent[]> {
  const out: TurnEvent[] = [];
  for await (const e of p.stream(request(), signal)) out.push(e);
  return out;
}

const actionsOf = (ev: TurnEvent[]): ModelAction[] => ev.flatMap((e) => (e.type === 'action' ? [e.action] : []));

// Every connection any adapter opens, for the "never a second provider" check.
const connects: string[] = [];
const realConnect = net.Socket.prototype.connect;
beforeAll(() => {
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    // net.connect hands over its arguments already normalised, as an array.
    const o = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
    if (o && typeof o === 'object' && 'port' in o) connects.push(`${(o as net.TcpNetConnectOpts).host ?? 'localhost'}:${(o as net.TcpNetConnectOpts).port}`);
    else if (typeof o === 'number') connects.push(`${typeof args[1] === 'string' ? args[1] : 'localhost'}:${o}`);
    return (realConnect as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect;
});
afterAll(() => {
  net.Socket.prototype.connect = realConnect;
});

const servers: FakeServer[] = [];
/** Every port a fake server in this file has used, including ones stopped on purpose. */
const ports = new Set<number>();
async function server(): Promise<FakeServer> {
  const s = await new FakeServer().start();
  servers.push(s);
  ports.add(s.port);
  return s;
}
afterAll(async () => {
  await Promise.all(servers.map((s) => s.stop()));
  // Every connection went to one of the fake servers this file started: no adapter
  // ever reached another provider, a real API, or anything off this computer.
  expect(connects.length).toBeGreaterThan(0);
  for (const c of connects) {
    const [host, port] = [c.slice(0, c.lastIndexOf(':')), Number(c.slice(c.lastIndexOf(':') + 1))];
    expect(['127.0.0.1', 'localhost', '::1']).toContain(host);
    expect(ports.has(port)).toBe(true);
  }
});

describe.each(SHAPES)('$name adapter', (shape) => {
  const ok = { status: 200, headers: { 'content-type': CONTENT_TYPE[shape.name] } };

  it(`replays a ${shape.recorded ? 'recorded' : 'type-built'} stream into actions, usage and done`, async () => {
    const s = await server();
    s.reply({ ...ok, body: shape.replay });
    const ev = await run(shape.make(s.url));
    expect(actionsOf(ev).length).toBeGreaterThan(0);
    expect(ev.filter((e) => e.type === 'bad-action')).toEqual([]);
    const usage = ev.find((e) => e.type === 'usage');
    expect(usage && usage.type === 'usage' && usage.usage.inputTokens).toBeGreaterThan(0);
    expect(ev.at(-1)).toMatchObject({ type: 'done', stop: 'end', problem: null });
    expect(s.requests).toHaveLength(1);
    expect(s.requests[0]!.url).toMatch(shape.path);
  });

  it('gives the same actions when every action is split across many small chunks', async () => {
    const s = await server();
    s.reply({ ...ok, body: shape.replay });
    const whole = actionsOf(await run(shape.make(s.url)));
    const t = await server();
    t.reply({ ...ok, body: shape.replay, chunkBytes: 7 });
    const split = actionsOf(await run(shape.make(t.url)));
    expect(split).toEqual(whole);
  });

  it('sends nothing that describes this computer', async () => {
    const s = await server();
    s.reply({ ...ok, body: shape.replay });
    await run(shape.make(s.url));
    const h = s.requests[0]!.headers;
    expect(Object.keys(h).filter((k) => k.startsWith('x-stainless') || k === 'x-goog-api-client')).toEqual([]);
    expect(h['user-agent']).toBe('Bungee');
  });

  it('times out when the first byte never comes', async () => {
    const s = await server();
    s.reply({ noHeaders: true });
    const t0 = performance.now();
    const err = await run(shape.make(s.url)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).code).toBe('timeout');
    expect((err as Error).message).toMatch(/didn't start answering/);
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  it('times out when the stream stalls part-way, keeping what already arrived', async () => {
    const s = await server();
    const body = shape.replay;
    s.reply({ ...ok, body, stallAfterBytes: Math.floor(body.length * 0.6) });
    const got: TurnEvent[] = [];
    const err = await (async () => {
      for await (const e of shape.make(s.url).stream(request(), new AbortController().signal)) got.push(e);
    })().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).code).toBe('timeout');
    expect((err as Error).message).toMatch(/stopped answering/);
    expect(got.some((e) => e.type === 'text')).toBe(true);
    // Never retried: something had already been handed on.
    expect(s.requests).toHaveLength(1);
  });

  it('waits as long as Retry-After says on a rate limit, then succeeds', async () => {
    const s = await server();
    s.reply({ status: 429, headers: { 'retry-after': '1', 'content-type': 'application/json' }, body: JSON.stringify({ error: { message: 'Rate limit reached' } }) }, { ...ok, body: shape.replay });
    const t0 = performance.now();
    const ev = await run(shape.make(s.url));
    const took = performance.now() - t0;
    expect(s.requests).toHaveLength(2);
    expect(took).toBeGreaterThanOrEqual(950);
    expect(took).toBeLessThan(2500);
    expect(actionsOf(ev).length).toBeGreaterThan(0);
  });

  it('an account with no credit left is reported as that, at once, and not as a stop', async () => {
    const s = await server();
    s.reply({ status: 429, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { type: 'insufficient_quota', code: 'credit_balance_exhausted', message: 'You have no credits remaining. Add credits to continue using the API.' } }) });
    const err = await run(shape.make(s.url)).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'quota' });
    expect((err as Error).message).toMatch(/out of credit/);
    expect(s.requests).toHaveLength(1);
  });

  it('a limit that lifts within the minute is waited for, though the vendor says the same words as for no credit', async () => {
    const s = await server();
    // As long as the real one, with the wait at its end.
    const message = `You exceeded your current quota, please check your plan and billing details. For more information on this error, head to the documentation. ${'* Quota exceeded for metric: generate_content_free_tier_requests, limit: 15. '.repeat(3)}Please retry in 0.4s.`;
    s.reply({ status: 429, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { message, status: 'RESOURCE_EXHAUSTED' } }) }, { ...ok, body: shape.replay });
    expect(actionsOf(await run(shape.make(s.url))).length).toBeGreaterThan(0);
    expect(s.requests).toHaveLength(2);
  });

  it('an account with no money on it is reported as that when the answer is a 400', async () => {
    const s = await server();
    s.reply({ status: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the API. Please go to Plans & Billing.' } }) });
    expect(await run(shape.make(s.url)).catch((e: unknown) => e)).toMatchObject({ code: 'quota' });
  });

  it('a model that declines says so once, and is not asked again', async () => {
    const event = (type: string, data: object): string => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const body: Record<string, string> = {
      openai: event('response.refusal.done', { refusal: 'No.', item_id: 'i', output_index: 0, content_index: 0, sequence_number: 1 }),
      gemini: `data: ${JSON.stringify({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } })}\n\n`,
    };
    if (!body[shape.name]) return;
    const s = await server();
    s.reply({ ...ok, body: body[shape.name]! });
    const err = await run(shape.make(s.url)).catch((e: unknown) => e);
    expect((err as Error).message).toMatch(/declined to answer this request/);
    expect(s.requests).toHaveLength(1);
  });

  it('a refusal that arrives inside an open stream is reported for what it is, not as a stop', async () => {
    // As recorded from the real server on 23 December 2026: the stream opens with 200, then says there is no credit.
    if (shape.name !== 'openai') return;
    const s = await server();
    const event = (type: string, data: object): string => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const refusal = { type: 'insufficient_quota', code: 'credit_balance_exhausted', message: 'You have no credits remaining. Add credits to continue using the API.' };
    s.reply({ ...ok, body: event('response.created', { response: { id: 'resp_1', object: 'response', status: 'in_progress' } }) + event('error', { ...refusal, error: refusal }) });
    const err = await run(shape.make(s.url)).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'quota' });
    expect((err as Error).message).toBe('Your OpenAI account is out of credit or has reached its limit.');
  });

  it('gives up at once when Retry-After is longer than it is worth waiting', async () => {
    const s = await server();
    s.reply({ status: 429, headers: { 'retry-after': '3600', 'content-type': 'application/json' }, body: JSON.stringify({ error: { message: 'Rate limit reached' } }) });
    const t0 = performance.now();
    const err = await run(shape.make(s.url)).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'rate-limit', retryAfterMs: 3_600_000 });
    expect(performance.now() - t0).toBeLessThan(500);
    expect(s.requests).toHaveLength(1);
  });

  it('retries a server error with backoff, a small number of times', async () => {
    const s = await server();
    s.reply({ status: 503, headers: { 'content-type': 'application/json' }, body: '{"error":{"message":"overloaded"}}' });
    const err = await run(shape.make(s.url)).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'server', attempts: 3 });
    expect(s.requests).toHaveLength(3);
    const t = await server();
    t.reply({ status: 500, body: '{"error":{"message":"boom"}}' }, { ...ok, body: shape.replay });
    expect(actionsOf(await run(shape.make(t.url))).length).toBeGreaterThan(0);
    expect(t.requests).toHaveLength(2);
  });

  it('a rejected key is reported plainly, sent once, and never echoed', async () => {
    const s = await server();
    const r = rejectedKey(shape.name);
    s.reply({ status: r.status, headers: { 'content-type': 'application/json' }, body: r.body });
    const err = await run(shape.make(s.url)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).code).toBe('auth');
    expect((err as Error).message).not.toMatch(/sk-test|0000/);
    expect(s.requests).toHaveLength(1);
  });

  it('a reply that ignores the schema becomes a clear problem, never an action', async () => {
    const s = await server();
    s.reply({ ...ok, body: frames(shape.name, pieces("Sure! I'll fill in the name field for you now.")) });
    const ev = await run(shape.make(s.url));
    expect(actionsOf(ev)).toEqual([]);
    const done = ev.at(-1);
    expect(done?.type).toBe('done');
    expect(done && done.type === 'done' && done.problem).toBeTruthy();
  });

  it('reports a reply cut off by the output limit', async () => {
    const s = await server();
    s.reply({ ...ok, body: frames(shape.name, pieces('{"actions":[{"do":"fill","ref":"e2","te'), 'length') });
    const ev = await run(shape.make(s.url));
    expect(ev.at(-1)).toMatchObject({ type: 'done', stop: 'length' });
  });

  it('a connection dropped part-way is an error, not retried once something was handed on', async () => {
    const s = await server();
    const body = frames(shape.name, pieces(REPLY));
    s.reply({ ...ok, body, chunkBytes: 64, gapMs: 2, cutAfterBytes: Math.floor(body.length * 0.7) });
    const got: TurnEvent[] = [];
    const err = await (async () => {
      for await (const e of shape.make(s.url).stream(request(), new AbortController().signal)) got.push(e);
    })().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(got.some((e) => e.type === 'action')).toBe(true);
    expect(s.requests).toHaveLength(1);
  });

  // Tried again on a miss: the limit is wall-clock time, and the whole suite shares the processor.
  it('stops within 100 ms of a cancel mid-stream and closes the connection', { retry: 2 }, async () => {
    const s = await server();
    // The server goes quiet part way and never ends the reply, so only the cancel can close it.
    const body = frames(shape.name, pieces(REPLY, 3));
    s.reply({ ...ok, body, chunkBytes: 64, stallAfterBytes: Math.floor(body.length * 0.7) });
    const ac = new AbortController();
    let abortedAt = 0;
    let last: TurnEvent | null = null;
    for await (const e of shape.make(s.url).stream(request(), ac.signal)) {
      last = e;
      if (e.type === 'action' && !abortedAt) {
        abortedAt = performance.now();
        ac.abort();
      }
    }
    const ended = performance.now();
    expect(abortedAt).toBeGreaterThan(0);
    expect(ended - abortedAt).toBeLessThan(100);
    expect(last).toMatchObject({ type: 'done', stop: 'aborted' });
    for (let i = 0; i < 100 && s.requests[0]!.closedAt === null; i++) await new Promise((r) => setTimeout(r, 5));
    const closed = s.requests[0]!.closedAt;
    expect(closed).not.toBeNull();
    expect(closed! - abortedAt).toBeLessThan(150);
  });

  it('a server that is not running is named as such', async () => {
    const s = await server();
    const url = s.url;
    await s.stop();
    servers.splice(servers.indexOf(s), 1);
    const err = await run(shape.make(url)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(['not-running', 'network']).toContain((err as ProviderError).code);
  });
});

it('gives an OpenAI model room to think on top of the reply, only when it may think', async () => {
  const shape = SHAPES[0]!;
  const sent = async (thinking: 'off' | 'low' | 'most'): Promise<{ max_output_tokens: number; reasoning: { effort: string } }> => {
    const s = await server();
    s.reply({ status: 200, headers: { 'content-type': CONTENT_TYPE.openai }, body: shape.replay });
    const events: TurnEvent[] = [];
    for await (const e of shape.make(s.url).stream({ ...request(), thinking }, new AbortController().signal)) events.push(e);
    return JSON.parse(s.requests[0]!.body) as { max_output_tokens: number; reasoning: { effort: string } };
  };
  const [off, low, most] = [await sent('off'), await sent('low'), await sent('most')];
  expect([off.reasoning.effort, off.max_output_tokens]).toEqual(['none', 900]);
  expect([low.reasoning.effort, low.max_output_tokens]).toEqual(['low', 3900]);
  expect([most.reasoning.effort, most.max_output_tokens]).toEqual(['max', 60_900]);
});

describe('a model that refuses the thinking level Bungee asked for', () => {
  const shape = SHAPES[0]!;
  const ok = { status: 200, headers: { 'content-type': CONTENT_TYPE.openai }, body: shape.replay };
  const refusal = (asked: string, model: string, takes: string): { status: number; headers: Record<string, string>; body: string } => ({
    status: 400,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ error: { message: `Unsupported value: '${asked}' is not supported with the '${model}' model. Supported values are: ${takes}.`, type: 'invalid_request_error', param: 'reasoning.effort', code: 'unsupported_value' } }),
  });
  const ask = async (p: ModelProvider, thinking: 'off' | 'low' | 'most'): Promise<void> => {
    for await (const e of p.stream({ ...request(), thinking }, new AbortController().signal)) void e;
  };
  const efforts = (s: FakeServer): string[] => s.requests.map((r) => (JSON.parse(r.body) as { reasoning: { effort: string } }).reasoning.effort);

  it('asks again with the lowest level the model says it takes, with room to think, and remembers it', async () => {
    const s = await server();
    s.reply(refusal('none', 'gpt-6-made-up-a', "'low', 'medium', 'high', 'xhigh', and 'max'"), ok);
    const make = (): ModelProvider => new OpenAIProvider({ apiKey: 'test', model: 'gpt-6-made-up-a', baseUrl: s.url });
    await ask(make(), 'off');
    expect(efforts(s)).toEqual(['none', 'low']);
    expect((JSON.parse(s.requests[1]!.body) as { max_output_tokens: number }).max_output_tokens).toBe(3900);
    // Another part of Bungee asking the same model does not run into it again.
    await ask(make(), 'off');
    expect(efforts(s)).toEqual(['none', 'low', 'low']);
  });

  it('goes up only as far as it has to when low is refused too', async () => {
    const s = await server();
    s.reply(refusal('low', 'gpt-6-made-up-b', "'medium', 'high', and 'xhigh'"), ok);
    await ask(new OpenAIProvider({ apiKey: 'test', model: 'gpt-6-made-up-b', baseUrl: s.url }), 'low');
    expect(efforts(s)).toEqual(['low', 'medium']);
  });

  it('comes down to the highest level the model takes when asked for the most', async () => {
    const s = await server();
    s.reply(refusal('max', 'gpt-6-made-up-d', "'none', 'low', 'medium', and 'high'"), ok);
    await ask(new OpenAIProvider({ apiKey: 'test', model: 'gpt-6-made-up-d', baseUrl: s.url }), 'most');
    expect(efforts(s)).toEqual(['max', 'high']);
  });

  it('gives up plainly when the reply names nothing it can use', async () => {
    const s = await server();
    s.reply(refusal('none', 'gpt-6-made-up-c', 'none of these'));
    await expect(ask(new OpenAIProvider({ apiKey: 'test', model: 'gpt-6-made-up-c', baseUrl: s.url }), 'off')).rejects.toMatchObject({ code: 'bad-request' });
    expect(s.requests).toHaveLength(1);
  });
});
