// Serves Zoo scenes on this computer only and keeps each one's state log.

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SceneInstance, ZooEvent } from '../types';

export interface Live {
  url: string;
  state: Record<string, unknown>;
  events: ZooEvent[];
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
      const [, key = '', rest = ''] = (req.url ?? '').split('/');
      const s = zoo?.scenes.get(key);
      if (!s) return void res.writeHead(404).end();
      if (req.method === 'POST' && rest === 'log') {
        let body = '';
        req.setEncoding('utf8');
        req.on('data', (c: string) => (body += c));
        req.on('end', () => {
          const m = JSON.parse(body) as { event: string; detail: object; state: Record<string, unknown> };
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
