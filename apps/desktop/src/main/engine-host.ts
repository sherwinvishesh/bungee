// The main process's side of the engine. The engine runs in a utility process,
// so a hung accessibility call or a slow model never freezes Bungee's windows.

import { utilityProcess, type UtilityProcess } from 'electron';
import type { ApprovalRequest, EngineEvent, TargetPicture } from '@bungee/core';
import type { EngineConfig, EngineMethod, FromEngine, ToEngine } from '../shared/engine-protocol';
import { engineEntry } from './paths';

export type Ready = Extract<FromEngine, { t: 'ready' }>;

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
  private readonly log: string[] = [];

  constructor(
    private readonly config: () => EngineConfig,
    private readonly events: EngineHostEvents,
  ) {}

  get ready(): Ready | null {
    return this.readyInfo;
  }

  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  /** The last lines the engine wrote to its error output, for the diagnostics page. */
  recentLog(): string {
    return this.log.join('');
  }

  start(): Promise<Ready> {
    if (this.starting) return this.starting;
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
      child.on('message', (raw: unknown) => {
        const m = raw as FromEngine;
        if (m.t === 'ready') {
          this.readyInfo = m;
          if (!settled) {
            settled = true;
            resolve(m);
          }
          if (!m.helper) this.events.onProblem(m.problem ?? 'The desktop helper did not start.');
          this.events.onReady?.(m);
          return;
        }
        this.onMessage(m);
      });
      child.once('spawn', () => this.post({ t: 'start', config: this.config() }));
      child.once('exit', (code) => {
        this.child = null;
        this.starting = null;
        this.readyInfo = null;
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error('The engine stopped.'));
        }
        this.pending.clear();
        if (!settled) {
          settled = true;
          reject(new Error(`The engine stopped before it was ready (code ${code}).`));
        }
        if (!this.stopping && !this.helperDied) this.events.onProblem('Bungee’s engine stopped unexpectedly. It will restart on the next request.');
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

  async shutdown(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        child.kill();
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
      this.post({ t: 'shutdown' });
    });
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
        this.events.onProblem(`Bungee lost its connection to the desktop helper (${m.why}). Anything it was doing has stopped.`);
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
