import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APPROVAL_LIKE, appDataDir, ControlClient, controlEndpoint, ControlServer, ensurePrivateDir, readToken, tokenPath, writeToken, type ControlHandler } from '../src';

const dirs: string[] = [];
const servers: ControlServer[] = [];
const clients: ControlClient[] = [];

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'bgc-'));
  dirs.push(d);
  return d;
}

async function serve(handlers: Record<string, ControlHandler> = {}): Promise<{ server: ControlServer; endpoint: string; token: string; dir: string }> {
  const dir = join(tempDir(), 'home');
  const endpoint = controlEndpoint(dir);
  const token = writeToken(tokenPath(dir));
  const server = new ControlServer({ endpoint, token, handlers });
  await server.listen();
  servers.push(server);
  return { server, endpoint, token, dir };
}

async function client(endpoint: string, token: string): Promise<ControlClient> {
  const c = await ControlClient.connect({ endpoint, token, client: 'test', timeoutMs: 2000 });
  clients.push(c);
  return c;
}

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('control channel', () => {
  it('makes its data folder private, and tightens one that something else made open', () => {
    const parent = mkdtempSync(join(tmpdir(), 'bungee-dir-'));
    try {
      const fresh = ensurePrivateDir(join(parent, 'new', 'Bungee'));
      if (process.platform !== 'win32') expect(statSync(fresh).mode & 0o777).toBe(0o700);
      // A folder left 0755 by an earlier run, for example one made by hand or by another tool, must not stop the app.
      const open = join(parent, 'open');
      mkdirSync(open, { mode: 0o755 });
      chmodSync(open, 0o755);
      ensurePrivateDir(open);
      if (process.platform !== 'win32') expect(statSync(open).mode & 0o777).toBe(0o700);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('lives in a folder and socket only this user can open, with a 0600 token', async () => {
    const { endpoint, dir } = await serve();
    if (process.platform !== 'win32') expect(statSync(dir).mode & 0o777).toBe(0o700);
    if (process.platform !== 'win32') expect(statSync(endpoint).mode & 0o777).toBe(0o600);
    if (process.platform !== 'win32') expect(statSync(tokenPath(dir)).mode & 0o777).toBe(0o600);
    expect(readToken(tokenPath(dir))).toMatch(/^[0-9a-f]{64}$/);
  });

  it('answers calls after the right token and passes errors back', async () => {
    const { endpoint, token } = await serve({
      status: () => ({ busy: false }),
      boom: () => {
        throw new Error('It broke.');
      },
    });
    const c = await client(endpoint, token);
    await expect(c.call('status')).resolves.toEqual({ busy: false });
    await expect(c.call('boom')).rejects.toMatchObject({ code: 'failed', message: 'It broke.' });
    await expect(c.call('nope')).rejects.toMatchObject({ code: 'unknown-method' });
    await expect(c.call('toString')).rejects.toMatchObject({ code: 'unknown-method' });
  });

  it('refuses a wrong token and closes the connection', async () => {
    const { endpoint } = await serve({ status: () => 1 });
    await expect(ControlClient.connect({ endpoint, token: 'f'.repeat(64) })).rejects.toMatchObject({ code: 'auth' });
  });

  it('refuses any call before the token', async () => {
    const { endpoint } = await serve({ status: () => 1 });
    const got = await new Promise<string>((resolve) => {
      const s = connect(endpoint);
      let buf = '';
      s.on('data', (d) => (buf += d.toString()));
      s.on('close', () => resolve(buf));
      s.write(`${JSON.stringify({ id: 1, m: 'status', p: {} })}\n`);
    });
    expect(JSON.parse(got)).toMatchObject({ id: 1, ok: false, e: { code: 'auth' } });
  });

  it('can never approve, even if a handler with such a name exists', async () => {
    let called = 0;
    const h = () => {
      called += 1;
      return 'yes';
    };
    const { endpoint, token } = await serve({ approve: h, answerApproval: h, confirm: h, grantAccess: h, acceptTerms: h });
    const c = await client(endpoint, token);
    for (const m of ['approve', 'answerApproval', 'confirm', 'grantAccess', 'acceptTerms', 'APPROVE']) {
      await expect(c.call(m, { id: 'x', answer: 'yes' })).rejects.toMatchObject({ code: 'not-allowed' });
    }
    expect(called).toBe(0);
    expect(APPROVAL_LIKE.test('run')).toBe(false);
    expect(APPROVAL_LIKE.test('stop')).toBe(false);
    expect(APPROVAL_LIKE.test('status')).toBe(false);
  });

  it('sends broadcast events only to subscribers', async () => {
    const { server, endpoint, token } = await serve({ subscribe: (_p, ctx) => ctx.subscribe() });
    const a = await client(endpoint, token);
    const b = await client(endpoint, token);
    const seenA: unknown[] = [];
    const seenB: unknown[] = [];
    a.onEvent((e) => seenA.push(e));
    b.onEvent((e) => seenB.push(e));
    await a.call('subscribe');
    server.broadcast({ ev: 'engine', n: 1 });
    await a.call('subscribe'); // a round trip, so the event has arrived
    await b.call('subscribe');
    expect(seenA).toEqual([{ ev: 'engine', n: 1 }]);
    expect(seenB).toEqual([]);
  });

  it('replaces a stale socket file but refuses to start beside a running server', async () => {
    const dir = join(tempDir(), 'home');
    const endpoint = controlEndpoint(dir);
    const first = new ControlServer({ endpoint, token: 't', handlers: {} });
    await first.listen();
    servers.push(first);
    await expect(new ControlServer({ endpoint, token: 't', handlers: {} }).listen()).rejects.toMatchObject({ code: 'busy' });
    await first.close();
    writeFileSync(endpoint, ''); // a leftover file from a crash
    const second = new ControlServer({ endpoint, token: 't', handlers: {} });
    await second.listen();
    servers.push(second);
  });

  it('reports "not running" when nothing listens', async () => {
    const endpoint = controlEndpoint(join(tempDir(), 'none'));
    await expect(ControlClient.connect({ endpoint, token: 'x' })).rejects.toMatchObject({ code: 'closed', message: 'Bungee is not running.' });
  });

  it('keeps socket paths short enough and uses a pipe on Windows', () => {
    const long = join('/Users', 'x'.repeat(120), 'Bungee');
    expect(Buffer.byteLength(controlEndpoint(long, 'darwin'))).toBeLessThanOrEqual(104);
    expect(controlEndpoint('C:\\Users\\a\\Bungee', 'win32')).toMatch(/^\\\\\.\\pipe\\bungee-[0-9a-f]{12}$/);
    expect(appDataDir('Bungee Dev', {}, 'darwin')).toMatch(/Library\/Application Support\/Bungee Dev$/);
    expect(appDataDir('Bungee', { BUNGEE_HOME: '/x/y' }, 'linux')).toBe('/x/y');
    expect(appDataDir('Bungee', { XDG_CONFIG_HOME: '/c' }, 'linux')).toBe('/c/Bungee');
  });
});
