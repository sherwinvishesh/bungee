// A stand-in for a model server, on loopback, for the contract tests.
// Each request takes the next scripted reply; every connection and request is
// recorded so tests can assert what an adapter did on the wire.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

export interface Reply {
  status?: number;
  headers?: Record<string, string>;
  /** Raw body, written in pieces of `chunkBytes`. */
  body?: string;
  chunkBytes?: number;
  /** Pause between pieces. */
  gapMs?: number;
  /** Never send the status line: the first byte never comes. */
  noHeaders?: boolean;
  /** Send this many bytes of the body, then go quiet without closing. */
  stallAfterBytes?: number;
  /** Send this many bytes of the body, then drop the connection. */
  cutAfterBytes?: number;
}

export interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
  /** When the client hung up, if it did before the reply ended. */
  closedAt: number | null;
}

export class FakeServer {
  private server: Server;
  private sockets = new Set<Socket>();
  readonly requests: Seen[] = [];
  private queue: Reply[] = [];
  port = 0;

  constructor() {
    this.server = createServer((req, res) => void this.handle(req, res));
    this.server.on('connection', (s) => {
      this.sockets.add(s);
      s.on('close', () => this.sockets.delete(s));
    });
  }

  async start(): Promise<this> {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.port = (this.server.address() as AddressInfo).port;
    return this;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  /** Queues replies for the next requests, in order. The last one repeats. */
  reply(...r: Reply[]): this {
    this.queue.push(...r);
    return this;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const seen: Seen = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8'), closedAt: null };
    this.requests.push(seen);
    let ended = false;
    res.on('close', () => {
      if (!ended) seen.closedAt = performance.now();
    });
    const r = (this.queue.length > 1 ? this.queue.shift() : this.queue[0]) ?? { status: 500, body: '{"error":"no reply queued"}' };
    if (r.noHeaders) return;
    res.writeHead(r.status ?? 200, r.headers ?? {});
    res.flushHeaders();
    const body = Buffer.from(r.body ?? '', 'utf8');
    const step = r.chunkBytes ?? body.length;
    const limit = r.stallAfterBytes ?? r.cutAfterBytes ?? body.length;
    for (let i = 0; i < limit && !res.destroyed; i += step) {
      res.write(body.subarray(i, Math.min(i + step, limit)));
      if (r.gapMs) await new Promise((t) => setTimeout(t, r.gapMs));
    }
    if (r.stallAfterBytes !== undefined) return;
    if (r.cutAfterBytes !== undefined) {
      res.socket?.destroy();
      return;
    }
    ended = true;
    res.end();
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((r) => this.server.close(() => r()));
  }
}

/** Frames objects as server-sent events, the way each vendor does. */
export function sse(events: { event?: string; data: unknown }[], done = false): string {
  const out = events.map((e) => `${e.event ? `event: ${e.event}\n` : ''}data: ${typeof e.data === 'string' ? e.data : JSON.stringify(e.data)}\n\n`);
  if (done) out.push('data: [DONE]\n\n');
  return out.join('');
}

export function ndjson(lines: unknown[]): string {
  return lines.map((l) => `${JSON.stringify(l)}\n`).join('');
}
