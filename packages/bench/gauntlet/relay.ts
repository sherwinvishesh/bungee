// The runner's end of Bungee Dev's test door (apps/desktop/src/engine/bench-door.ts): a
// DesktopDriver whose every call is made by Bungee Dev, with Bungee Dev's permissions.

import { connect, type Socket } from 'node:net';
import { DriverError, type DesktopDriver, type Frame, type UserInputEvent } from '@bungee/driver';

type Waiting = { ok: (v: unknown) => void; no: (e: Error) => void; timer: NodeJS.Timeout };

const LIMIT_MS = 45_000;

export async function openRelay(path: string, token: string): Promise<DesktopDriver> {
  const socket: Socket = connect(path);
  const waiting = new Map<number, Waiting>();
  const listeners = new Set<(e: UserInputEvent) => void>();
  let next = 1;
  let buf = '';
  let gone = false;
  let greeted: (() => void) | null = null;
  const lost = (): void => {
    gone = true;
    for (const w of waiting.values()) {
      clearTimeout(w.timer);
      w.no(new DriverError('died', 'Bungee Dev closed the test door.'));
    }
    waiting.clear();
  };
  await new Promise<void>((ok, no) => {
    greeted = ok;
    const refused = (): void => no(new DriverError('died', 'Bungee Dev did not open its test door. Start it through the Gauntlet runner.'));
    socket.once('error', refused);
    socket.once('close', refused);
    socket.setEncoding('utf8');
    socket.on('close', lost);
    socket.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const m = JSON.parse(buf.slice(0, nl)) as { hello?: string; input?: UserInputEvent; id?: number; r?: unknown; error?: string; code?: DriverError['code']; missing?: boolean };
        buf = buf.slice(nl + 1);
        if (m.hello) greeted?.();
        else if (m.input) for (const l of listeners) l(m.input);
        else if (m.id !== undefined) {
          const w = waiting.get(m.id);
          if (!w) continue;
          waiting.delete(m.id);
          clearTimeout(w.timer);
          if (m.error !== undefined) w.no(new DriverError(m.code ?? 'internal', m.error));
          else if (m.missing) w.no(new DriverError('unsupported', 'This driver has no such call.'));
          else w.ok(m.r);
        }
      }
    });
    socket.once('connect', () => socket.write(`${JSON.stringify({ token })}\n`));
  });
  const call = <T>(m: string, ...p: unknown[]): Promise<T> =>
    new Promise<T>((ok, no) => {
      if (gone) return no(new DriverError('died', 'Bungee Dev closed the test door.'));
      const id = next++;
      const timer = setTimeout(() => {
        waiting.delete(id);
        no(new DriverError('timeout', `${m} did not answer in time.`));
      }, LIMIT_MS);
      waiting.set(id, { ok: ok as (v: unknown) => void, no, timer });
      socket.write(`${JSON.stringify({ id, m, p })}\n`);
    });
  return {
    capabilities: () => call('capabilities'),
    permissions: () => call('permissions'),
    apps: () => call('apps'),
    installedApps: () => call('installedApps'),
    browsers: () => call('browsers'),
    windows: () => call('windows'),
    snapshot: (o) => call('snapshot', o),
    screenshot: async (o) => {
      const f = await call<Omit<Frame, 'png'> & { png: string }>('screenshot', o);
      return { ...f, png: new Uint8Array(Buffer.from(f.png, 'base64')) };
    },
    act: (a, o) => call('act', a, o),
    readState: (t) => call('readState', t),
    setState: (t, s) => call('setState', t, s),
    readClipboard: () => call('readClipboard'),
    waitForQuiet: (o) => call('waitForQuiet', o),
    onUserInput: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    releaseAll: () => call('releaseAll'),
    pointer: () => call('pointer'),
    close: async () => {
      socket.destroy();
    },
  };
}
