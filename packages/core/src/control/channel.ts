// The local control channel: JSON lines over a Unix socket or named pipe that
// only this user can open, with a random token as the first message. The CLI,
// the MCP server and the tests use it to start, steer and stop tasks.
//
// It can never approve anything. There is no approval method, and any method
// that looks like one is refused before it reaches a handler (section 13.3).

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { dirname } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { ensurePrivateDir } from './paths';

export const CONTROL_VERSION = 1;
const MAX_LINE = 1 << 20;
/** What Bungee itself sends may hold a picture of a window. */
const MAX_ANSWER = 64 << 20;
const HELLO_TIMEOUT_MS = 3000;

/** Methods that would let a caller say yes on the person's behalf. Refused whatever the handler table says. */
export const APPROVAL_LIKE = /approv|consent|confirm|answer|allow|grant|accept|authori[sz]e/i;

export type ControlErrorCode = 'auth' | 'protocol' | 'not-allowed' | 'unknown-method' | 'busy' | 'failed' | 'timeout' | 'closed';

export class ControlError extends Error {
  constructor(
    readonly code: ControlErrorCode,
    message: string,
    /** The request never left this process, so nothing can have come of it. */
    readonly unsent = false,
  ) {
    super(message);
    this.name = 'ControlError';
  }
}

export type ClientKind = 'cli' | 'mcp' | 'test';

export interface ControlContext {
  client: ClientKind;
  /** Sends an event to this connection only. */
  send(ev: Record<string, unknown>): void;
  /** Starts sending broadcast events to this connection. */
  subscribe(): void;
  /** Runs `cb` when the caller has gone. */
  onClose(cb: () => void): void;
}

export type ControlHandler = (p: Record<string, unknown>, ctx: ControlContext) => unknown;

export interface ControlServerOptions {
  endpoint: string;
  token: string;
  handlers: Record<string, ControlHandler>;
}

/** A new random token, written where only this user can read it. */
export function writeToken(path: string): string {
  const token = randomBytes(32).toString('hex');
  ensurePrivateDir(dirname(path));
  writeFileSync(path, `${token}\n`, { mode: 0o600 });
  if (process.platform !== 'win32') chmodSync(path, 0o600);
  return token;
}

export function readToken(path: string): string {
  return readFileSync(path, 'utf8').trim();
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Splits a byte stream into lines, refusing absurdly long ones. */
function lineReader(onLine: (line: string) => void, onTooLong: () => void, most = MAX_LINE): (chunk: Buffer) => void {
  let buf = '';
  // A letter of several bytes can be split between two chunks.
  const text = new StringDecoder('utf8');
  return (chunk) => {
    buf += text.write(chunk);
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.trim()) onLine(line);
    }
    if (buf.length > most) {
      buf = '';
      onTooLong();
    }
  };
}

interface Conn {
  socket: Socket;
  authed: boolean;
  client: ClientKind;
  subscribed: boolean;
}

export class ControlServer {
  private server: Server | null = null;
  private readonly conns = new Set<Conn>();

  constructor(private readonly o: ControlServerOptions) {}

  async listen(): Promise<void> {
    const ep = this.o.endpoint;
    const isPipe = ep.startsWith('\\\\.\\pipe\\');
    if (!isPipe) {
      ensurePrivateDir(dirname(ep));
      if (existsSync(ep)) {
        if (await answers(ep)) throw new ControlError('busy', 'Another Bungee is already running.');
        unlinkSync(ep);
      }
    }
    const server = createServer((s) => this.accept(s));
    this.server = server;
    const oldMask = isPipe ? null : process.umask(0o077);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(ep, () => {
          server.off('error', reject);
          resolve();
        });
      });
    } finally {
      if (oldMask !== null) process.umask(oldMask);
    }
    if (!isPipe) chmodSync(ep, 0o600);
  }

  /** Sends an event to every connection that subscribed. */
  broadcast(ev: Record<string, unknown>): void {
    const line = `${JSON.stringify(ev)}\n`;
    for (const c of this.conns) if (c.authed && c.subscribed && !c.socket.destroyed) c.socket.write(line);
  }

  get connections(): number {
    return this.conns.size;
  }

  async close(): Promise<void> {
    for (const c of this.conns) c.socket.destroy();
    this.conns.clear();
    const s = this.server;
    this.server = null;
    if (s) await new Promise<void>((r) => s.close(() => r()));
    const ep = this.o.endpoint;
    if (!ep.startsWith('\\\\.\\pipe\\') && existsSync(ep)) {
      try {
        unlinkSync(ep);
      } catch {
        /* already gone */
      }
    }
  }

  private accept(socket: Socket): void {
    const c: Conn = { socket, authed: false, client: 'cli', subscribed: false };
    this.conns.add(c);
    const helloTimer = setTimeout(() => {
      if (!c.authed) socket.destroy();
    }, HELLO_TIMEOUT_MS);
    const reply = (id: unknown, body: Record<string, unknown>) => {
      if (!socket.destroyed) socket.write(`${JSON.stringify({ id, ...body })}\n`);
    };
    const fail = (id: unknown, code: ControlErrorCode, msg: string) => reply(id, { ok: false, e: { code, msg } });
    socket.on(
      'data',
      lineReader(
        (line) => void this.onLine(c, line, reply, fail),
        () => {
          fail(null, 'protocol', 'Message too long.');
          socket.destroy();
        },
      ),
    );
    socket.on('close', () => {
      clearTimeout(helloTimer);
      this.conns.delete(c);
    });
    socket.on('error', () => socket.destroy());
  }

  private async onLine(c: Conn, line: string, reply: (id: unknown, b: Record<string, unknown>) => void, fail: (id: unknown, code: ControlErrorCode, msg: string) => void): Promise<void> {
    let msg: { id?: unknown; m?: unknown; p?: unknown };
    try {
      msg = JSON.parse(line) as typeof msg;
    } catch {
      return fail(null, 'protocol', 'Not JSON.');
    }
    const id = typeof msg.id === 'number' || typeof msg.id === 'string' ? msg.id : null;
    const m = typeof msg.m === 'string' ? msg.m : '';
    const p = msg.p && typeof msg.p === 'object' && !Array.isArray(msg.p) ? (msg.p as Record<string, unknown>) : {};
    if (!c.authed) {
      if (m !== 'hello' || typeof p.token !== 'string' || !sameToken(p.token, this.o.token)) {
        fail(id, 'auth', 'Wrong or missing token.');
        c.socket.destroy();
        return;
      }
      c.authed = true;
      c.client = p.client === 'mcp' || p.client === 'test' ? p.client : 'cli';
      return reply(id, { ok: true, r: { version: CONTROL_VERSION, pid: process.pid } });
    }
    if (APPROVAL_LIKE.test(m)) return fail(id, 'not-allowed', 'Only the person can approve, in Bungee’s own window. The control channel cannot.');
    const h = Object.hasOwn(this.o.handlers, m) ? this.o.handlers[m] : undefined;
    if (!h) return fail(id, 'unknown-method', `Unknown method ${m || '(none)'}.`);
    const ctx: ControlContext = {
      client: c.client,
      send: (ev) => {
        if (!c.socket.destroyed) c.socket.write(`${JSON.stringify(ev)}\n`);
      },
      subscribe: () => {
        c.subscribed = true;
      },
      onClose: (cb) => {
        if (c.socket.destroyed) cb();
        else c.socket.once('close', cb);
      },
    };
    try {
      const r = await h(p, ctx);
      reply(id, { ok: true, r: r ?? null });
    } catch (e) {
      const code = e instanceof ControlError ? e.code : 'failed';
      fail(id, code, (e as Error).message);
    }
  }
}

/** True if something is listening at `endpoint`. */
function answers(endpoint: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect(endpoint);
    const done = (v: boolean) => {
      s.destroy();
      resolve(v);
    };
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
    setTimeout(() => done(false), 500).unref();
  });
}

export interface ControlClientOptions {
  endpoint: string;
  token: string;
  client?: ClientKind;
  timeoutMs?: number;
}

export class ControlClient {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private readonly listeners = new Set<(ev: Record<string, unknown>) => void>();
  private closed = false;

  private constructor(
    private readonly socket: Socket,
    private readonly timeoutMs: number,
  ) {
    socket.on(
      'data',
      lineReader(
        (line) => this.onLine(line),
        () => socket.destroy(),
        MAX_ANSWER,
      ),
    );
    socket.on('close', () => {
      this.closed = true;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new ControlError('closed', 'Bungee closed the connection.'));
      }
      this.pending.clear();
    });
    socket.on('error', () => undefined);
  }

  static async connect(o: ControlClientOptions): Promise<ControlClient> {
    const socket = await new Promise<Socket>((resolve, reject) => {
      const s = connect(o.endpoint);
      s.once('connect', () => resolve(s));
      s.once('error', (e: NodeJS.ErrnoException) =>
        reject(new ControlError('closed', e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? 'Bungee is not running.' : `Could not reach Bungee: ${e.message}`)),
      );
    });
    const c = new ControlClient(socket, o.timeoutMs ?? 10_000);
    await c.call('hello', { token: o.token, client: o.client ?? 'cli', version: CONTROL_VERSION });
    return c;
  }

  call<T = unknown>(m: string, p: Record<string, unknown> = {}, timeoutMs = this.timeoutMs): Promise<T> {
    if (this.closed) return Promise.reject(new ControlError('closed', 'The connection to Bungee is closed.', true));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new ControlError('timeout', `Bungee did not answer ${m} in time.`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.socket.write(`${JSON.stringify({ id, m, p })}\n`);
    });
  }

  onEvent(cb: (ev: Record<string, unknown>) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  close(): void {
    this.socket.end();
    this.socket.destroy();
  }

  private onLine(line: string): void {
    let msg: { id?: unknown; ok?: unknown; r?: unknown; e?: { code?: string; msg?: string } };
    try {
      msg = JSON.parse(line) as typeof msg;
    } catch {
      return;
    }
    if (typeof msg.id !== 'number') {
      if (msg.id === undefined) for (const cb of this.listeners) cb(msg as Record<string, unknown>);
      else if (msg.ok === false) {
        // A reply the server could not tie to a request (bad token, bad JSON): fail everything waiting.
        for (const [, p] of this.pending) p.reject(new ControlError((msg.e?.code as ControlErrorCode) ?? 'failed', msg.e?.msg ?? 'failed'));
      }
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok === true) p.resolve(msg.r);
    else p.reject(new ControlError((msg.e?.code as ControlErrorCode) ?? 'failed', msg.e?.msg ?? 'failed'));
  }
}
