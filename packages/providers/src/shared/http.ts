// The one HTTP path every adapter uses. Each vendor SDK is handed a fetch from
// here, so timeouts, cancelling, retries and error wording are the same for all
// of them and are tested once against fake servers.
//
// undici's own fetch is used rather than the global one, so behaviour is the
// same in Electron (Node 24) and in tests (Node 22).

import { Agent, fetch as undiciFetch } from 'undici';
import { ProviderError, type ProviderErrorCode } from '@bungee/core';
import { sleep } from './text-events';

export interface Timeouts {
  /** Opening the connection. */
  connectMs: number;
  /** From sending the request to the first byte of the reply body. Local servers may load the model first. */
  firstByteMs: number;
  /** Longest wait for the next piece of a streamed reply, counted only while Bungee is waiting for it. */
  idleMs: number;
}

export const CLOUD_TIMEOUTS: Timeouts = {
  connectMs: 10_000,
  firstByteMs: 60_000,
  idleMs: 30_000,
};
export const LOCAL_TIMEOUTS: Timeouts = {
  connectMs: 3_000,
  firstByteMs: 180_000,
  idleMs: 60_000,
};

export type Phase = 'connect' | 'first-byte' | 'idle';

export class TimedOut extends Error {
  constructor(
    readonly phase: Phase,
    readonly ms: number,
  ) {
    super(`No ${phase === 'idle' ? 'data' : phase === 'connect' ? 'connection' : 'reply'} within ${ms} ms.`);
    this.name = 'TimedOut';
  }
}

/** What happened on the wire during one request. */
export interface WireRecord {
  /** The first failure the fetch itself saw: more reliable than what an SDK wraps it in. */
  failure: unknown;
  status: number | null;
  /** The server's Retry-After, kept here because some SDKs drop headers from their errors. */
  retryAfter: string | null;
  sentAt: number | null;
  firstByteAt: number | null;
  /** The start of the body of an answer that was a refusal (status 400 or more). Some SDKs keep only the shapes they know. */
  refusal: string | null;
}

type Fetch = typeof globalThis.fetch;

export interface Wire {
  /** Hand this to the SDK. */
  readonly fetch: Fetch;
  readonly record: WireRecord;
  /** Aborts anything in flight and closes the connection. */
  close(): void;
}

/**
 * SDKs add headers describing this computer (operating system, processor,
 * runtime version). Bungee sends none of that: only what the API needs.
 */
export function scrubHeaders(h: HeadersInit | undefined): [string, string][] {
  const out = new Headers(h);
  for (const k of [...out.keys()]) if (k.startsWith('x-stainless-') || k === 'x-goog-api-client') out.delete(k);
  out.set('user-agent', 'Bungee');
  return [...out.entries()];
}

/** Shared connection pool for one adapter. Keeping connections open saves a handshake per turn. */
export function makeAgent(t: Timeouts): Agent {
  // Bungee's own timers cover first byte and idle; undici's are switched off so they cannot fire first.
  return new Agent({
    connect: { timeout: t.connectMs },
    headersTimeout: 0,
    bodyTimeout: 0,
    keepAliveTimeout: 30_000,
  });
}

/**
 * A fetch for one request. It stops when `signal` aborts, times out by phase,
 * and records what went wrong.
 */
export function openWire(agent: Agent, t: Timeouts, signal: AbortSignal, now: () => number = () => performance.now()): Wire {
  const own = new AbortController();
  const record: WireRecord = {
    failure: null,
    status: null,
    retryAfter: null,
    sentAt: null,
    firstByteAt: null,
    refusal: null,
  };
  const fail = (e: unknown) => {
    if (record.failure === null) record.failure = e;
  };

  const wireFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (typeof input !== 'string' && !(input instanceof URL)) throw new Error('Bungee passes URLs, not Request objects, to fetch.');
    const ac = new AbortController();
    const merged = AbortSignal.any([ac.signal, own.signal, signal, ...(init?.signal ? [init.signal] : [])]);
    let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => ac.abort(new TimedOut('first-byte', t.firstByteMs)), t.firstByteMs);
    const stopTimer = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
    };
    const reason = (e: unknown) => (ac.signal.aborted ? ac.signal.reason : signal.aborted ? signal.reason : e);
    record.sentAt = now();

    let res: Awaited<ReturnType<typeof undiciFetch>>;
    try {
      res = await undiciFetch(input, {
        ...(init as object),
        headers: scrubHeaders(init?.headers),
        signal: merged,
        dispatcher: agent,
      } as Parameters<typeof undiciFetch>[1]);
    } catch (e) {
      stopTimer();
      fail(reason(e));
      throw reason(e);
    }
    record.status = res.status;
    record.retryAfter = res.headers.get('retry-after-ms') ? `${Number(res.headers.get('retry-after-ms')) / 1000}` : res.headers.get('retry-after');
    if (!res.body) {
      stopTimer();
      return res as unknown as Response;
    }

    const reader = res.body.getReader();
    let first = true;
    // Only a refusal's body is kept, and only its start: a reply to a turn is never copied here.
    const keeps = res.status >= 400 ? new TextDecoder() : null;
    if (keeps) record.refusal = '';
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        // The idle clock runs only while Bungee waits for data, never while the engine is busy acting.
        if (!first) timer = setTimeout(() => ac.abort(new TimedOut('idle', t.idleMs)), t.idleMs);
        try {
          const { value, done } = await reader.read();
          stopTimer();
          if (done) return controller.close();
          if (first) {
            first = false;
            record.firstByteAt = now();
          }
          if (keeps && record.refusal !== null && record.refusal.length < REFUSAL_KEPT) record.refusal = (record.refusal + keeps.decode(value, { stream: true })).slice(0, REFUSAL_KEPT);
          controller.enqueue(value);
        } catch (e) {
          stopTimer();
          fail(reason(e));
          controller.error(reason(e));
        }
      },
      cancel(why) {
        stopTimer();
        ac.abort();
        return reader.cancel(why).catch(() => undefined);
      },
    });
    return new Response(body, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers as unknown as Headers,
    });
  }) as Fetch;

  return { fetch: wireFetch, record, close: () => own.abort() };
}

/** Whom an error message is about. */
export interface ErrorContext {
  /** "OpenAI", "Ollama", "LM Studio at 127.0.0.1:1234". */
  vendor: string;
  model: string;
  /** host:port */
  endpoint: string;
  local: boolean;
  /** For local servers: the way to fix a missing model, e.g. "run: ollama pull qwen3-vl:2b". */
  pullHint?: string;
  /** The key the request was made with. Only ever used to take it out of a message a server sent back. */
  secret?: string;
  /** For servers whose address the person types: what a right one looks like, e.g. "It usually ends in /v1.". */
  addressHint?: string;
}

function chain(e: unknown): unknown[] {
  const out: unknown[] = [];
  let cur = e;
  for (let i = 0; i < 8 && cur && typeof cur === 'object' && !out.includes(cur); i++) {
    out.push(cur);
    cur = (cur as { cause?: unknown }).cause;
  }
  return out;
}

function codeOf(e: unknown): string | undefined {
  return e && typeof e === 'object' ? ((e as { code?: unknown }).code as string | undefined) : undefined;
}

function statusOf(e: unknown): number | null {
  if (!e || typeof e !== 'object') return null;
  const o = e as { status?: unknown; status_code?: unknown };
  const s = typeof o.status === 'number' ? o.status : typeof o.status_code === 'number' ? o.status_code : null;
  return s !== null && s >= 400 && s < 600 ? s : null;
}

function headerOf(e: unknown, name: string): string | null {
  const h = e && typeof e === 'object' ? (e as { headers?: unknown }).headers : undefined;
  if (!h) return null;
  if (typeof (h as Headers).get === 'function') return (h as Headers).get(name);
  const rec = h as Record<string, unknown>;
  const key = Object.keys(rec).find((k) => k.toLowerCase() === name);
  return key && typeof rec[key] === 'string' ? (rec[key] as string) : null;
}

/** Milliseconds the server asked Bungee to wait, from retry-after-ms or Retry-After (seconds or a date). */
export function retryAfterMs(e: unknown, nowMs = Date.now()): number | null {
  const ms = headerOf(e, 'retry-after-ms');
  if (ms && Number.isFinite(Number(ms))) return Math.max(0, Number(ms));
  const ra = headerOf(e, 'retry-after');
  if (!ra) return null;
  if (/^\s*\d+(\.\d+)?\s*$/.test(ra)) return Math.max(0, Number(ra) * 1000);
  const at = Date.parse(ra);
  return Number.isFinite(at) ? Math.max(0, at - nowMs) : null;
}

const NO_CREDIT = /quota|billing|credit|insufficient|exceeded your current/i;

/** The wait in Google's own error details: {"@type": "…RetryInfo", "retryDelay": "39s"}, somewhere in the body the SDK passes on. */
function retryDelayMs(e: unknown): number | null {
  const o = e as { message?: unknown; error?: unknown } | null;
  const body = `${typeof o?.message === 'string' ? o.message : ''} ${o?.error && typeof o.error === 'object' ? JSON.stringify(o.error) : ''}`;
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body);
  return m ? Number(m[1]) * 1000 : null;
}

/** "Please retry in 39.5s", "try again in 1m2s", "in 850ms": the wait some vendors put only in the words. */
export function saidRetryMs(msg: string): number | null {
  const m = /(?:retry|try again) (?:in|after) (?:(\d+)m(?!s))?\s*(?:(\d+(?:\.\d+)?)\s*(ms|s\b|sec))?/i.exec(msg);
  if (!m || (!m[1] && !m[2])) return null;
  return Number(m[1] ?? 0) * 60_000 + Number(m[2] ?? 0) * (m[3]?.toLowerCase() === 'ms' ? 1 : 1000);
}

function clip(s: string, n = 200): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
}

/** How much of a refusal's body the wire keeps. */
const REFUSAL_KEPT = 8000;

/** The reason in a refusal's body, whichever of the usual shapes it has. */
function saidIn(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as { error?: unknown; message?: unknown; detail?: unknown };
  if (typeof b.error === 'string') return b.error;
  const inner = saidIn(b.error);
  if (inner) return inner;
  if (typeof b.message === 'string') return b.message;
  if (typeof b.detail === 'string') return b.detail;
  // Some servers list what is wrong with each field: [{ loc: ['body', 'messages'], msg: 'Field required' }].
  if (Array.isArray(b.detail)) {
    const parts = b.detail.flatMap((d: unknown) => {
      const x = d as { msg?: unknown; loc?: unknown } | null;
      if (!x || typeof x.msg !== 'string') return [];
      const where = Array.isArray(x.loc) ? x.loc.filter((l) => l !== 'body').join('.') : '';
      return [where ? `${x.msg} (${where})` : x.msg];
    });
    if (parts.length) return parts.slice(0, 3).join('; ');
  }
  return null;
}

/** Takes out the key the request was made with, when a server quotes it back, and anything else that looks like a key. */
function noKeys(m: string, secret?: string): string {
  // Whatever the key looks like. A stand-in such as "none" is too short to be a key, and is a word that messages use.
  const own = secret && secret.length >= 8 ? m.split(secret).join('[key]') : m;
  // Some servers echo part of a rejected key. Never pass anything key-like on.
  return own.replace(/\b(sk|key|AIza|gsk|xai|pplx|hf|csk|nvapi)[-_A-Za-z0-9]{6,}/g, '[key]');
}

/** JSON found in a text, parsed, or undefined when there is none that parses. `at` is where it starts. */
function jsonIn(m: string): { at: number; value: unknown } | undefined {
  const at = m.search(/[{[]/);
  if (at < 0) return undefined;
  try {
    return { at, value: JSON.parse(m.slice(at)) as unknown };
  } catch {
    return undefined;
  }
}

/**
 * The server's reason for a refusal, as one line for a person. `body` is what the wire kept of the
 * answer: an SDK that does not know a body's shape reports "no body", though the reason is in it.
 */
function serverMessage(e: unknown, most = 200, secret?: string, body?: string | null): string {
  if (!e || typeof e !== 'object') return '';
  const o = e as { error?: unknown; message?: unknown };
  const inner = typeof o.error === 'string' ? o.error : saidIn(o.error);
  const kept = body ? jsonIn(body) : undefined;
  let m = typeof inner === 'string' ? inner : ((kept && saidIn(kept.value)) ?? (typeof o.message === 'string' ? o.message : ''));
  // Some SDKs put the whole JSON body in the message, after the status. In a shape Bungee knows, the
  // reason is taken out of it. In any other, nothing a person could use is in it, and the status says as much.
  const pasted = jsonIn(m);
  if (pasted && m.slice(0, pasted.at).replace(/^\s*\d{3}\b/, '').trim() === '') m = saidIn(pasted.value) ?? '';
  // The same goes for "no body" from an SDK when there was one it did not know.
  if (inner === null && /^\s*\d{3} status code \(no body\)\s*$/.test(m)) m = '';
  // A proxy's or a web server's error page: it starts as one, or has a page's own parts.
  if (/^\s*<|<!doctype\b|<\/?(?:html|head|body|title)\b/i.test(m)) return '';
  return clip(noKeys(m, secret), most);
}

/**
 * The whole of what the server said, for code that decides what to try next: uncut, with any key
 * taken out. Its reason when Bungee could read one. Otherwise the body as it came: a body in a shape
 * Bungee does not know still names the field it refused. (Not both: some servers send the whole
 * request back beside their reason, and every field's name is in that.)
 */
function serverSaid(e: unknown, secret?: string, body?: string | null): string {
  const reason = serverMessage(e, 4000, secret, body);
  if (reason) return reason;
  const o = (e && typeof e === 'object' ? e : {}) as { message?: unknown };
  return noKeys(`${typeof o.message === 'string' ? o.message : ''} ${body ?? ''}`, secret).slice(0, 8000);
}

function err(code: ProviderErrorCode, message: string, retryAfter: number | null = null): ProviderError {
  return new ProviderError(code, message, retryAfter);
}

/** Turns anything a request can throw into an error a person can act on. */
export function classify(e: unknown, wire: Wire | null, c: ErrorContext, signal?: AbortSignal): ProviderError {
  if (e instanceof ProviderError) return e;
  if (signal?.aborted) return err('aborted', 'Stopped.');
  const all = [...chain(wire?.record.failure), ...chain(e)];

  const timeout = all.find((x): x is TimedOut => x instanceof TimedOut);
  if (timeout) {
    const s = Math.round(timeout.ms / 1000);
    if (timeout.phase === 'first-byte')
      return err(
        'timeout',
        c.local ? `${c.vendor} didn't start answering within ${s} s. The model may still be loading; try again.` : `${c.vendor} didn't start answering within ${s} s.`,
      );
    if (timeout.phase === 'idle') return err('timeout', `${c.vendor} stopped answering part-way (nothing for ${s} s).`);
    return err('timeout', `Bungee couldn't connect to ${c.endpoint} within ${s} s.`);
  }
  const refused = all.find((x) => x instanceof Error && x.name === 'NetworkRefused');
  if (refused) return err('network', (refused as Error).message);

  const status = all.map(statusOf).find((s) => s !== null) ?? null;
  if (status !== null) {
    const holder = all.find((x) => statusOf(x) === status);
    const body = wire?.record.refusal ?? null;
    const msg = serverMessage(holder, 200, c.secret, body);
    const after = retryAfterMs(holder) ?? retryAfterMs({ headers: { 'retry-after': wire?.record.retryAfter ?? undefined } });
    if (status === 401 || (status === 400 && /api[_ ]?key[_ ]?(not valid|invalid|expired)|invalid[_ ]api[_ ]?key/i.test(msg)))
      return err('auth', c.local ? `${c.vendor} refused the key.` : `Your ${c.vendor} key was rejected. Paste a new one in Settings.`);
    if (status === 403) return err('auth', `Your ${c.vendor} key isn't allowed to use ${c.model}.${msg ? ` ${c.vendor} said: ${msg}` : ''}`);
    if (status === 404) {
      // A server that has the address right and the model wrong says so: its words name the model. A web
      // page, a bare "Not Found" or nothing at all is the address: there is no such path on that server.
      const said = serverMessage(holder, 4000, c.secret, body);
      if (/\bmodels?\b|model_not_found/i.test(said) || (c.model !== '' && said.toLowerCase().includes(c.model.toLowerCase())))
        return err(
          'model-missing',
          c.local ? `${c.vendor} doesn't have ${c.model}.${c.pullHint ? ` ${c.pullHint}` : ''}` : `${c.vendor} has no model called "${c.model}" for this key.`,
        );
      // Not "network": nothing is wrong with the connection and trying again cannot help. To Bungee the
      // model server is not there, which is what this code means; the words say where to look.
      return err('not-running', `${c.endpoint} answered, but there is no model server at the address Bungee was given (error 404). Check the address in Settings › Model.${c.addressHint ? ` ${c.addressHint}` : ''}`);
    }
    if (status === 429 || status === 402) {
      // A limit that lifts within the minute is a matter of waiting, whatever else the message talks about:
      // some vendors send the same words about quota and billing for "too many this minute" and for "no credit".
      const soon = status === 429 ? (after ?? saidRetryMs(serverMessage(holder, 4000)) ?? retryDelayMs(holder)) : null;
      const lifts = soon !== null && soon <= 65_000 && !/per ?day|daily|insufficient_quota|credit balance/i.test(serverMessage(holder, 4000));
      if (status === 402 || (!lifts && NO_CREDIT.test(msg))) return err('quota', `Your ${c.vendor} account is out of credit or has reached its limit.`);
      return err('rate-limit', `${c.vendor} is limiting requests right now.`, soon);
    }
    // Some vendors answer 400 for an account with no money on it.
    if (status === 400 && /credit balance|insufficient (?:credit|funds|balance)|billing (?:hard )?limit/i.test(msg)) return err('quota', `Your ${c.vendor} account is out of credit or has reached its limit.`);
    // A server's own trouble first: a model that would not load also talks of a "context", and that is not the request's length.
    if (status >= 500) return err('server', `${c.vendor} had a problem on its side (error ${status}). Try again in a moment.`, after);
    if (status === 413 || /context|too long|too many tokens|maximum.*tokens|token limit/i.test(msg)) return err('context-too-long', `The request was too long for ${c.model}.`);
    if (status === 408) return err('timeout', `${c.vendor} took too long to answer.`);
    const refused = err('bad-request', `${c.vendor} refused the request${msg ? `: ${msg.replace(/[.\s]+$/, '')}` : ` (error ${status})`}.`);
    // What was refused is often an optional field, and the adapter may ask again without it: it reads the server's own words for that.
    refused.serverSaid = serverSaid(holder, c.secret, body);
    return refused;
  }

  // A stream can open with "200 OK" and then carry the refusal as an event of its own. There is no
  // status then, only the vendor's own words for what is wrong. Closing that stream leaves an
  // "aborted" behind, which must not be taken for a stop by the person.
  const refusal = inStream(all, wire?.record.failure, c);
  if (refusal) return refusal;

  const codes = all.map(codeOf).filter(Boolean) as string[];
  if (codes.includes('ECONNREFUSED'))
    return c.local ? err('not-running', `${c.vendor} isn't running. Start it and try again.`) : err('network', `Bungee couldn't reach ${c.endpoint}.`);
  if (codes.includes('UND_ERR_CONNECT_TIMEOUT')) return err('timeout', `Bungee couldn't connect to ${c.endpoint} in time.`);
  if (codes.some((x) => x === 'ENOTFOUND' || x === 'EAI_AGAIN')) return err('network', `Bungee couldn't find ${c.endpoint}. Check your internet connection.`);
  if (codes.some((x) => ['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED', 'ETIMEDOUT'].includes(x)))
    return err('network', `The connection to ${c.endpoint} was cut off.`);
  // A reply that could not be read: a chunk that is not what it should be. Closing that stream leaves
  // an "aborted" behind as well, and nobody stopped anything: the caller's own signal says so.
  const unreadable = all.some((x) => x instanceof SyntaxError || (x instanceof Error && /Unexpected (?:token|end of)|in JSON at position|is not valid JSON/.test(x.message)));
  const aborted = all.some((x) => x instanceof Error && /abort/i.test(x.name));
  if (unreadable || (aborted && signal && !signal.aborted)) return err('server', `${c.vendor} sent a reply Bungee could not read. Try again in a moment.`);
  if (aborted) return err('aborted', 'Stopped.');
  const m = e instanceof Error ? serverMessage({ message: e.message }, 200, c.secret) : '';
  return err('network', `Something went wrong talking to ${c.vendor}${m ? `: ${m.replace(/[.\s]+$/, '')}.` : '.'}`);
}

/** A refusal that arrived inside an open stream: an error from the vendor with its own type or code, and no status. */
function inStream(all: unknown[], wireFailure: unknown, c: ErrorContext): ProviderError | null {
  const said = all.find((x): x is Error => {
    if (!(x instanceof Error) || x === wireFailure || statusOf(x) !== null || /abort/i.test(x.name)) return false;
    const o = x as { type?: unknown; code?: unknown; error?: unknown };
    // A vendor's code is a word of its own; a system's code is all capitals (ECONNRESET, UND_ERR_SOCKET).
    const code = typeof o.code === 'string' && !/^[A-Z0-9_]+$/.test(o.code);
    return typeof o.type === 'string' || code || (!!o.error && typeof o.error === 'object');
  });
  if (!said) return null;
  const o = said as { type?: unknown; code?: unknown };
  const kind = `${typeof o.type === 'string' ? o.type : ''} ${typeof o.code === 'string' ? o.code : ''}`;
  const msg = serverMessage(said, 200, c.secret);
  const both = `${kind} ${msg}`;
  if (/quota|billing|credit|insufficient|exceeded your current/i.test(both)) return err('quota', `Your ${c.vendor} account is out of credit or has reached its limit.`);
  if (/rate.?limit|too many requests/i.test(both)) return err('rate-limit', `${c.vendor} is limiting requests right now.`);
  if (/invalid.?api.?key|authentication|unauthori[sz]ed|permission/i.test(both)) return err('auth', c.local ? `${c.vendor} refused the key.` : `Your ${c.vendor} key was rejected. Paste a new one in Settings.`);
  if (/context|too long|too many tokens|maximum.*tokens|token limit/i.test(both)) return err('context-too-long', `The request was too long for ${c.model}.`);
  if (/overloaded|server.?error|internal|unavailable/i.test(both)) return err('server', `${c.vendor} had a problem on its side. Try again in a moment.`);
  const refused = err('bad-request', `${c.vendor} refused the request${msg ? `: ${msg.replace(/[.\s]+$/, '')}.` : '.'}`);
  refused.serverSaid = serverSaid(said, c.secret);
  return refused;
}

export interface RetryPolicy {
  /** Retries after the first try. */
  retries: number;
  baseMs: number;
  /** Longest single wait. A server that asks for longer is reported, not waited for. */
  maxWaitMs: number;
  random?: () => number;
}

export const DEFAULT_RETRY: RetryPolicy = {
  retries: 2,
  baseMs: 600,
  maxWaitMs: 20_000,
};

function retryable(e: ProviderError): boolean {
  if (e.code === 'rate-limit' || e.code === 'server') return true;
  // A cut connection is worth one more go; a refused destination or a missing server is not.
  return e.code === 'network' && /cut off/.test(e.message);
}

/**
 * Runs `attempt` until it succeeds, retrying rate limits and server errors with
 * jittered backoff and honouring Retry-After. Only use it for the part of a
 * request before any reply has been handed on, so nothing is ever done twice.
 */
export async function withRetries<T>(attempt: (n: number) => Promise<T>, toError: (e: unknown) => ProviderError, signal: AbortSignal, p: RetryPolicy = DEFAULT_RETRY): Promise<T> {
  const random = p.random ?? Math.random;
  for (let n = 1; ; n++) {
    let pe: ProviderError;
    try {
      return await attempt(n);
    } catch (e) {
      pe = toError(e);
    }
    if (signal.aborted || pe.code === 'aborted') throw new ProviderError('aborted', 'Stopped.', null, n);
    const asked = pe.retryAfterMs;
    if (!retryable(pe) || n > p.retries || (asked !== null && asked > p.maxWaitMs)) {
      const last = new ProviderError(pe.code, pe.message, pe.retryAfterMs, n);
      if (pe.serverSaid !== undefined) last.serverSaid = pe.serverSaid;
      throw last;
    }
    const backoff = Math.min(p.maxWaitMs, p.baseMs * 2 ** (n - 1));
    const wait = asked !== null ? asked + random() * 250 : backoff / 2 + (random() * backoff) / 2;
    try {
      await sleep(wait, signal);
    } catch {
      throw new ProviderError('aborted', 'Stopped.', null, n);
    }
  }
}
