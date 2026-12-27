// Launch-eve checks: what every adapter does when things go wrong, for the cases
// contract.test.ts leaves open. Each case runs against a stand-in server on loopback
// that speaks the adapter's own wire format. Nothing here reaches a real provider,
// reads a real key, or leaves this computer. The vendors' error bodies are written
// from each API's published error shapes; none of them was recorded.

import net from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  doctor,
  doctorText,
  INSTRUCTIONS,
  probeLmStudio,
  probeLocal,
  probeOllama,
  ProviderError,
  REPLY_SCHEMA,
  type DoctorProbes,
  type LocalServer,
  type ModelAction,
  type ProviderErrorCode,
  type TurnEvent,
  type TurnRequest,
} from '@bungee/core';
import { checkKey } from '../../../apps/desktop/src/engine/key-check';
import { AnthropicProvider } from '../src/anthropic';
import { GeminiProvider } from '../src/gemini';
import { OllamaProvider } from '../src/ollama';
import { CompatibleProvider, OpenAIProvider } from '../src/openai';
import { createProvider, KEY_NEEDED, MissingKey } from '../src/registry';
import type { HttpProvider } from '../src/shared/base';
import { classify, TimedOut, type ErrorContext, type RetryPolicy, type Timeouts } from '../src/shared/http';
import { FakeServer, ndjson, sse, type Reply } from './support/fake-server';
import { CONTENT_TYPE, frames, pieces, rejectedKey, type ShapeName } from './support/frames';

// ---------------------------------------------------------------------------
// The adapters, each with a made-up key in its vendor's own format.

/** Sits in the middle of every made-up key. It must never show up in anything Bungee says or prints. */
const MARK = 'LAUNCHEVE';
const KEYS: Record<ShapeName, string> = {
  openai: `sk-proj-${MARK}-4f9a2c7e1b-openai`,
  compatible: `sk-or-v1-${MARK}-4f9a2c7e1b-compatible`,
  anthropic: `sk-ant-api03-${MARK}-4f9a2c7e1b-anthropic`,
  gemini: `AIzaSy${MARK}4f9a2c7e1bgemini`,
  // Ollama takes no key.
  ollama: '',
};

// Long enough never to fire by accident on a busy machine; the tests about timeouts set their own, short ones.
const TIMEOUTS: Timeouts = { connectMs: 1000, firstByteMs: 2000, idleMs: 2000 };
const RETRY: RetryPolicy = { retries: 2, baseMs: 5, maxWaitMs: 400 };

interface Options {
  key: string;
  timeouts: Timeouts;
  retry: RetryPolicy;
}

interface Shape {
  name: ShapeName;
  /** What Bungee calls this server in a message. */
  vendor: string;
  model: string;
  build(url: string, o: Options): HttpProvider;
}

const SHAPES: Shape[] = [
  { name: 'openai', vendor: 'OpenAI', model: 'gpt-6-luna', build: (u, o) => new OpenAIProvider({ apiKey: o.key, model: 'gpt-6-luna', baseUrl: `${u}/v1`, timeouts: o.timeouts, retry: o.retry }) },
  {
    name: 'compatible',
    vendor: 'LM Studio',
    model: 'qwen3-vl-2b',
    build: (u, o) => new CompatibleProvider({ apiKey: o.key, label: 'LM Studio', model: 'qwen3-vl-2b', baseUrl: `${u}/v1`, timeouts: o.timeouts, retry: o.retry, structuredOutput: 'json-schema' }),
  },
  { name: 'anthropic', vendor: 'Anthropic', model: 'claude-haiku-5-5', build: (u, o) => new AnthropicProvider({ apiKey: o.key, model: 'claude-haiku-5-5', baseUrl: u, timeouts: o.timeouts, retry: o.retry }) },
  { name: 'gemini', vendor: 'Google Gemini', model: 'gemini-2.5-flash-lite', build: (u, o) => new GeminiProvider({ apiKey: o.key, model: 'gemini-2.5-flash-lite', baseUrl: u, timeouts: o.timeouts, retry: o.retry }) },
  { name: 'ollama', vendor: 'Ollama', model: 'qwen3-vl:2b-instruct', build: (u, o) => new OllamaProvider({ model: 'qwen3-vl:2b-instruct', baseUrl: u, timeouts: o.timeouts, retry: o.retry }) },
];
/** The adapters that send a key. */
const KEYED = SHAPES.filter((s) => KEYS[s.name]);

const made: HttpProvider[] = [];
function make(shape: Shape, url: string, o: { key?: string; timeouts?: Partial<Timeouts>; retry?: RetryPolicy } = {}): HttpProvider {
  const p = shape.build(url, { key: o.key ?? KEYS[shape.name], timeouts: { ...TIMEOUTS, ...o.timeouts }, retry: o.retry ?? RETRY });
  made.push(p);
  return p;
}

function request(): TurnRequest {
  return {
    system: INSTRUCTIONS,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Task: sign up as Ada Lovelace.\n\n<screen>\ne2 textfield "Full name"\ne3 textfield "Email"\ne4 popup "Plan"\ne7 button "Sign up"\n</screen>' }] }],
    schema: REPLY_SCHEMA,
    maxOutputTokens: 900,
    temperature: 0,
    thinking: 'off',
  };
}

interface Outcome {
  events: TurnEvent[];
  /** What the stream threw, or null if it ended by itself. */
  error: unknown;
  ms: number;
}

/** Runs one turn to its end and never throws: what came out, what went wrong, how long it took. */
async function attempt(p: HttpProvider, signal: AbortSignal = new AbortController().signal): Promise<Outcome> {
  const events: TurnEvent[] = [];
  const t0 = performance.now();
  let error: unknown = null;
  try {
    for await (const e of p.stream(request(), signal)) events.push(e);
  } catch (e) {
    error = e;
  }
  return { events, error, ms: performance.now() - t0 };
}

const actionsOf = (ev: TurnEvent[]): ModelAction[] => ev.flatMap((e) => (e.type === 'action' ? [e.action] : []));
const badOf = (ev: TurnEvent[]): TurnEvent[] => ev.filter((e) => e.type === 'bad-action');
const doneOf = (ev: TurnEvent[]): Extract<TurnEvent, { type: 'done' }> | null => {
  const last = ev.at(-1);
  return last?.type === 'done' ? last : null;
};
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const CODES: ProviderErrorCode[] = ['auth', 'rate-limit', 'quota', 'server', 'timeout', 'network', 'not-running', 'model-missing', 'bad-request', 'context-too-long', 'aborted'];

/** Checks that words Bungee shows a person are words for a person: nothing raw, nothing from the code, and never a key. */
function plain(m: string): void {
  expect(m.trim().length, 'has words in it').toBeGreaterThanOrEqual(8);
  expect(m.length, `short enough to read: ${m}`).toBeLessThanOrEqual(320);
  expect(m, 'is one line').not.toMatch(/[\r\n]/);
  expect(m, 'never holds the key').not.toContain(MARK);
  expect(m, 'has no stack trace').not.toMatch(/\bat \S+ \(\S+:\d+:\d+\)|\.(?:js|ts|mjs|cjs):\d+/);
  expect(m, 'has no leftovers from code').not.toMatch(/\bundefined\b|\[object Object\]|\bNaN\b/);
  expect(m, 'is not a parser or runtime error').not.toMatch(/SyntaxError|TypeError|Unexpected (?:token|end of)|in JSON at position|is not valid JSON|Cannot read propert|is not a function|is not iterable|Cannot use 'in'/);
  expect(m, 'has no raw JSON').not.toMatch(/\{\s*"|\[\s*\{|"\s*:\s*"/);
  expect(m, 'has no raw HTML').not.toMatch(/<\/?(?:!doctype|html|head|body|title|h1|center|div|p)\b/i);
}

/**
 * Checks that what was thrown is an error written for a person to read, and hands it back typed.
 * Only for turns nobody stopped: there, "Stopped." is not a reason.
 */
function forAPerson(error: unknown): ProviderError {
  expect(error, 'the turn should fail with a ProviderError').toBeInstanceOf(ProviderError);
  const e = error as ProviderError;
  expect(CODES).toContain(e.code);
  expect(e.code, `nobody stopped this turn, yet it said: ${e.message}`).not.toBe('aborted');
  plain(e.message);
  return e;
}

// ---------------------------------------------------------------------------
// Stand-in servers, and proof that nothing went anywhere else.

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

/** Every port a stand-in in this file has used, including ones stopped on purpose. */
const ports = new Set<number>();
let servers: FakeServer[] = [];
let sockets: net.Server[] = [];

async function server(): Promise<FakeServer> {
  const s = await new FakeServer().start();
  servers.push(s);
  ports.add(s.port);
  return s;
}

/** The address of a stand-in that has just been stopped: nothing listens there. */
async function deadUrl(): Promise<string> {
  const s = await server();
  const url = s.url;
  await s.stop();
  servers = servers.filter((x) => x !== s);
  return url;
}

/** A server below HTTP: it takes each connection, waits for the request, and hangs up without a word. */
async function hangsUp(): Promise<{ url: string; port: number; taken: () => number }> {
  let taken = 0;
  const srv = net.createServer((sock) => {
    taken++;
    sock.on('error', () => undefined);
    sock.once('data', () => sock.destroy());
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  sockets.push(srv);
  const port = (srv.address() as net.AddressInfo).port;
  ports.add(port);
  return { url: `http://127.0.0.1:${port}`, port, taken: () => taken };
}

/** Everything the code under test printed, so a key in a log line is caught too. */
const printed: string[] = [];
beforeEach(() => {
  for (const k of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void printed.push(a.map(String).join(' ')));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.map((s) => s.stop()));
  await Promise.all(sockets.map((s) => new Promise<void>((r) => s.close(() => r()))));
  servers = [];
  sockets = [];
  // Idle connections are already gone with their servers; a close that hangs is not waited for.
  await Promise.race([Promise.all(made.splice(0).map((p) => p.close().catch(() => undefined))), pause(200)]);
});

afterAll(() => {
  net.Socket.prototype.connect = realConnect;
  // Every connection went to a stand-in this file started: never a real API, never off this computer.
  expect(connects.length).toBeGreaterThan(0);
  for (const c of connects) {
    const [host, port] = [c.slice(0, c.lastIndexOf(':')), Number(c.slice(c.lastIndexOf(':') + 1))];
    expect(['127.0.0.1', 'localhost', '::1']).toContain(host);
    expect(ports.has(port), `port ${port} is one of this file's`).toBe(true);
  }
  for (const line of printed) expect(line).not.toContain(MARK);
});

const JSON_TYPE = { 'content-type': 'application/json' };

/** An error body the way each vendor shapes it. */
function errorBody(shape: ShapeName, status: number, message: string, type = 'invalid_request_error'): string {
  switch (shape) {
    case 'openai':
    case 'compatible':
      return JSON.stringify({ error: { message, type, param: null, code: type } });
    case 'anthropic':
      return JSON.stringify({ type: 'error', error: { type, message }, request_id: 'req_launch_eve' });
    case 'gemini':
      return JSON.stringify({ error: { code: status, message, status: type.toUpperCase(), details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: type.toUpperCase(), domain: 'googleapis.com', metadata: { service: 'generativelanguage.googleapis.com' } }] } });
    case 'ollama':
      return JSON.stringify({ error: message });
  }
}

const GATEWAY_PAGE = (status: number, words: string): string =>
  `<!DOCTYPE html>\n<html>\n<head><title>${status} ${words}</title></head>\n<body>\n<center><h1>${status} ${words}</h1></center>\n<hr><center>nginx/1.27.3</center>\n</body>\n</html>\n`;

// ---------------------------------------------------------------------------
// The cases.

const ONE = '{"actions":[{"do":"click","ref":"e7"}]}';
const SEVERAL = '{"actions":[{"do":"fill","ref":"e2","text":"Ada Lovelace"},{"do":"fill","ref":"e3","text":"ada@example.com"},{"do":"select","ref":"e4","option":"Pro"}]}';
const THREE: ModelAction[] = [
  { do: 'fill', ref: 'e2', text: 'Ada Lovelace' },
  { do: 'fill', ref: 'e3', text: 'ada@example.com' },
  { do: 'select', ref: 'e4', option: 'Pro' },
];

const GOOD: { what: string; text: string; actions: ModelAction[] }[] = [
  { what: 'one action', text: ONE, actions: [{ do: 'click', ref: 'e7' }] },
  { what: 'several actions', text: SEVERAL, actions: THREE },
  { what: 'actions with chat before and after them', text: `Sure! Here is what I will do:\n\n${SEVERAL}\n\nLet me know if you need anything else.`, actions: THREE },
  { what: 'actions inside a code fence', text: `\`\`\`json\n${SEVERAL}\n\`\`\``, actions: THREE },
  { what: 'actions after a think block with brackets of its own', text: `<think>\nThe form has {three} fields [name, email, plan].\n</think>\n\n${SEVERAL}`, actions: THREE },
];

interface Refusal {
  what: string;
  status: number;
  /** The server's own words, per vendor where they differ. */
  says: string | Partial<Record<ShapeName, string>>;
  type?: string;
  /** Send a gateway's HTML page instead of the vendor's JSON. */
  page?: string;
  code: ProviderErrorCode;
  /** How many times the adapter asks before it gives up. */
  asks: number;
  /** What the message must tell the person. */
  tells: RegExp;
}

const REFUSALS: Refusal[] = [
  { what: 'a key the server turns down (401)', status: 401, says: 'Invalid authentication credentials.', type: 'authentication_error', code: 'auth', asks: 1, tells: /\bkey\b/ },
  { what: 'a key that may not use the model (403)', status: 403, says: 'This key does not have permission to use the requested model.', type: 'permission_error', code: 'auth', asks: 1, tells: /isn't allowed to use/ },
  {
    what: 'a model the server does not have (404)',
    status: 404,
    says: {
      openai: 'The model `gpt-6-luna` does not exist or you do not have access to it.',
      compatible: 'Invalid model identifier "qwen3-vl-2b". Please specify a valid downloaded model.',
      anthropic: 'model: claude-haiku-5-5',
      gemini: 'models/gemini-2.5-flash-lite is not found for API version v1beta, or is not supported for generateContent. Call ListModels to see the list of available models and their supported methods.',
      ollama: "model 'qwen3-vl:2b-instruct' not found",
    },
    type: 'not_found_error',
    code: 'model-missing',
    asks: 1,
    tells: /doesn't have|no model called/,
  },
  // Words about something no adapter can leave out. A refusal that names an optional part of the request is asked
  // again without that part: anthropic-request.test.ts and gemini-request.test.ts.
  { what: 'a request the server will not take (400)', status: 400, says: 'The request holds no message to answer.', code: 'bad-request', asks: 1, tells: /refused the request: .*The request holds no message to answer/ },
  {
    what: 'more words than the model can read (400)',
    status: 400,
    says: {
      openai: 'Your input exceeds the context window of this model. Please adjust your input and try again.',
      compatible: 'The number of tokens to keep from the initial prompt is greater than the context length. Try to load the model with a larger context length, or provide a shorter input.',
      anthropic: 'prompt is too long: 213462 tokens > 200000 maximum',
      gemini: 'The input token count (1203411) exceeds the maximum number of tokens allowed (1048576).',
      ollama: 'prompt too long; exceeded max context length by 412 tokens',
    },
    code: 'context-too-long',
    asks: 1,
    tells: /too long for/,
  },
  { what: 'a request too big to accept (413)', status: 413, says: 'Request exceeds the maximum allowed number of bytes.', type: 'request_too_large', code: 'context-too-long', asks: 1, tells: /too long for/ },
  { what: 'a server that says the request took too long (408)', status: 408, says: 'Request timed out.', type: 'timeout_error', code: 'timeout', asks: 1, tells: /took too long to answer/ },
  { what: 'an account with nothing left to spend (402)', status: 402, says: 'Insufficient Balance', type: 'payment_required', code: 'quota', asks: 1, tells: /out of credit/ },
  { what: 'too many requests, with no wait named (429)', status: 429, says: 'Rate limit reached for requests. Please slow down.', type: 'rate_limit_error', code: 'rate-limit', asks: 3, tells: /limiting requests/ },
  { what: 'a fault on the server (500)', status: 500, says: 'The server had an error while processing your request. Sorry about that!', type: 'server_error', code: 'server', asks: 3, tells: /problem on its side \(error 500\)\. Try again/ },
  { what: 'a gateway’s error page (502)', status: 502, says: '', page: 'Bad Gateway', code: 'server', asks: 3, tells: /problem on its side \(error 502\)\. Try again/ },
  { what: 'a gateway that gave up waiting (504)', status: 504, says: '', page: 'Gateway Time-out', code: 'server', asks: 3, tells: /problem on its side \(error 504\)\. Try again/ },
];

const reasonOf = (r: Refusal, shape: ShapeName): string => (typeof r.says === 'string' ? r.says : (r.says[shape] ?? ''));

function refusalReply(r: Refusal, shape: ShapeName): Reply {
  if (r.page) return { status: r.status, headers: { 'content-type': 'text/html' }, body: GATEWAY_PAGE(r.status, r.page) };
  return { status: r.status, headers: JSON_TYPE, body: errorBody(shape, r.status, reasonOf(r, shape), r.type) };
}

/** What a model can write that is no use: each must end the turn with a reason, and never with an action. */
const NONSENSE: { what: string; text: string; problem?: RegExp; bad?: number }[] = [
  { what: 'noise', text: '@@##~~ %%% \u0007 not-json ((( ;;; ]]} ~~', problem: /no JSON/ },
  { what: 'noise with brackets that never pair up', text: '}{ ][ ~~ {{{ [[ "' },
  { what: 'half a JSON object', text: '{"actions":[{"do":"fill","ref":"e2","te', problem: /middle of an action/ },
  { what: 'a JSON object that is not an action', text: '{"weather":"sunny","high":21}', bad: 1 },
  { what: 'an action Bungee does not have', text: '{"actions":[{"do":"teleport","to":"Mars"}]}', bad: 1 },
  { what: 'an action with the wrong kinds of values', text: '{"actions":[{"do":"fill","ref":{"id":2},"text":["Ada"]},{"do":"click","ref":null},{"do":7}]}', bad: 3 },
  { what: 'an empty list of actions', text: '{"actions":[]}', problem: /no actions/ },
  { what: 'JSON that holds no objects', text: '[1, null, "three", true]' },
  { what: 'a web page in place of an answer', text: GATEWAY_PAGE(502, 'Bad Gateway'), problem: /no JSON/ },
  { what: 'only white space', text: ' \n\t \n', problem: /no JSON/ },
  { what: 'no words at all', text: '', problem: /no JSON/ },
  { what: 'a think block that never closes, with an action inside it', text: `<think>\nI should answer with ${ONE} but first`, problem: /no JSON/ },
];

/** Cuts a streamed body a little way into one of its own JSON objects, about two thirds through. */
function cutMidObject(body: string): string {
  return body.slice(0, body.lastIndexOf('{', Math.floor(body.length * 0.66)) + 25);
}

/** One chunk no JSON parser takes: Python servers write a number that is not one as a bare NaN. */
const BAD_CHUNK: Record<ShapeName, string> = {
  openai: 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","sequence_number":3,"item_id":"msg_test","output_index":0,"content_index":0,"delta":"","logprobs":[{"logprob":NaN}]}',
  compatible: 'data: {"id":"chatcmpl-test","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"content":""},"logprobs":{"content":[{"logprob":NaN}]},"finish_reason":null}]}',
  anthropic: 'event: ping\ndata: {"type":"ping","load":NaN}',
  gemini: 'data: {"candidates":[{"content":{"parts":[{"text":""}],"role":"model"},"index":0,"avgLogprobs":NaN}]}',
  ollama: '{"model":"m","created_at":"2026-12-26T00:00:00Z","message":{"role":"assistant","content":""},"done":false,"load":NaN}',
};

/** A good streamed reply with that one chunk in the middle of it. */
function withOneBadChunk(shape: ShapeName): string {
  const between = shape === 'ollama' ? '\n' : '\n\n';
  const chunks = frames(shape, pieces(SEVERAL)).split(between);
  chunks.splice(Math.floor(chunks.length / 2), 0, BAD_CHUNK[shape]);
  return chunks.join(between);
}

/** What a broken server (or something in front of it) can send in place of a stream, with "200 OK". */
const BROKEN: { what: string; reply(shape: ShapeName): Reply; restIsGood?: boolean }[] = [
  { what: 'an HTML error page', reply: () => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: GATEWAY_PAGE(502, 'Bad Gateway') }) },
  { what: 'an empty body', reply: (shape) => ({ status: 200, headers: { 'content-type': CONTENT_TYPE[shape] }, body: '' }) },
  { what: 'a stream that ends inside one of its own JSON objects', reply: (shape) => ({ status: 200, headers: { 'content-type': CONTENT_TYPE[shape] }, body: cutMidObject(frames(shape, pieces(SEVERAL))) }) },
  // LM Studio answers a path it does not know with "200 OK" and this body.
  { what: 'one JSON document where a stream should be', reply: () => ({ status: 200, headers: JSON_TYPE, body: JSON.stringify({ error: 'Unexpected endpoint or method. (POST /api/chat)' }) }) },
  // Skipping the one bad chunk and finishing with every action is as good an end as saying why not.
  { what: 'a good stream with one chunk in it that is not valid JSON', reply: (shape) => ({ status: 200, headers: { 'content-type': CONTENT_TYPE[shape] }, body: withOneBadChunk(shape), chunkBytes: 256, gapMs: 1 }), restIsGood: true },
];

/** An error that arrives inside a stream that opened with "200 OK", in the vendor's own shape. Gemini has none of its own. */
function errorMidStream(shape: ShapeName, message: string): string | null {
  const started = pieces('{"actions":[', 4);
  switch (shape) {
    case 'openai':
      return (
        sse([
          { event: 'response.created', data: { type: 'response.created', sequence_number: 0, response: { id: 'resp_test', status: 'in_progress', output: [] } } },
          ...started.map((delta, i) => ({ event: 'response.output_text.delta', data: { type: 'response.output_text.delta', sequence_number: i + 1, item_id: 'msg_test', output_index: 0, content_index: 0, delta, logprobs: [] } })),
        ]) + sse([{ event: 'error', data: { type: 'error', code: 'server_error', message, param: null, sequence_number: 9 } }])
      );
    case 'compatible':
      return sse([
        ...started.map((content) => ({ data: { id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: { content }, finish_reason: null }] } })),
        { data: { id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'm', error: { code: 'server_error', message }, choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }] } },
      ]);
    case 'anthropic':
      return sse([
        { event: 'message_start', data: { type: 'message_start', message: { id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 900, output_tokens: 1 } } } },
        { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
        ...started.map((text) => ({ event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } })),
        { event: 'error', data: { type: 'error', error: { type: 'overloaded_error', message } } },
      ]);
    case 'gemini':
      return null;
    case 'ollama':
      return ndjson([...started.map((content) => ({ model: 'm', created_at: '2026-12-26T00:00:00Z', message: { role: 'assistant', content }, done: false })), { error: message }]);
  }
}

describe.each(SHAPES)('$name adapter', (shape) => {
  const stream = { status: 200, headers: { 'content-type': CONTENT_TYPE[shape.name] } };
  const saying = (text: string, n = 4): Reply => ({ ...stream, body: frames(shape.name, pieces(text, n)) });

  // 1. Replies that are fine.

  it.each(GOOD)('turns $what into exactly those actions, and reports what the turn used', async ({ text, actions }) => {
    const s = await server();
    s.reply(saying(text));
    const { events, error } = await attempt(make(shape, s.url));
    expect(error).toBeNull();
    expect(actionsOf(events)).toEqual(actions);
    expect(badOf(events)).toEqual([]);
    const usage = events.filter((e) => e.type === 'usage');
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ usage: { inputTokens: 900, outputTokens: 60 } });
    expect(events.indexOf(usage[0]!)).toBeLessThan(events.length - 1);
    expect(events.at(-1)).toEqual({ type: 'done', stop: 'end', problem: null });
    expect(s.requests).toHaveLength(1);
  });

  // 3. Refusals, by status.

  it.each(REFUSALS)('reports $what as "$code", having asked $asks time(s)', async (r) => {
    const s = await server();
    s.reply(refusalReply(r, shape.name));
    const { events, error } = await attempt(make(shape, s.url));
    const e = forAPerson(error);
    expect(e.code).toBe(r.code);
    expect(e.message).toMatch(r.tells);
    expect(e.attempts).toBe(r.asks);
    expect(s.requests).toHaveLength(r.asks);
    expect(events).toEqual([]);
    // A missing model is named, so the person knows which one to fetch or change.
    if (r.code === 'model-missing') expect(e.message).toContain(shape.model);
    // With no wait named by the server, none is made up.
    if (r.status === 429) expect(e.retryAfterMs).toBeNull();
  });

  it('reads the wait on a rate limit from retry-after-ms, and from a date', async () => {
    const s = await server();
    const body = errorBody(shape.name, 429, 'Rate limit reached for requests. Please slow down.', 'rate_limit_error');
    s.reply({ status: 429, headers: { ...JSON_TYPE, 'retry-after-ms': '7000' }, body });
    const ms = forAPerson((await attempt(make(shape, s.url))).error);
    expect(ms).toMatchObject({ code: 'rate-limit', retryAfterMs: 7000, attempts: 1 });

    const t = await server();
    t.reply({ status: 429, headers: { ...JSON_TYPE, 'retry-after': new Date(Date.now() + 90_000).toUTCString() }, body });
    const date = forAPerson((await attempt(make(shape, t.url))).error);
    expect(date.code).toBe('rate-limit');
    expect(date.retryAfterMs).toBeGreaterThan(80_000);
    expect(date.retryAfterMs).toBeLessThanOrEqual(90_000);
  });

  it('waits out a short rate limit each time it is asked to, and names the wait when it gives up', async () => {
    const s = await server();
    s.reply({ status: 429, headers: { ...JSON_TYPE, 'retry-after-ms': '40' }, body: errorBody(shape.name, 429, 'Rate limit reached for requests. Please slow down.', 'rate_limit_error') });
    const { error, ms } = await attempt(make(shape, s.url));
    expect(forAPerson(error)).toMatchObject({ code: 'rate-limit', retryAfterMs: 40, attempts: 3 });
    expect(s.requests).toHaveLength(3);
    expect(ms).toBeGreaterThanOrEqual(75);
  });

  it('does not paste a gateway’s HTML page into the message when the page comes with a 4xx', async () => {
    for (const [status, words] of [
      [400, 'Bad Request'],
      [403, 'Forbidden'],
    ] as const) {
      const s = await server();
      s.reply({ status, headers: { 'content-type': 'text/html' }, body: GATEWAY_PAGE(status, words) });
      const e = forAPerson((await attempt(make(shape, s.url))).error);
      expect(e.code).toBe(status === 403 ? 'auth' : 'bad-request');
    }
  });

  // 4. Replies that make no sense.

  it.each(NONSENSE)('a model that answers with $what ends the turn with a reason and no action', async ({ text, problem, bad }) => {
    const s = await server();
    s.reply(saying(text));
    const { events, error } = await attempt(make(shape, s.url));
    expect(error).toBeNull();
    expect(actionsOf(events)).toEqual([]);
    const done = doneOf(events);
    expect(done).toMatchObject({ type: 'done', stop: 'end' });
    expect(badOf(events).length > 0 || !!done?.problem, 'a bad-action event, or a done event that says why').toBe(true);
    if (problem) expect(done?.problem).toMatch(problem);
    if (bad !== undefined) expect(badOf(events)).toHaveLength(bad);
    for (const b of badOf(events)) expect(b.type === 'bad-action' && b.error.length).toBeGreaterThan(0);
  });

  it.each(BROKEN)('given $what with "200 OK", ends cleanly: a reason, or an error a person can read', async ({ reply, restIsGood }) => {
    const s = await server();
    s.reply(reply(shape.name));
    const { events, error } = await attempt(make(shape, s.url));
    if (error !== null) {
      // Never a bare SyntaxError or TypeError, never one dressed up as a message, and never "Stopped." when nobody stopped it.
      forAPerson(error);
      return;
    }
    const done = doneOf(events);
    expect(done).not.toBeNull();
    if (restIsGood && done?.problem === null && badOf(events).length === 0) {
      expect(actionsOf(events)).toEqual(THREE);
      return;
    }
    expect(badOf(events).length > 0 || !!done?.problem, 'a bad-action event, or a done event that says why').toBe(true);
  });

  it('reports an error that arrives inside an open stream, in words a person can read', async () => {
    const body = errorMidStream(shape.name, 'The model crashed while answering: unexpected EOF.');
    if (body === null) return;
    const s = await server();
    s.reply({ ...stream, body });
    const { events, error } = await attempt(make(shape, s.url));
    forAPerson(error);
    expect(actionsOf(events)).toEqual([]);
    expect(s.requests).toHaveLength(1);
  });

  // 5. The network.

  it('says the server is not running when nothing listens at its address: at once, and without asking again', async () => {
    const { error, ms } = await attempt(make(shape, await deadUrl()));
    const e = forAPerson(error);
    expect(e.code).toBe('not-running');
    expect(e.message).toBe(`${shape.vendor} isn't running. Start it and try again.`);
    expect(e.attempts).toBe(1);
    expect(ms).toBeLessThan(1000);
  });

  it('asks again when the server hangs up before answering, then says the connection was cut', async () => {
    const h = await hangsUp();
    const e = forAPerson((await attempt(make(shape, h.url))).error);
    expect(e.code).toBe('network');
    expect(e.message).toBe(`The connection to 127.0.0.1:${h.port} was cut off.`);
    expect(e.attempts).toBe(3);
    expect(h.taken()).toBe(3);
  });

  it('says the connection was cut when it drops part-way through a reply', async () => {
    const s = await server();
    const body = frames(shape.name, pieces(SEVERAL));
    s.reply({ ...stream, body, chunkBytes: 64, gapMs: 2, cutAfterBytes: Math.floor(body.length * 0.7) });
    const e = forAPerson((await attempt(make(shape, s.url))).error);
    expect(e.code).toBe('network');
    expect(e.message).toBe(`The connection to 127.0.0.1:${s.port} was cut off.`);
    expect(s.requests).toHaveLength(1);
  });

  it('gives up on a server that accepts and never answers, once, and says what to try', async () => {
    const s = await server();
    s.reply({ noHeaders: true });
    const { error, ms } = await attempt(make(shape, s.url, { timeouts: { firstByteMs: 80 } }));
    const e = forAPerson(error);
    expect(e.code).toBe('timeout');
    expect(e.message).toMatch(new RegExp(`^${shape.vendor} didn't start answering within \\d+ s\\. The model may still be loading; try again\\.$`));
    expect(e.attempts).toBe(1);
    expect(s.requests).toHaveLength(1);
    expect(ms).toBeLessThan(1000);
  });

  it('gives up on a reply that goes quiet part-way, and says that is what happened', async () => {
    const s = await server();
    const body = frames(shape.name, pieces(SEVERAL));
    s.reply({ ...stream, body, stallAfterBytes: Math.floor(body.length * 0.6) });
    const { error, ms } = await attempt(make(shape, s.url, { timeouts: { idleMs: 80 } }));
    const e = forAPerson(error);
    expect(e.code).toBe('timeout');
    expect(e.message).toMatch(new RegExp(`^${shape.vendor} stopped answering part-way`));
    expect(ms).toBeLessThan(1000);
  });

  // 6. Stopping. Tried again on a miss: the limits are wall-clock time, and the whole suite shares the processor.

  it('stops within 100 ms of a cancel that comes before the first byte, and closes the connection', { retry: 2 }, async () => {
    const s = await server();
    s.reply({ noHeaders: true });
    const ac = new AbortController();
    const running = attempt(make(shape, s.url, { timeouts: { firstByteMs: 5000 } }), ac.signal);
    for (let i = 0; i < 200 && s.requests.length === 0; i++) await pause(5);
    expect(s.requests).toHaveLength(1);
    const abortedAt = performance.now();
    ac.abort();
    const { events, error } = await running;
    expect(performance.now() - abortedAt).toBeLessThan(100);
    expect(error).toBeNull();
    expect(events).toEqual([{ type: 'done', stop: 'aborted', problem: null }]);
    for (let i = 0; i < 100 && s.requests[0]!.closedAt === null; i++) await pause(5);
    expect(s.requests[0]!.closedAt).not.toBeNull();
    expect(s.requests[0]!.closedAt! - abortedAt).toBeLessThan(150);
  });

  it('stops within 100 ms of a cancel that comes while it waits out a rate limit, and does not ask again', { retry: 2 }, async () => {
    const s = await server();
    s.reply({ status: 429, headers: { ...JSON_TYPE, 'retry-after': '2' }, body: errorBody(shape.name, 429, 'Rate limit reached for requests. Please slow down.', 'rate_limit_error') });
    const ac = new AbortController();
    const running = attempt(make(shape, s.url, { retry: { retries: 2, baseMs: 5, maxWaitMs: 5000 } }), ac.signal);
    for (let i = 0; i < 200 && s.requests.length === 0; i++) await pause(5);
    await pause(40);
    const abortedAt = performance.now();
    ac.abort();
    const { events, error } = await running;
    expect(performance.now() - abortedAt).toBeLessThan(100);
    expect(error).toBeNull();
    expect(events).toEqual([{ type: 'done', stop: 'aborted', problem: null }]);
    await pause(30);
    expect(s.requests).toHaveLength(1);
  });

  it('sends nothing at all when the task was already stopped', { retry: 2 }, async () => {
    const s = await server();
    s.reply(saying(SEVERAL));
    const ac = new AbortController();
    ac.abort();
    const { events, error, ms } = await attempt(make(shape, s.url), ac.signal);
    expect(error).toBeNull();
    expect(events).toEqual([{ type: 'done', stop: 'aborted', problem: null }]);
    expect(ms).toBeLessThan(100);
    await pause(30);
    expect(s.requests).toHaveLength(0);
  });

  // 7. The key.

  it.each([400, 401, 403, 404, 422, 429, 500])('never repeats the key when a %i reply quotes it back', async (status) => {
    const key = KEYS[shape.name];
    if (!key) return;
    const s = await server();
    s.reply({ status, headers: JSON_TYPE, body: errorBody(shape.name, status, `Incorrect API key provided: ${key}. You can find your API key at https://platform.example/account/api-keys.`) });
    const { events, error } = await attempt(make(shape, s.url));
    forAPerson(error);
    expect(JSON.stringify(events)).not.toContain(MARK);
    // The stand-in really was sent the key, so its echo is the real thing.
    expect(JSON.stringify(s.requests[0]!.headers)).toContain(key);
  });

  it('never repeats the key when an error inside an open stream quotes it back', async () => {
    const key = KEYS[shape.name];
    const body = key ? errorMidStream(shape.name, `Upstream refused the request made with "Authorization: Bearer ${key}".`) : null;
    if (body === null) return;
    const s = await server();
    s.reply({ ...stream, body });
    const { events, error } = await attempt(make(shape, s.url));
    forAPerson(error);
    expect(JSON.stringify(events)).not.toContain(MARK);
  });
});

// ---------------------------------------------------------------------------
// Cases that belong to one adapter.

describe('cases of one adapter', () => {
  const shapeOf = (name: ShapeName): Shape => SHAPES.find((s) => s.name === name)!;

  // Keys of the vendors a compatible server stands for do not all start "sk-": Groq's start "gsk_", others are bare letters and digits.
  it.each([
    ['one that starts "gsk_"', `gsk_${MARK}4f9a2c7e1bQx7TtN2mW8`],
    ['one of bare letters and digits', `${MARK}4f9a2c7e1b0d3e5a7c9b1f2e4d6a8c0b`],
  ])('a compatible server’s key is not repeated when it is %s and the server quotes it back', async (_what, key) => {
    const s = await server();
    s.reply({ status: 400, headers: JSON_TYPE, body: errorBody('compatible', 400, `Invalid request made with API key ${key}: unknown field 'foo'.`) });
    forAPerson((await attempt(make(shapeOf('compatible'), s.url, { key }))).error);
  });

  it.each([
    { who: 'Ollama', name: 'ollama', words: 'llama runner process has terminated: error:failed to create context with model' },
    { who: 'Ollama', name: 'ollama', words: 'timed out waiting for llama runner to start: context canceled' },
    { who: 'a compatible server', name: 'compatible', words: 'llama_init_from_model: failed to initialize the context: failed to allocate compute buffers' },
  ] as const)('$who failing with "$words" is a server problem, not a request that was too long', async ({ name, words }) => {
    // Running out of memory while loading a model, or a load that was cancelled: both mention a "context" that has nothing to do with the length of the request.
    const s = await server();
    s.reply({ status: 500, headers: JSON_TYPE, body: errorBody(name, 500, words, 'server_error') });
    const e = forAPerson((await attempt(make(shapeOf(name), s.url))).error);
    expect(e.message).not.toMatch(/too long/);
    expect(e.code).toBe('server');
    expect(s.requests).toHaveLength(3);
  });

  it('a compatible server’s refusal in a shape Bungee does not know is not pasted into the message as JSON', async () => {
    // FastAPI servers (vLLM, llama-cpp-python, MLX) refuse a bad request this way.
    const s = await server();
    s.reply({ status: 422, headers: JSON_TYPE, body: JSON.stringify({ detail: [{ type: 'missing', loc: ['body', 'messages'], msg: 'Field required', input: { model: 'qwen3-vl-2b', stream: true } }] }) });
    const e = forAPerson((await attempt(make(shapeOf('compatible'), s.url))).error);
    expect(e.code).toBe('bad-request');
    expect(s.requests).toHaveLength(1);
  });

  it('a compatible server that refuses a JSON schema is asked again for plain JSON, and the reply still becomes actions', async () => {
    const s = await server();
    const good = { status: 200, headers: { 'content-type': CONTENT_TYPE.compatible }, body: frames('compatible', pieces(SEVERAL)) };
    s.reply({ status: 400, headers: JSON_TYPE, body: errorBody('compatible', 400, "'response_format.type' : value is not one of the allowed values ['text','json_object']") }, good);
    const { events, error } = await attempt(make(shapeOf('compatible'), s.url));
    expect(error).toBeNull();
    expect(actionsOf(events)).toEqual(THREE);
    const formats = s.requests.map((r) => (JSON.parse(r.body) as { response_format?: { type: string } }).response_format?.type);
    expect(formats).toEqual(['json_schema', 'json_object']);
  });

  it('a compatible server that refuses to report usage as it streams is asked again without that', async () => {
    const s = await server();
    const good = { status: 200, headers: { 'content-type': CONTENT_TYPE.compatible }, body: frames('compatible', pieces(SEVERAL)) };
    s.reply({ status: 400, headers: JSON_TYPE, body: errorBody('compatible', 400, 'Unrecognized request argument supplied: stream_options') }, good);
    const { events, error } = await attempt(make(shapeOf('compatible'), s.url));
    expect(error).toBeNull();
    expect(actionsOf(events)).toEqual(THREE);
    expect(s.requests.map((r) => 'stream_options' in (JSON.parse(r.body) as object))).toEqual([true, false]);
  });

  it('a compatible server that refuses every form of structured reply is reported after three tries, with its reason', async () => {
    const s = await server();
    s.reply({ status: 400, headers: JSON_TYPE, body: errorBody('compatible', 400, 'response_format is not supported by this model') });
    const e = forAPerson((await attempt(make(shapeOf('compatible'), s.url))).error);
    expect(e.code).toBe('bad-request');
    expect(e.message).toMatch(/refused the request: response_format is not supported by this model/);
    expect(s.requests).toHaveLength(3);
  });

  it('Anthropic’s reason for a refusal is given in its own words, without the status number or the request’s id and path', async () => {
    const s = await server();
    s.reply({ status: 400, headers: JSON_TYPE, body: errorBody('anthropic', 400, 'messages.0.content: Input should be a valid list') });
    const e = forAPerson((await attempt(make(shapeOf('anthropic'), s.url))).error);
    expect(e.code).toBe('bad-request');
    expect(e.message).toMatch(/^Anthropic refused the request: messages\.0\.content: Input should be a valid list\.?$/);
  });

  it('a compatible server that sends keep-alive comments between chunks gives the same actions', async () => {
    // OpenRouter sends ": OPENROUTER PROCESSING" while a model warms up.
    const shape = shapeOf('compatible');
    const s = await server();
    const body = frames('compatible', pieces(SEVERAL, 12))
      .split('\n\n')
      .join('\n\n: OPENROUTER PROCESSING\n\n');
    s.reply({ status: 200, headers: { 'content-type': CONTENT_TYPE.compatible }, body: `: OPENROUTER PROCESSING\n\n${body}` });
    const { events, error } = await attempt(make(shape, s.url));
    expect(error).toBeNull();
    expect(actionsOf(events)).toEqual(THREE);
    expect(doneOf(events)).toMatchObject({ stop: 'end', problem: null });
  });

  it('Ollama is not sent a request that would not fit its context, and says what to change', async () => {
    const s = await server();
    s.reply({ status: 200, headers: { 'content-type': CONTENT_TYPE.ollama }, body: frames('ollama', pieces(ONE)) });
    const p = new OllamaProvider({ model: 'qwen3-vl:2b-instruct', baseUrl: s.url, contextTokens: 256, timeouts: TIMEOUTS, retry: RETRY });
    made.push(p);
    const e = forAPerson((await attempt(p)).error);
    expect(e.code).toBe('context-too-long');
    expect(e.message).toMatch(/room for 256\. Raise the context length in Settings or start a new task\.$/);
    expect(s.requests).toHaveLength(0);
  });

  it('Ollama names the command that fetches a model it does not have', async () => {
    const s = await server();
    s.reply({ status: 404, headers: JSON_TYPE, body: JSON.stringify({ error: "model 'qwen3-vl:2b-instruct' not found" }) });
    const e = forAPerson((await attempt(make(shapeOf('ollama'), s.url))).error);
    expect(e.message).toBe("Ollama doesn't have qwen3-vl:2b-instruct. Download it with: ollama pull qwen3-vl:2b-instruct");
  });

  it('Anthropic running out of context part-way is reported as a task grown too long', async () => {
    const s = await server();
    const body = sse([
      { event: 'message_start', data: { type: 'message_start', message: { id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 900, output_tokens: 1 } } } },
      { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: 'model_context_window_exceeded', stop_sequence: null }, usage: { output_tokens: 1 } } },
      { event: 'message_stop', data: { type: 'message_stop' } },
    ]);
    s.reply({ status: 200, headers: { 'content-type': CONTENT_TYPE.anthropic }, body });
    const e = forAPerson((await attempt(make(shapeOf('anthropic'), s.url))).error);
    expect(e.code).toBe('context-too-long');
    expect(e.message).toMatch(/Start a new task/);
  });

  it('Gemini’s own wait, given only inside the error body, is read and reported', async () => {
    const s = await server();
    const body = JSON.stringify({
      error: {
        code: 429,
        message: 'Resource has been exhausted (e.g. check quota).',
        status: 'RESOURCE_EXHAUSTED',
        details: [
          { '@type': 'type.googleapis.com/google.rpc.Help', links: [{ description: 'Learn more about Gemini API quotas', url: 'https://ai.google.dev/gemini-api/docs/rate-limits' }] },
          { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '39s' },
        ],
      },
    });
    s.reply({ status: 429, headers: JSON_TYPE, body });
    const e = forAPerson((await attempt(make(shapeOf('gemini'), s.url))).error);
    expect(e).toMatchObject({ code: 'rate-limit', retryAfterMs: 39_000, attempts: 1 });
    expect(s.requests).toHaveLength(1);
  });

  it('Gemini’s answer for a key that has expired is a key problem, at the key check too', async () => {
    // Google answers 400 for this, as it does for a key that is not valid, with other words and the same reason in its details.
    const expired = JSON.stringify({
      error: {
        code: 400,
        message: 'API key expired. Please renew the API key.',
        status: 'INVALID_ARGUMENT',
        details: [
          { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com', metadata: { service: 'generativelanguage.googleapis.com' } },
          { '@type': 'type.googleapis.com/google.rpc.LocalizedMessage', locale: 'en-US', message: 'API key expired. Please renew the API key.' },
        ],
      },
    });
    const s = await server();
    s.reply({ status: 400, headers: JSON_TYPE, body: expired });
    const e = forAPerson((await attempt(make(shapeOf('gemini'), s.url))).error);
    expect(e.code).toBe('auth');
    expect(await checkKey(make(shapeOf('gemini'), s.url), new AbortController().signal)).toMatchObject({ ok: false, checked: true, paste: true });
  });

  it('a refusal whose reason already ends with a full stop is not given a second one', async () => {
    const s = await server();
    s.reply({ status: 400, headers: JSON_TYPE, body: errorBody('openai', 400, "Invalid value for 'temperature': it must be between 0 and 2.") });
    const e = forAPerson((await attempt(make(shapeOf('openai'), s.url))).error);
    expect(e.message).toBe("OpenAI refused the request: Invalid value for 'temperature': it must be between 0 and 2.");
  });

  it('OpenAI failing a reply it had started is a server problem, said in its own words', async () => {
    const s = await server();
    const body = sse([
      { event: 'response.created', data: { type: 'response.created', sequence_number: 0, response: { id: 'resp_test', status: 'in_progress', output: [] } } },
      { event: 'response.failed', data: { type: 'response.failed', sequence_number: 1, response: { id: 'resp_test', status: 'failed', output: [], error: { code: 'server_error', message: 'The model produced invalid content' } } } },
    ]);
    s.reply({ status: 200, headers: { 'content-type': CONTENT_TYPE.openai }, body });
    const e = forAPerson((await attempt(make(shapeOf('openai'), s.url))).error);
    expect(e.code).toBe('server');
    expect(e.message).toMatch(/couldn't finish the reply: The model produced invalid content/);
  });
});

// ---------------------------------------------------------------------------
// The test of a model in Settings. What it finds, and its notes, are shown to the person as they are.

// ---------------------------------------------------------------------------
// A 404 is two different mistakes: the model's name, or the server's address.

/** What a server answers when the path Bungee asked for is not one of its own. None of them names a model. */
const NO_SUCH_PATH: { what: string; headers: Record<string, string>; body: string }[] = [
  { what: 'a web server’s own page', headers: { 'content-type': 'text/html' }, body: GATEWAY_PAGE(404, 'Not Found') },
  { what: 'the bare words of a Go server', headers: { 'content-type': 'text/plain; charset=utf-8' }, body: '404 page not found\n' },
  { what: 'a Python server’s "Not Found"', headers: JSON_TYPE, body: JSON.stringify({ detail: 'Not Found' }) },
  { what: 'a Node server’s "Cannot POST"', headers: { 'content-type': 'text/html; charset=utf-8' }, body: '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n<pre>Cannot POST /v1/chat/completions</pre>\n</body>\n</html>\n' },
  { what: 'an API that says the address is not one of its own', headers: JSON_TYPE, body: JSON.stringify({ error: { message: 'Invalid URL (POST /v1/chat/completionz)', type: 'invalid_request_error', param: null, code: null } }) },
  { what: 'nothing at all', headers: {}, body: '' },
];

describe.each(SHAPES)('a 404 from a stand-in $name server', (shape) => {
  it.each(NO_SUCH_PATH)('with $what is a wrong address, not a missing model, and is not asked again', async ({ headers, body }) => {
    const s = await server();
    s.reply({ status: 404, headers, body });
    const e = forAPerson((await attempt(make(shape, s.url))).error);
    expect(e.code).toBe('not-running');
    expect(e.message).toMatch(/there is no model server at the address Bungee was given \(error 404\)\. Check the address in Settings › Model\./);
    // It names the place that answered, and says nothing about a model the person would then go looking for.
    expect(e.message).toContain(new URL(s.url).host);
    expect(e.message).not.toMatch(/no model called|doesn't have|pull/);
    // Asking the same address again cannot help.
    expect(s.requests).toHaveLength(1);
  });

  it('that names the model is still a missing model, with what to do about it', async () => {
    const said: Record<ShapeName, string> = {
      openai: `The model \`${shape.model}\` does not exist or you do not have access to it.`,
      compatible: `Invalid model identifier "${shape.model}". Please specify a valid downloaded model.`,
      anthropic: `model: ${shape.model}`,
      gemini: `models/${shape.model} is not found for API version v1beta, or is not supported for generateContent.`,
      ollama: `model '${shape.model}' not found`,
    };
    const s = await server();
    s.reply({ status: 404, headers: JSON_TYPE, body: errorBody(shape.name, 404, said[shape.name], 'not_found_error') });
    const e = forAPerson((await attempt(make(shape, s.url))).error);
    expect(e.code).toBe('model-missing');
    expect(e.message).not.toMatch(/address/);
    expect(s.requests).toHaveLength(1);
  });

  it('that gives the model’s name and no other word about it is still a missing model', async () => {
    const s = await server();
    s.reply({ status: 404, headers: JSON_TYPE, body: errorBody(shape.name, 404, `${shape.model} was not found`, 'not_found_error') });
    expect(forAPerson((await attempt(make(shape, s.url))).error).code).toBe('model-missing');
  });
});

describe('a wrong address, where it shows', () => {
  const shapeOf = (name: ShapeName): Shape => SHAPES.find((s) => s.name === name)!;

  it('tells the person what a right address looks like, for a server whose address they typed', async () => {
    const s = await server();
    s.reply({ status: 404, headers: { 'content-type': 'text/plain' }, body: '404 page not found\n' });
    const e = forAPerson((await attempt(make(shapeOf('compatible'), s.url))).error);
    expect(e.message).toMatch(/Check the address in Settings › Model\. For most servers it ends in \/v1, as in http:\/\/127\.0\.0\.1:1234\/v1\.$/);
    // The other servers have one address each, so there is nothing to add.
    const o = await server();
    o.reply({ status: 404, headers: { 'content-type': 'text/plain' }, body: '404 page not found\n' });
    expect(forAPerson((await attempt(make(shapeOf('ollama'), o.url))).error).message).toMatch(/Check the address in Settings › Model\.$/);
  });

  it('leaves a key just saved unchecked, and does not ask for it to be pasted again', async () => {
    for (const shape of KEYED) {
      const s = await server();
      s.reply({ status: 404, headers: { 'content-type': 'text/html' }, body: GATEWAY_PAGE(404, 'Not Found') });
      const c = await checkKey(make(shape, s.url), new AbortController().signal);
      expect(c, shape.name).toMatchObject({ ok: true, checked: false });
      expect(c.paste, shape.name).toBeUndefined();
      expect(c.message, shape.name).toMatch(/Check the address in Settings › Model/);
    }
  });

  it('stops the model test at once with that reason, instead of finding the model to have no eyes and no tools', async () => {
    for (const shape of SHAPES) {
      const s = await server();
      s.reply({ status: 404, headers: { 'content-type': 'text/html' }, body: GATEWAY_PAGE(404, 'Not Found') });
      const e = forAPerson(await make(shape, s.url).probe(new AbortController().signal).catch((x: unknown) => x));
      expect(e.code, shape.name).toBe('not-running');
      expect(s.requests.length, shape.name).toBe(1);
    }
  });
});

// ---------------------------------------------------------------------------
// The words of a refusal: what the person reads, and what the next try is decided on.

describe('a refusal from a compatible server', () => {
  const shape = SHAPES.find((s) => s.name === 'compatible')!;
  const good = () => ({ status: 200, headers: { 'content-type': CONTENT_TYPE.compatible }, body: frames('compatible', pieces(SEVERAL)) });
  const formats = (s: FakeServer) => s.requests.map((r) => (JSON.parse(r.body) as { response_format?: { type: string } }).response_format?.type);
  const saying = (text: string): Reply => ({ status: 200, headers: { 'content-type': CONTENT_TYPE.compatible }, body: frames('compatible', pieces(text)) });

  it.each([
    ['its own sentence with JSON in the middle of it', JSON_TYPE, errorBody('compatible', 400, 'Expected one of {"type": "text"} or {"type": "json_object"} for response_format')],
    ['a list of what is wrong with each field, as a Python server gives it', JSON_TYPE, JSON.stringify({ detail: [{ type: 'literal_error', loc: ['body', 'response_format', 'type'], msg: "Input should be 'text' or 'json_object'", input: 'json_schema' }] })],
    ['a body in a shape of its own that still names the field', JSON_TYPE, JSON.stringify({ object: 'error', code: 400, reason: { field: 'response_format', problem: 'unsupported' } })],
  ])('that turns down the reply format in %s is asked again without it, and the reply becomes actions', async (_what, headers, body) => {
    const s = await server();
    s.reply({ status: 400, headers, body }, good());
    const { events, error } = await attempt(make(shape, s.url));
    expect(error).toBeNull();
    expect(actionsOf(events)).toEqual(THREE);
    expect(formats(s)).toEqual(['json_schema', 'json_object']);
  });

  it('that turns down stream_options in a sentence with JSON in it is asked again without that option', async () => {
    const s = await server();
    s.reply({ status: 400, headers: JSON_TYPE, body: errorBody('compatible', 400, 'Invalid request: {"stream_options": ["Unknown field."]}') }, good());
    const { events, error } = await attempt(make(shape, s.url));
    expect(error).toBeNull();
    expect(actionsOf(events)).toEqual(THREE);
    expect(s.requests.map((r) => 'stream_options' in (JSON.parse(r.body) as object))).toEqual([true, false]);
  });

  it('that sends the whole request back beside an unrelated reason is not asked again for the reply format', async () => {
    // A Python server echoes what it was sent. The reply format is named in that echo, and is not what was wrong.
    const s = await server();
    s.reply({ status: 422, headers: JSON_TYPE, body: JSON.stringify({ detail: [{ type: 'missing', loc: ['body', 'messages'], msg: 'Field required', input: { model: shape.model, stream: true, response_format: { type: 'json_schema' } } }] }) });
    const e = forAPerson((await attempt(make(shape, s.url))).error);
    expect(s.requests).toHaveLength(1);
    // The reason is read from the body, which the library that talks to the server reports as "no body".
    expect(e.message).toBe(`LM Studio refused the request: Field required (messages).`);
  });

  it.each([
    ['a sentence with quoted words and a colon', 'Invalid value for "role": "tool" is not allowed here'],
    ['a sentence with brackets in a field’s name', "Invalid value for 'messages[0].content': expected \"type\": \"text\""],
    ['a sentence with a less-than sign', 'top_p must satisfy 0 <p <= 1'],
  ])('given in %s is shown whole, to the last letter', async (_what, words) => {
    const s = await server();
    s.reply({ status: 400, headers: JSON_TYPE, body: errorBody('compatible', 400, words) });
    const { error } = await attempt(make(shape, s.url));
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).message).toBe(`LM Studio refused the request: ${words}.`);
  });

  it('keeps the server’s words for its own use and never shows them: the line for the person stays one short line', async () => {
    const s = await server();
    s.reply({ status: 400, headers: JSON_TYPE, body: JSON.stringify({ object: 'error', code: 400, reason: { field: 'temperature', problem: 'out of range' } }) });
    const e = forAPerson((await attempt(make(shape, s.url))).error);
    expect(e.message).toBe(`LM Studio refused the request (error 400).`);
    expect(e.serverSaid).toContain('temperature');
  });

  it('never repeats a key of bare letters and digits that an error inside an open stream quotes back', async () => {
    const key = `${MARK}4f9a2c7e1b0d3e5a7c9b1f2e4d6a8c0b`;
    const body = errorMidStream('compatible', `Upstream refused the request made with "Authorization: Bearer ${key}".`);
    expect(body).not.toBeNull();
    const s = await server();
    s.reply({ status: 200, headers: { 'content-type': CONTENT_TYPE.compatible }, body: body! });
    const e = forAPerson((await attempt(make(shape, s.url, { key }))).error);
    expect(e.serverSaid ?? '').not.toContain(MARK);
    expect(JSON.stringify(s.requests[0]!.headers)).toContain(key);
  });

  it('whose tools check answers in a shape nobody expected has that noted, and the rest of the model test goes on', async () => {
    const s = await server();
    s.reply(saying('1 2 3 4 5'), saying('1 2 3 4 5'), saying('Red.'), { status: 200, headers: JSON_TYPE, body: JSON.stringify({ id: 'x', object: 'chat.completion' }) }, saying('{"colour":"blue","sure":true}'));
    const found = await make(shape, s.url).probe(new AbortController().signal);
    expect(found.vision).toBe(true);
    expect(found.tools).toBe('unknown');
    expect(found.structuredOutput).toBe('json-schema');
    expect(found.notes).toContain('Tools: the check did not finish.');
    for (const note of found.notes) plain(note);
  });
});

describe.each(SHAPES)('testing a model on a stand-in $name server', (shape) => {
  const saying = (text: string): Reply => ({ status: 200, headers: { 'content-type': CONTENT_TYPE[shape.name] }, body: frames(shape.name, pieces(text)) });
  const signal = (): AbortSignal => new AbortController().signal;

  it('stops with the plain reason when the server is not running', async () => {
    const e = forAPerson(await make(shape, await deadUrl()).probe(signal()).catch((x: unknown) => x));
    expect(e.code).toBe('not-running');
  });

  it('stops with the plain reason when the key is turned down', async () => {
    const s = await server();
    const r = rejectedKey(shape.name);
    s.reply({ status: r.status, headers: JSON_TYPE, body: r.body });
    const e = forAPerson(await make(shape, s.url).probe(signal()).catch((x: unknown) => x));
    expect(e.code).toBe('auth');
  });

  it('finds a model whose server refuses a tool to have no tools, and writes nothing raw in its notes', async () => {
    const s = await server();
    // The test asks five times: twice for speed, once with a picture, once with a tool, once with a schema. Ollama is then asked about the model.
    s.reply(
      saying('1 2 3 4 5'),
      saying('1 2 3 4 5'),
      saying('Red.'),
      { status: 400, headers: JSON_TYPE, body: errorBody(shape.name, 400, `${shape.model} does not support tools`) },
      saying('{"colour":"blue","sure":true}'),
      { status: 200, headers: JSON_TYPE, body: JSON.stringify({ capabilities: ['completion', 'vision'], model_info: { 'qwen3vl.context_length': 32_768 } }) },
    );
    const found = await make(shape, s.url).probe(signal());
    expect(found.vision).toBe(true);
    expect(found.structuredOutput).toBe('json-schema');
    // A refusal is an answer: the same test already reads a refused picture as "cannot see".
    expect.soft(found.tools).toBe(false);
    for (const note of found.notes) plain(note);
  });
});

// ---------------------------------------------------------------------------
// 2. A key that was never saved.

describe('a key that was never saved', () => {
  it.each(['openai', 'anthropic', 'gemini'] as const)('%s is not started without one, and the message says where to add it', (kind) => {
    expect(KEY_NEEDED[kind]).toBe(true);
    for (const none of [null, '']) {
      let thrown: unknown = null;
      try {
        createProvider({ kind, model: '' }, none);
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(MissingKey);
      expect((thrown as MissingKey).kind).toBe(kind);
      expect((thrown as Error).message).toBe(`No API key saved for ${kind}. Add one in Settings.`);
    }
  });

  it('Ollama and a compatible server are started without one', async () => {
    expect([KEY_NEEDED.ollama, KEY_NEEDED['openai-compatible']]).toEqual([false, false]);
    const ollama = createProvider({ kind: 'ollama', model: '' }, null);
    const compatible = createProvider({ kind: 'openai-compatible', model: 'qwen3-vl-2b', baseUrl: 'http://127.0.0.1:1234/v1' }, null);
    expect([ollama.id, compatible.id]).toEqual(['ollama', 'openai-compatible']);
    // Making an adapter opens no connection; the check after this file's tests proves it.
    await Promise.all([ollama.close(), compatible.close()]);
  });

  it('a compatible server with no address is refused with an example of one', () => {
    expect(() => createProvider({ kind: 'openai-compatible', model: 'qwen3-vl-2b' }, null)).toThrow(/needs its address, e\.g\. http:\/\/127\.0\.0\.1:1234\/v1/);
  });
});

// ---------------------------------------------------------------------------
// 5 and 7, for a provider in the cloud. A stand-in on loopback always counts as "on this
// computer", so the cloud's wording is checked where it is chosen, with the errors undici gives.

describe('how a cloud provider’s failures are worded', () => {
  const cloud: ErrorContext = { vendor: 'OpenAI', model: 'gpt-6-luna', endpoint: 'api.openai.com', local: false };
  const wire = (code: string, message: string): Error => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(message), { code }) });
  const status = (n: number, message: string): Error => Object.assign(new Error(`${n} ${message}`), { status: n, error: { message } });

  it.each<[string, unknown, ProviderErrorCode, RegExp]>([
    ['nothing answering at the address', wire('ECONNREFUSED', 'connect ECONNREFUSED 203.0.113.7:443'), 'network', /^Bungee couldn't reach api\.openai\.com\.$/],
    ['no internet, so the name cannot be looked up', wire('ENOTFOUND', 'getaddrinfo ENOTFOUND api.openai.com'), 'network', /couldn't find api\.openai\.com\. Check your internet connection\.$/],
    ['a name server that does not answer', wire('EAI_AGAIN', 'getaddrinfo EAI_AGAIN api.openai.com'), 'network', /Check your internet connection\.$/],
    ['a connection that never opens', wire('UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error'), 'timeout', /couldn't connect to api\.openai\.com in time\.$/],
    ['a connection that is reset', wire('ECONNRESET', 'read ECONNRESET'), 'network', /^The connection to api\.openai\.com was cut off\.$/],
    ['no first byte', new TimedOut('first-byte', 60_000), 'timeout', /^OpenAI didn't start answering within 60 s\.$/],
    ['a reply gone quiet', new TimedOut('idle', 30_000), 'timeout', /^OpenAI stopped answering part-way \(nothing for 30 s\)\.$/],
    ['a rejected key', status(401, 'Incorrect API key provided.'), 'auth', /^Your OpenAI key was rejected\. Paste a new one in Settings\.$/],
    ['a model the key cannot use', status(404, 'The model `gpt-6-luna` does not exist or you do not have access to it.'), 'model-missing', /^OpenAI has no model called "gpt-6-luna" for this key\.$/],
  ])('%s', (_what, thrown, code, tells) => {
    const e = forAPerson(classify(thrown, null, cloud));
    expect(e.code).toBe(code);
    expect(e.message).toMatch(tells);
  });
});

// ---------------------------------------------------------------------------
// 8. The check made when a key is saved, with a real adapter behind it.

describe.each(KEYED)('checking a key just saved, with a stand-in $name server', (shape) => {
  const signal = (): AbortSignal => new AbortController().signal;
  const good = (): Reply => ({ status: 200, headers: { 'content-type': CONTENT_TYPE[shape.name] }, body: frames(shape.name, pieces('ok')) });

  it('says the key works once the model has answered', async () => {
    const s = await server();
    s.reply(good());
    expect(await checkKey(make(shape, s.url), signal())).toEqual({ ok: true, checked: true, message: '' });
  });

  it('a key the server turns down is the key’s fault, and the fix is to paste it again', async () => {
    const s = await server();
    const r = rejectedKey(shape.name);
    s.reply({ status: r.status, headers: JSON_TYPE, body: r.body });
    const c = await checkKey(make(shape, s.url), signal());
    expect(c).toMatchObject({ ok: false, checked: true, paste: true });
    expect(c.message).toMatch(/\bkey\b/);
    expect(c.message).not.toContain(MARK);
  });

  it('an account with no credit is not a wrong key: pasting it again is not offered', async () => {
    const s = await server();
    s.reply({ status: 429, headers: JSON_TYPE, body: errorBody(shape.name, 429, 'You exceeded your current quota, please check your plan and billing details.', 'insufficient_quota') });
    const c = await checkKey(make(shape, s.url), signal());
    expect(c).toMatchObject({ ok: false, checked: true });
    expect(c.paste).toBeUndefined();
    expect(c.message).toMatch(/out of credit/);
  });

  it('a model the server does not have is reported, with its name', async () => {
    const s = await server();
    s.reply({ status: 404, headers: JSON_TYPE, body: errorBody(shape.name, 404, `The model ${shape.model} does not exist or you do not have access to it.`, 'not_found_error') });
    const c = await checkKey(make(shape, s.url), signal());
    expect(c).toMatchObject({ ok: false, checked: true });
    expect(c.message).toContain(shape.model);
  });

  it('being unable to reach the server leaves the key unchecked: neither good nor bad', async () => {
    const c = await checkKey(make(shape, await deadUrl()), signal());
    expect(c).toMatchObject({ ok: true, checked: false });
    expect(c.message).toMatch(/isn't running|couldn't reach/);
  });

  it('a server that never answers leaves the key unchecked', async () => {
    const s = await server();
    s.reply({ noHeaders: true });
    const c = await checkKey(make(shape, s.url, { timeouts: { firstByteMs: 80 } }), signal());
    expect(c).toMatchObject({ ok: true, checked: false });
    expect(c.message).toMatch(/didn't start answering/);
  });

  it('a provider having trouble of its own leaves the key unchecked', async () => {
    const s = await server();
    s.reply({ status: 503, headers: JSON_TYPE, body: errorBody(shape.name, 503, 'The service is overloaded. Please try again later.', 'overloaded_error') });
    expect(await checkKey(make(shape, s.url), signal())).toMatchObject({ ok: true, checked: false });
  });

});

it('running out of time for the key check is not the same as the key working', async () => {
  // The app gives the check 30 s (engine-main.ts, checkModel), while a cloud provider is given 60 s for its first byte.
  for (const shape of KEYED) {
    const s = await server();
    s.reply({ noHeaders: true });
    const c = await checkKey(make(shape, s.url, { timeouts: { firstByteMs: 5000 } }), AbortSignal.timeout(100));
    expect(c.checked, `${shape.name}: nothing answered, so nothing was checked`).toBe(false);
  }
});

// ---------------------------------------------------------------------------
// 8. `bungee doctor`, when the model server on this computer cannot be reached.

describe('doctor, when no local model server can be reached', () => {
  /** Sends doctor's two fixed loopback addresses to stand-ins, and refuses to go anywhere else. */
  function reroute(ollama: string, lmStudio: string): typeof fetch {
    return ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('http://127.0.0.1:11434/')) return fetch(url.replace('http://127.0.0.1:11434', ollama), init);
      if (url.startsWith('http://127.0.0.1:1234/')) return fetch(url.replace('http://127.0.0.1:1234', lmStudio), init);
      throw new Error(`doctor asked for ${url}, which is not one of its two loopback addresses`);
    }) as typeof fetch;
  }

  function probes(local: LocalServer | null): DoctorProbes {
    return {
      os: 'mac',
      osVersion: '26.3',
      arch: 'arm64',
      dataDir: '/Users/x/Library/Application Support/Bungee',
      dataDirMode: () => 0o40700,
      hasToken: () => true,
      freeBytes: () => 100 * 1024 ** 3,
      app: () => Promise.resolve(null),
      localServer: () => Promise.resolve(local),
      defaultLocalModel: 'qwen3-vl:2b-instruct',
    };
  }
  const localCheck = async (local: LocalServer | null) => (await doctor(probes(local))).find((c) => c.id === 'local-model')!;

  it('names both servers and their addresses, and gives a fix line, when nothing listens at either', async () => {
    const via = reroute(await deadUrl(), await deadUrl());
    expect(await probeOllama(via, 300)).toBeNull();
    expect(await probeLmStudio(via, 300)).toBeNull();
    const found = await probeLocal(via, 300);
    expect(found).toBeNull();
    const c = await localCheck(found);
    expect(c.state).toBe('warn');
    expect(c.detail).toMatch(/No model server answered on this computer/);
    expect(c.detail).toMatch(/Ollama on 127\.0\.0\.1:11434/);
    expect(c.detail).toMatch(/LM Studio on 127\.0\.0\.1:1234/);
    expect(c.fix).toBe('Install Ollama from ollama.com, then: ollama pull qwen3-vl:2b-instruct');
    const text = doctorText(await doctor(probes(found)));
    expect(text).toMatch(/^! Local model: No model server answered on this computer/m);
    expect(text).toMatch(/^ {4}Fix: Install Ollama from ollama\.com, then: ollama pull qwen3-vl:2b-instruct$/m);
  });

  it('gives up on servers that accept and never answer, within its own short limit', async () => {
    const quiet = await server();
    quiet.reply({ noHeaders: true });
    const t0 = performance.now();
    expect(await probeLocal(reroute(quiet.url, quiet.url), 60)).toBeNull();
    expect(performance.now() - t0).toBeLessThan(1000);
  });

  it('treats servers that answer with a web page, a server error or JSON of the wrong shape as not there, without throwing', async () => {
    const page = await server();
    page.reply({ status: 200, headers: { 'content-type': 'text/html' }, body: GATEWAY_PAGE(502, 'Bad Gateway') });
    const broken = await server();
    broken.reply({ status: 500, headers: JSON_TYPE, body: '{"error":"boom"}' });
    expect(await probeLocal(reroute(page.url, broken.url), 300)).toBeNull();
    const odd = await server();
    odd.reply({ status: 200, headers: JSON_TYPE, body: JSON.stringify({ version: 7, models: 'none', data: 'none' }) });
    const found = await probeLocal(reroute(odd.url, odd.url), 300);
    expect(found === null || found.models.length === 0).toBe(true);
    expect((await localCheck(found)).state).toBe('warn');
  });

  it('says LM Studio is running with no models, and how to get one, when Ollama is not there', async () => {
    const lm = await server();
    lm.reply({ status: 200, headers: JSON_TYPE, body: JSON.stringify({ data: [] }) });
    const found = await probeLocal(reroute(await deadUrl(), lm.url), 300);
    expect(found).toMatchObject({ name: 'LM Studio', models: [] });
    const c = await localCheck(found);
    expect(c.state).toBe('warn');
    expect(c.detail).toBe('LM Studio is running, with no models.');
    expect(c.fix).toMatch(/^Download a model that can see pictures in LM Studio/);
  });
});
