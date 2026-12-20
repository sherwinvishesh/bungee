import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { ZooServer } from '../gauntlet/zoo/server';
import type { SceneInstance } from '../gauntlet/types';

const scene = { title: 'Orders', html: '<p>Orders</p>', initial: { open: 1 }, wordings: ['a', 'b', 'c'], judge: () => ({ ok: true, why: '' }) } as unknown as SceneInstance;

let server: ZooServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

/** One request, sent by hand so the Host header can be a lie. */
function send(url: string, o: { method?: string; body?: string; host?: string } = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const r = request(url, { method: o.method ?? 'GET', headers: { ...(o.host ? { host: o.host } : {}) } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    r.on('error', reject);
    r.end(o.body);
  });
}

describe('the practice-page server', () => {
  it('serves a page and keeps what it reports', async () => {
    server = await ZooServer.start();
    const live = server.open(scene);
    expect(await send(live.url)).toEqual({ status: 200, body: '<p>Orders</p>' });
    expect((await send(`${live.url}log`, { method: 'POST', body: JSON.stringify({ event: 'ready', detail: { n: 2 }, state: { open: 0 } }) })).status).toBe(204);
    expect(live.state).toEqual({ open: 0 });
    expect(live.events).toEqual([{ t: expect.any(Number) as number, event: 'ready', n: 2 }]);
  });

  it('turns away nonsense and stays up', async () => {
    server = await ZooServer.start();
    const live = server.open(scene);
    for (const body of ['', 'not json', 'null', '[]', '{"event":1,"detail":{},"state":{}}', '{"event":"x","detail":{},"state":null}']) {
      expect((await send(`${live.url}log`, { method: 'POST', body })).status, body).toBe(400);
    }
    expect((await send(`${live.url}log`, { method: 'POST', body: `{"event":"${'x'.repeat(2_000_000)}"}` }).catch(() => ({ status: 413 }))).status).toBe(413);
    expect(live.events).toEqual([]);
    expect(live.state).toEqual({ open: 1 });
    expect((await send(live.url)).status).toBe(200);
  });

  it('answers only to its own address, so a website that points its name here gets nothing', async () => {
    server = await ZooServer.start();
    const live = server.open(scene);
    expect((await send(live.url, { host: 'harbour.example:80' })).status).toBe(403);
    expect((await send(live.url.replace('/p1/', '/p9/'))).status).toBe(404);
  });
});
