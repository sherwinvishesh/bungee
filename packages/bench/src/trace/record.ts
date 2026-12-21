// The flight recorder. It sits around the driver and the model, outside the engine,
// so a recorded run takes exactly the path an unrecorded one does. For test runs
// only: it is not part of any packaged build.

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DesktopDriver, Frame, Snapshot, SnapshotElement } from '@bungee/driver';
import type { ApprovalAnswer, ApprovalRequest, EngineEvent, ModelProvider } from '@bungee/core';
import type { LogLine, TraceElement, TraceEnd, TraceRun } from './format';

type NewLine = LogLine extends infer L ? (L extends { t: number } ? Omit<L, 't'> : never) : never;

const SECRET = /\b(?:sk|pk|rk|ghp|gho|xox[abp]|AIza)[-_A-Za-z0-9]{16,}/g;

/** Takes anything that looks like a key out of text on its way to disk, and the keys this process was given. */
export function masker(env: NodeJS.ProcessEnv = process.env): (s: string) => string {
  const mine = Object.entries(env)
    .filter(([k, v]) => /KEY|TOKEN|SECRET/i.test(k) && v && v.length >= 12)
    .map(([, v]) => v!);
  return (s) => mine.reduce((t, v) => t.replaceAll(v, '[key]'), s).replace(SECRET, '[key]');
}

function safeName(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^\.+/, '') || 'x';
}

export function runDir(root: string, sweep: string, task: string, run: number): string {
  return join(root, ...sweep.split('/').map(safeName), safeName(task), String(run));
}

function kept(e: SnapshotElement): TraceElement {
  return {
    ref: e.ref,
    role: e.role,
    name: e.name,
    enabled: e.enabled,
    depth: e.depth,
    ...(e.value !== undefined && !e.secure ? { value: e.value.slice(0, 2000) } : {}),
    ...(e.bounds ? { bounds: e.bounds } : {}),
    ...(e.checked !== undefined ? { checked: e.checked } : {}),
    ...(e.selected ? { selected: true } : {}),
    ...(e.focused ? { focused: true } : {}),
    ...(e.secure ? { secure: true } : {}),
    ...(e.unnamed ? { unnamed: true } : {}),
    ...(e.nativeRole ? { nativeRole: e.nativeRole } : {}),
  };
}

export interface RecorderOptions {
  root: string;
  run: TraceRun;
  /** Also take a picture of the window after each action, to see whether the pixels changed. */
  pictures: boolean;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
}

export class Recorder {
  readonly dir: string;
  private readonly now: () => number;
  private readonly start: number;
  private readonly mask: (s: string) => string;
  private turn = 0;
  private frames = 0;
  private lastElements = '';
  private lastPicture: Buffer | null = null;
  private window: string | undefined;
  private broken = false;

  constructor(private readonly o: RecorderOptions) {
    this.now = o.now ?? (() => performance.now());
    this.start = this.now();
    this.mask = masker(o.env);
    this.dir = runDir(o.root, o.run.sweep, o.run.task, o.run.run);
    mkdirSync(join(this.dir, 'frames'), { recursive: true, mode: 0o700 });
    writeFileSync(join(this.dir, 'log.jsonl'), '', { mode: 0o600 });
    this.writeRun();
  }

  private writeRun(): void {
    writeFileSync(join(this.dir, 'run.json'), this.mask(`${JSON.stringify(this.o.run, null, 2)}\n`), { mode: 0o600 });
  }

  /** A full disk must not fail the run being recorded; it is said once instead. */
  private put(line: NewLine): void {
    if (this.broken) return;
    try {
      appendFileSync(join(this.dir, 'log.jsonl'), `${this.mask(JSON.stringify({ t: Math.round(this.now() - this.start), ...line }))}\n`);
    } catch (e) {
      this.broken = true;
      process.stderr.write(`The recorder stopped: ${(e as Error).message}\n`);
    }
  }

  private frame(f: Frame, why: 'engine' | 'after-act', ms: number): void {
    if (this.broken) return;
    const png = Buffer.from(f.png);
    const changed = this.lastPicture && why === 'after-act' ? !png.equals(this.lastPicture) : null;
    if (why === 'after-act') this.lastPicture = png;
    const file = `frames/${String(++this.frames).padStart(3, '0')}.png`;
    writeFileSync(join(this.dir, file), png, { mode: 0o600 });
    this.put({ kind: 'screenshot', ms, file, width: f.width, height: f.height, why, changed });
  }

  private async picture(driver: DesktopDriver): Promise<void> {
    // Only ever the window the task is in, never the whole display.
    if (!this.o.pictures || !this.window) return;
    const t = this.now();
    const f = await driver.screenshot({ window: this.window, maxEdge: 900 }).catch(() => null);
    if (f) this.frame(f, 'after-act', Math.round(this.now() - t));
  }

  private snapshot(s: Snapshot, ms: number): void {
    this.window = s.window?.id;
    const elements = s.elements.map(kept);
    const same = JSON.stringify(elements);
    this.put({
      kind: 'snapshot',
      ms,
      id: s.id,
      app: s.app?.name ?? null,
      window: s.window?.title ?? null,
      count: elements.length,
      truncated: s.truncated,
      offscreen: s.offscreen === true,
      ...(s.openList ? { openList: s.openList } : {}),
      ...(same === this.lastElements ? {} : { elements }),
    });
    this.lastElements = same;
  }

  /** The driver, writing down what it is asked and what it answers. */
  driver(d: DesktopDriver): DesktopDriver {
    const timed = async <T>(f: () => Promise<T>): Promise<{ v: T; ms: number }> => {
      const t = this.now();
      const v = await f();
      return { v, ms: Math.round(this.now() - t) };
    };
    const own: Partial<DesktopDriver> = {
      snapshot: async (o) => {
        const { v, ms } = await timed(() => d.snapshot(o));
        this.snapshot(v, ms);
        return v;
      },
      screenshot: async (o) => {
        const { v, ms } = await timed(() => d.screenshot(o));
        this.frame(v, 'engine', ms);
        return v;
      },
      act: async (a, o) => {
        if (this.o.pictures && !this.lastPicture) await this.picture(d);
        const t = this.now();
        try {
          const receipt = await d.act(a, o);
          this.put({ kind: 'act', ms: Math.round(this.now() - t), action: a, receipt });
          return receipt;
        } catch (e) {
          this.put({ kind: 'act', ms: Math.round(this.now() - t), action: a, receipt: null, error: (e as Error).message });
          throw e;
        }
      },
      waitForQuiet: async (o) => {
        const { v, ms } = await timed(() => d.waitForQuiet(o));
        this.put({ kind: 'quiet', ms, settled: v.settled, events: v.events });
        await this.picture(d);
        return v;
      },
      readState: async (target) => {
        const { v, ms } = await timed(() => d.readState(target));
        this.put({ kind: 'read-state', ms, ref: target.ref, state: v });
        return v;
      },
    };
    return new Proxy(d, {
      get: (on, key) => {
        if (Object.hasOwn(own, key)) return own[key as keyof DesktopDriver];
        const v: unknown = Reflect.get(on, key, on);
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(on) : v;
      },
    });
  }

  /** The model, writing down each request and the raw reply. */
  model<M extends ModelProvider>(m: M): M {
    const put = this.put.bind(this);
    const now = this.now;
    const next = (): number => ++this.turn;
    const stream: ModelProvider['stream'] = (req, signal) => {
      const turn = next();
      const last = req.messages.at(-1)?.content ?? [];
      put({
        kind: 'request',
        turn,
        text: last.map((p) => (p.type === 'text' ? p.text : '[image]')).join('\n'),
        images: last.filter((p) => p.type === 'image').length,
        // The same every turn, so it is kept once.
        system: turn === 1 ? req.system : '',
        messages: req.messages.length,
      });
      return (async function* () {
        const t = now();
        const ms = (): number => Math.round(now() - t);
        let first = true;
        let text = '';
        let stop: string | null = null;
        let usage: { in: number; out: number; cached: number } | null = null;
        const actions: unknown[] = [];
        const bad: string[] = [];
        try {
          for await (const ev of m.stream(req, signal)) {
            if (first && ev.type !== 'usage') {
              first = false;
              put({ kind: 'first-token', turn, ms: ms() });
            }
            if (ev.type === 'text') text += ev.delta;
            else if (ev.type === 'action') actions.push(ev.action);
            else if (ev.type === 'bad-action') bad.push(ev.error);
            else if (ev.type === 'usage') usage = { in: ev.usage.inputTokens, out: ev.usage.outputTokens, cached: ev.usage.cachedInputTokens ?? 0 };
            else if (ev.type === 'done') stop = ev.stop;
            yield ev;
          }
        } catch (e) {
          put({ kind: 'model-error', turn, ms: ms(), message: (e as Error).message });
          throw e;
        } finally {
          put({ kind: 'reply', turn, ms: ms(), text, actions, bad, stop, usage });
        }
      })();
    };
    return new Proxy(m, {
      get: (on, key) => {
        if (key === 'stream') return stream;
        const v: unknown = Reflect.get(on, key, on);
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(on) : v;
      },
    });
  }

  event(e: EngineEvent): void {
    if (e.type === 'step') this.put({ kind: 'step', status: e.status, described: e.described, ...(e.reason ? { reason: e.reason } : {}), ...(e.target ? { target: e.target.name } : {}) });
    else if (e.type === 'state') this.put({ kind: 'state', state: e.state });
    else if (e.type === 'thought' || e.type === 'note') this.put({ kind: 'say', as: e.type, text: e.text });
  }

  asked(r: ApprovalRequest, answer: ApprovalAnswer): void {
    this.put({ kind: 'asked', described: r.described, rule: r.verdict.rule, answer });
  }

  end(end: TraceEnd): void {
    this.o.run.end = end;
    this.writeRun();
  }
}
