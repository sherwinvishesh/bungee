// Serves Zoo scenes on this computer only and keeps each one's state log.

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SceneInstance, ZooEvent } from '../types';

export interface Live {
  url: string;
  state: Record<string, unknown>;
  events: ZooEvent[];
}

/** A page's report is a few hundred bytes. Anything near this size is not one. */
const MAX_REPORT = 1_000_000;

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** What a page posted, or null when it is not a report. */
function reportIn(body: string): { event: string; detail: Record<string, unknown>; state: Record<string, unknown> } | null {
  try {
    const m: unknown = JSON.parse(body);
    if (!isObject(m) || typeof m.event !== 'string' || !isObject(m.state)) return null;
    return { event: m.event, detail: isObject(m.detail) ? m.detail : {}, state: m.state };
  } catch {
    return null;
  }
}

export class ZooServer {
  private readonly scenes = new Map<string, { html: string; live: Live }>();
  private n = 0;
  private constructor(
    private readonly server: Server,
    readonly host: string,
  ) {}

  static async start(): Promise<ZooServer> {
    let zoo: ZooServer | null = null;
    const server = createServer((req, res) => {
      // A website can point its own name at this computer. Only the address handed out by open() counts.
      if (!zoo || req.headers.host !== zoo.host) return void res.writeHead(403).end();
      const [, key = '', rest = ''] = (req.url ?? '').split('/');
      const s = zoo.scenes.get(key);
      if (!s) return void res.writeHead(404).end();
      if (req.method === 'POST' && rest === 'log') {
        let body = '';
        req.setEncoding('utf8');
        req.on('data', (c: string) => {
          if (body.length <= MAX_REPORT) body += c;
        });
        req.on('end', () => {
          if (body.length > MAX_REPORT) return void res.writeHead(413).end();
          const m = reportIn(body);
          if (!m) return void res.writeHead(400).end();
          s.live.state = m.state;
          s.live.events.push({ ...m.detail, t: Date.now(), event: m.event });
          res.writeHead(204).end();
        });
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(s.html);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    zoo = new ZooServer(server, `127.0.0.1:${(server.address() as AddressInfo).port}`);
    return zoo;
  }

  /** Puts a fresh copy of a scene up. Each has its own address, so nothing leaks between runs. */
  open(i: SceneInstance): Live {
    const key = `p${++this.n}`;
    const live: Live = { url: `http://${this.host}/${key}/`, state: structuredClone(i.initial), events: [] };
    this.scenes.set(key, { html: i.html ?? '', live });
    return live;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((r) => this.server.close(() => r()));
  }
}
