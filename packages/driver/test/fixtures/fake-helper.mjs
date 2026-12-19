// A stand-in for the native helper, speaking the same JSON-lines protocol.
// Used only by tests: it touches nothing on the desktop.
import { createInterface } from 'node:readline';

const mode = process.argv[2] ?? 'normal';
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
if (mode === 'never-ready') setInterval(() => {}, 1000);
else if (mode === 'die-at-start') process.exit(7);
else out({ ev: 'ready', version: 1, pid: process.pid });

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return out({ id: null, ok: false, e: { code: 'protocol', msg: 'bad' } });
  }
  const { id, m, p } = msg;
  const ok = (r) => out({ id, ok: true, r });
  switch (m) {
    case 'hello':
      return ok({ version: 1, pid: process.pid, os: 'fake', permissions: { accessibility: 'granted', screenRecording: 'denied', inputMonitoring: 'denied', microphone: 'not-determined' }, listening: false });
    case 'capabilities':
      return ok({ displays: [{ id: '1', bounds: { x: 0, y: 0, width: 800, height: 600 }, scale: 2, primary: true }], listening: false, accessibility: true, screenRecording: false });
    case 'snapshot':
      return ok({ id: 'm1', takenAt: 1, app: null, window: null, truncated: false, secureFocus: false, elapsedMs: 1, elements: [
        { ref: 'e1', role: 'securefield', name: 'Password', enabled: true, focused: false, secure: true, actions: [], depth: 1, bounds: { x: 10, y: 20, width: 100, height: 20 } },
        { ref: 'e2', role: 'textfield', name: 'Name', enabled: true, focused: false, secure: false, actions: [], depth: 1, bounds: { x: 10, y: 50, width: 100, height: 20 } },
      ] });
    case 'screenshot':
      return ok({ png: Buffer.from(JSON.stringify(p.masks)).toString('base64'), width: 1, height: 1, region: { x: 0, y: 0, width: 1, height: 1 }, pixelsPerPoint: 1, masked: p.masks });
    case 'act':
      if (p.action.kind === 'key' && p.action.combo === 'slow') return setTimeout(() => ok({ ok: true, delivered: 'event-to-app', elapsedMs: 1 }), 2000);
      return ok({ ok: true, delivered: 'accessibility', elapsedMs: 1, detail: JSON.stringify(p) });
    case 'quiet':
      return ok(p.on ? { device: 7, mute: true } : { restored: p.was ?? null });
    case 'listen':
      if (p.on) setTimeout(() => out({ ev: 'input', kind: 'key', key: 'escape', at: 123 }), 10);
      return ok(Boolean(p.on));
    case 'talk':
      // "no-talk" stands for a helper that is not allowed to watch keys yet.
      if (mode === 'no-talk') return ok(false);
      if (p.on) {
        // A real hold, a chord, then lines a newer or broken helper might send.
        const evs = [
          { ev: 'talk', state: 'down', at: 1 },
          { ev: 'talk', state: 'up', at: 2 },
          { ev: 'talk', state: 'down', at: 3 },
          { ev: 'talk', state: 'cancel', at: 4 },
          { ev: 'talk', state: 'sideways', at: 5 },
          { ev: 'talk', state: 'down', at: 'soon' },
          { ev: 'talk', state: 'up' },
        ];
        setTimeout(() => evs.forEach(out), 10);
      }
      return ok(Boolean(p.on));
    case 'fail':
      return out({ id, ok: false, e: { code: 'permission', msg: 'Accessibility permission is not granted.' } });
    case 'hang':
      return;
    case 'crash':
      return process.exit(3);
    default:
      return out({ id, ok: false, e: { code: 'unsupported', msg: `Unknown method ${m}.` } });
  }
});
rl.on('close', () => process.exit(0));
