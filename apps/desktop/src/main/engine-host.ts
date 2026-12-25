// The main process's side of the engine. The engine runs in a utility process,
// so a hung accessibility call or a slow model never freezes Bungee's windows.

import { utilityProcess, type UtilityProcess } from 'electron';
import type { ApprovalRequest, EngineEvent, TargetPicture } from '@bungee/core';
import type { EngineConfig, EngineMethod, FromEngine, ToEngine } from '../shared/engine-protocol';
import { engineEntry } from './paths';

export type Ready = Extract<FromEngine, { t: 'ready' }>;

/** The engine went away while something was waiting for it. The person has been told already, through onProblem. */
export class EngineStopped extends Error {}

/** Longer than a slow, cold start takes. */
const START_MS = 30_000;
/** An engine that can't start is tried this often in a row, then not again until a while has passed. */
const TRIES = 2;
const REST_MS = 30_000;
/** Going away this soon after starting counts as not having started. */
const TOO_SOON_MS = 5000;
const CANT_START = 'Bungee’s engine can’t start. Quit Bungee from the menu bar and open it again. If it keeps happening, run bungee doctor in Terminal.';
const NO_HELPER = 'Bungee’s desktop helper did not start, so it can’t see or act. Quit Bungee from the menu bar and open it again. If it keeps happening, run bungee doctor in Terminal.';

export interface EngineHostEvents {
  onEvent(e: EngineEvent): void;
  onApproval(id: string, r: Omit<ApprovalRequest, 'picture'>): void;
  onApprovalPicture(id: string, p: TargetPicture | null): void;
  onApprovalClosed(id: string): void;
  onProblem(text: string): void;
  onPullProgress?(model: string, fraction: number, status: string): void;
  onSpeechProgress?(doneBytes: number, totalBytes: number, fraction: number): void;
  /** The engine is up, the first time or after a restart. */
  onReady?(r: Ready): void;
  /** The engine stopped; `unexpected` unless Bungee asked it to. */
  onExit?(unexpected: boolean): void;
  /** The talk key, held or let go on its own in any app. */
  onTalkKey?(state: 'down' | 'up' | 'cancel', at: number): void;
}

export class EngineHost {
  private child: UtilityProcess | null = null;
  private next = 1;
  private readonly pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void; timer: NodeJS.Timeout }>();
  private readyInfo: Ready | null = null;
  private starting: Promise<Ready> | null = null;
  private stopping = false;
  private helperDied = false;
  private leaving: Promise<void> | null = null;
  /** Bungee is quitting. Nothing may start the engine again. */
  private over = false;
  private failures = 0;
  private failedAt = 0;
  private readonly log: string[] = [];

  constructor(
    private readonly config: () => EngineConfig,
    private readonly events: EngineHostEvents,
  ) {}

  get ready(): Ready | null {
    return this.readyInfo;
  }

  /** Something was asked and has not been answered yet. */
  get waiting(): boolean {
    return this.pending.size > 0;
  }

  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  /** The last lines the engine wrote to its error output, for the diagnostics page. */
  recentLog(): string {
    return this.log.join('');
  }

  start(): Promise<Ready> {
    // What is asked while one engine is on its way out is for the next one, not for the one that is leaving.
    if (this.leaving && !this.over) return this.leaving.then(() => this.start());
    if (this.starting) return this.starting;
    if (this.over) return Promise.reject(new EngineStopped('Bungee is quitting.'));
    if (this.failures >= TRIES && Date.now() - this.failedAt < REST_MS) return Promise.reject(new EngineStopped(CANT_START));
    this.stopping = false;
    this.starting = new Promise<Ready>((resolve, reject) => {
      const child = utilityProcess.fork(engineEntry(), [], { serviceName: 'Bungee Engine', stdio: 'pipe' });
      this.child = child;
      const keep = (b: Buffer) => {
        this.log.push(b.toString('utf8'));
        while (this.log.length > 200) this.log.shift();
      };
      child.stdout?.on('data', keep);
      child.stderr?.on('data', keep);
      let settled = false;
      let upAt = 0;
      const failed = () => {
        this.failures += 1;
        this.failedAt = Date.now();
      };
      const deadline = setTimeout(() => {
        if (settled) return;
        this.note(`The engine did not report ready within ${START_MS} ms.`);
        child.kill();
      }, START_MS);
      child.on('message', (raw: unknown) => {
        const m = raw as FromEngine;
        if (m.t === 'ready') {
          this.readyInfo = m;
          clearTimeout(deadline);
          if (!settled) {
            settled = true;
            upAt = Date.now();
            resolve(m);
          }
          if (!m.helper) {
            // The raw reason can hold a path, so it goes to the log and not to the bar.
            this.note(m.problem ?? 'The desktop helper did not start.');
            this.events.onProblem(NO_HELPER);
          }
          this.events.onReady?.(m);
          return;
        }
        this.onMessage(m);
      });
      child.once('spawn', () => this.post({ t: 'start', config: this.config() }));
      child.once('exit', (code) => {
        clearTimeout(deadline);
        const early = !this.stopping && (!settled || Date.now() - upAt < TOO_SOON_MS);
        if (early) failed();
        else this.failures = 0;
        this.child = null;
        this.starting = null;
        this.readyInfo = null;
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new EngineStopped('The engine stopped.'));
        }
        this.pending.clear();
        if (!settled) {
          settled = true;
          reject(new Error(`The engine stopped before it was ready (code ${code}).`));
        }
        if (this.stopping) {
          // Asked to stop: nothing to say.
        } else if (early && this.failures >= TRIES) this.events.onProblem(CANT_START);
        else if (!this.helperDied) this.events.onProblem('Bungee’s engine stopped unexpectedly. It will restart on the next request.');
        this.helperDied = false;
        this.events.onExit?.(!this.stopping);
      });
    });
    return this.starting;
  }

  async call<T = unknown>(m: EngineMethod, p: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<T> {
    await this.start();
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The engine did not answer ${m} in time.`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.post({ t: 'call', id, m, p });
    });
  }

  /** Stop never waits for the engine to start: if it is not running, nothing is running. */
  stopTask(reason: 'person' | 'escape' = 'person'): Promise<unknown> {
    if (!this.child || !this.readyInfo) return Promise.resolve(false);
    return this.call('stop', { reason }, 2000).catch(() => false);
  }

  answer(id: string, answer: 'yes' | 'no' | 'timeout'): void {
    this.post({ t: 'approval-answer', id, answer });
  }

  /**
   * A fresh engine and helper. macOS tells a running process what it was told when it started, so
   * a Screen Recording switch the person has just turned on is seen only by a new one.
   */
  async restart(): Promise<Ready> {
    await this.shutdown();
    return this.start();
  }

  /** For good: Bungee is quitting. */
  quit(): Promise<void> {
    this.over = true;
    return this.shutdown();
  }

  private note(line: string): void {
    this.log.push(`${line}\n`);
    while (this.log.length > 200) this.log.shift();
  }

  async shutdown(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    this.leaving = new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        child.kill();
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
      this.post({ t: 'shutdown' });
    }).finally(() => (this.leaving = null));
    await this.leaving;
  }

  private post(m: ToEngine): void {
    this.child?.postMessage(m);
  }

  private onMessage(m: FromEngine): void {
    switch (m.t) {
      case 'reply': {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        clearTimeout(p.timer);
        if (m.ok) p.resolve(m.r);
        else p.reject(new Error(m.msg));
        return;
      }
      case 'event':
        this.events.onEvent(m.e);
        return;
      case 'approval':
        this.events.onApproval(m.id, m.request);
        return;
      case 'approval-picture':
        this.events.onApprovalPicture(m.id, m.picture);
        return;
      case 'approval-closed':
        this.events.onApprovalClosed(m.id);
        return;
      case 'helper-died':
        this.helperDied = true;
        this.note(`The desktop helper went away: ${m.why}`);
        this.events.onProblem('Bungee lost its connection to the desktop helper. Anything it was doing has stopped. It will restart on the next request.');
        return;
      case 'pull-progress':
        this.events.onPullProgress?.(m.model, m.fraction, m.status);
        return;
      case 'speech-progress':
        this.events.onSpeechProgress?.(m.doneBytes, m.totalBytes, m.fraction);
        return;
      case 'talk-key':
        this.events.onTalkKey?.(m.state, m.at);
        return;
      case 'ready':
        return;
    }
  }
}
