// Development builds only, and only when started with BUNGEE_GAUNTLET=1: lets the test
// runner use this app's desktop driver, so that test runs act with Bungee Dev's own
// permissions. The caller needs the control channel's token. engine-main leaves this
// file out of release builds; scripts/check-release.mjs looks for its marker.

import { timingSafeEqual } from 'node:crypto';
import { chmodSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import type { DesktopDriver } from '@bungee/driver';

export const DOOR_MARKER = 'bungee-gauntlet-door';

const METHODS = ['capabilities', 'permissions', 'apps', 'installedApps', 'browsers', 'windows', 'snapshot', 'screenshot', 'act', 'readState', 'setState', 'readClipboard', 'waitForQuiet', 'releaseAll', 'pointer'] as const;
type Method = (typeof METHODS)[number];

export function openDoor(path: string, token: string, driver: DesktopDriver): Server {
  rmSync(path, { force: true });
  const good = Buffer.from(token);
  const server = createServer((socket) => {
    let buf = '';
    let authed = false;
    let off: (() => void) | null = null;
    const send = (v: unknown): void => {
      if (!socket.destroyed) socket.write(`${JSON.stringify(v)}\n`);
    };
    const line = async (text: string): Promise<void> => {
      let m: { id?: number; m?: string; p?: unknown[]; token?: string };
      try {
        m = JSON.parse(text) as typeof m;
      } catch {
        socket.destroy();
        return;
      }
      if (!authed) {
        const given = Buffer.from(typeof m.token === 'string' ? m.token : '');
        if (given.length !== good.length || !timingSafeEqual(given, good)) {
          socket.destroy();
          return;
        }
        authed = true;
        off = driver.onUserInput((e) => send({ input: { kind: e.kind, at: e.at, ...(e.key === 'escape' ? { key: e.key } : {}) } }));
        send({ hello: DOOR_MARKER });
        return;
      }
      if (!METHODS.includes(m.m as Method)) return send({ id: m.id, error: `Unknown method ${String(m.m)}.` });
      try {
        const fn = driver[m.m as Method] as ((...a: unknown[]) => Promise<unknown>) | undefined;
        if (!fn) return send({ id: m.id, missing: true });
        const r = await fn.apply(driver, m.p ?? []);
        send({ id: m.id, r: m.m === 'screenshot' ? { ...(r as object), png: Buffer.from((r as { png: Uint8Array }).png).toString('base64') } : (r ?? null) });
      } catch (e) {
        send({ id: m.id, error: e instanceof Error ? e.message : String(e), code: (e as { code?: string }).code });
      }
    };
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buf += chunk;
      if (buf.length > 8 << 20) return void socket.destroy();
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const one = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        void line(one);
      }
    });
    socket.on('close', () => {
      off?.();
      // A runner that died mid-press must not leave a key held.
      if (authed) void driver.releaseAll().catch(() => undefined);
    });
    socket.on('error', () => socket.destroy());
  });
  const mask = process.umask(0o077);
  server.listen(path, () => chmodSync(path, 0o600));
  process.umask(mask);
  return server;
}
