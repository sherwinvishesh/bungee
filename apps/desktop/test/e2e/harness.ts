// Drives the real Bungee Dev app through its control channel, so every action is
// attributed to the app and its permissions, not to the terminal running the tests.
//
// These tests move real windows on this Mac. They run only when BUNGEE_E2E=1, and
// only on Bungee's own Playground and on TextEdit, Calculator and Finder windows they opened.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appDataDir, ControlClient, controlEndpoint, readToken, tokenPath } from '@bungee/core';

export const ENABLED = process.env.BUNGEE_E2E === '1' && process.platform === 'darwin';

const ROOT = join(__dirname, '..', '..', '..', '..');
const APP = join(ROOT, 'build', 'Bungee Dev.app');
const DIR = appDataDir('Bungee Dev', process.env);

export interface RunResult {
  kind: 'instant' | 'model' | 'steered' | 'stopped' | 'refused';
  message?: string;
  result?: { status: string; summary: string; steps: number; turns: number; usage: { inputTokens?: number; outputTokens?: number }; elapsedMs: number };
}

export interface LogEvent {
  t: number;
  event: string;
  [k: string]: unknown;
}

/** Waits for a condition instead of sleeping for a fixed time. */
export async function waitFor<T>(what: string, check: () => T | undefined | null | false | Promise<T | undefined | null | false>, timeoutMs = 5000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 40));
  }
}

/** The bundle id of the frontmost app, from Launch Services rather than from Bungee. */
export function frontApp(): string {
  const asn = execFileSync('lsappinfo', ['front'], { encoding: 'utf8' }).trim();
  const out = execFileSync('lsappinfo', ['info', '-only', 'bundleid', asn], { encoding: 'utf8' });
  return /"([^"]+)"\s*$/.exec(out.trim())?.[1] ?? '';
}

/** Brings an app back to the front by bundle id, through Launch Services. */
export function activate(bundleId: string): void {
  if (bundleId && bundleId !== 'com.apple.loginwindow') spawnSync('open', ['-b', bundleId]);
}

export class Desk {
  private constructor(
    readonly client: ControlClient,
    private readonly startedHere: boolean,
  ) {}

  /**
   * Connects to Bungee Dev, starting it if it is not running. Its network guard is on,
   * so nothing leaves this computer, unless a test runs a cloud model (`cloud: true`).
   */
  static async open(o: { cloud?: boolean } = {}): Promise<Desk> {
    let started = false;
    let client = await Desk.connect().catch(() => null);
    if (!client) {
      if (!existsSync(APP)) throw new Error('Build the dev app first: npm run setup, then npm run dev.');
      spawnSync('open', [...(o.cloud ? [] : ['--env', 'BUNGEE_TEST_NETWORK_GUARD=1']), '--env', 'BUNGEE_SKIP_ONBOARDING=1', APP]);
      started = true;
      client = await waitFor('Bungee Dev to start', () => Desk.connect().catch(() => null), 15_000);
    }
    const desk = new Desk(client, started);
    const s = await desk.status();
    if (!o.cloud && !s.networkGuard) {
      client.close();
      throw new Error('Bungee Dev is running without its test network guard. Quit it and run the tests again; they start it with the guard on.');
    }
    if (o.cloud && s.networkGuard) {
      client.close();
      throw new Error('Bungee Dev is running with its test network guard, which refuses a cloud model. Quit it and run this test again.');
    }
    return desk;
  }

  private static connect(): Promise<ControlClient> {
    return ControlClient.connect({ endpoint: controlEndpoint(DIR), token: readToken(tokenPath(DIR)), client: 'cli', timeoutMs: 20_000 });
  }

  status(): Promise<{ helper: boolean | null; mode: string; networkGuard: { refused: string[] } | null; busy: boolean }> {
    return this.client.call('status');
  }

  run(text: string, app?: string): Promise<RunResult> {
    return this.client.call<RunResult>('run', { text, ...(app ? { app } : {}) }, 60_000);
  }

  async mode(m?: 'preview' | 'background' | 'drive'): Promise<string> {
    return this.client.call<string>('mode', m ? { mode: m } : {});
  }

  look(app?: string, elements = false): Promise<{ text: string; screenLocked?: boolean; app?: string; elements?: unknown[] }> {
    return this.client.call('look', { ...(app ? { app } : {}), elements }, 15_000);
  }

  async screenLocked(): Promise<boolean> {
    return (await this.look()).screenLocked === true;
  }

  /** Opens the Playground on a scene and returns a reader for its state log. */
  async playground(scene: string): Promise<Playground> {
    // A fresh Playground each time, so one test's window state never leaks into the next.
    await this.client.call('playground-close');
    const r = await this.client.call<{ pid: number; stateLog: string }>('playground', { scene });
    const pg = new Playground(r.pid, r.stateLog);
    await waitFor(`the Playground to show ${scene}`, () => pg.events().some((e) => e.event === 'scene' && e.scene === scene), 10_000);
    return pg;
  }

  async closePlayground(): Promise<void> {
    await this.client.call('playground-close');
  }

  async close(): Promise<void> {
    if (this.startedHere) await this.client.call('quit').catch(() => undefined);
    this.client.close();
  }
}

export class Playground {
  private mark = 0;

  constructor(
    readonly pid: number,
    readonly logPath: string,
  ) {
    // Events from earlier runs are not this run's: start at this process's own start line.
    const all = this.all();
    const start = all.findLastIndex((e) => e.event === 'start' && e.pid === pid);
    this.mark = start >= 0 ? start : all.length;
  }

  private all(): LogEvent[] {
    if (!existsSync(this.logPath)) return [];
    return readFileSync(this.logPath, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as LogEvent);
  }

  /** Events since the Playground started, or since the last call to since(). */
  events(): LogEvent[] {
    return this.all().slice(this.mark);
  }

  /** Starts a new window of events: later calls to events() see only what happens next. */
  since(): void {
    this.mark = this.all().length;
  }
}

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length === 0 ? NaN : s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
