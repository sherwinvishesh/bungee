// Push-to-talk from any app: the helper reports the Option key held or let go on
// its own, and this decides when that is talk. A tap, a chord such as ⌥E, or an
// Option-click is not: listening starts only once the key has been held on its
// own for a moment, and anything else pressed while it is down drops what was
// heard.

import { TALK_HOLD_MS } from '../shared/ipc';

export type TalkKeyState = 'down' | 'up' | 'cancel';

export interface TalkKeyHooks {
  /** Held long enough on its own: start listening. */
  start(): void;
  /** Let go after listening started: send what was heard. */
  release(): void;
  /** Another key or a click joined in after listening started: drop what was heard. */
  cancel(): void;
}

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as NodeJS.Timeout),
};

export class TalkKeyHold {
  private phase: 'idle' | 'pending' | 'held' = 'idle';
  private timer: unknown = null;
  private readonly holdMs: number;
  private readonly timers: Timers;

  constructor(
    private readonly hooks: TalkKeyHooks,
    o: { holdMs?: number; timers?: Timers } = {},
  ) {
    this.holdMs = o.holdMs ?? TALK_HOLD_MS;
    this.timers = o.timers ?? realTimers;
  }

  /** Listening has started for this hold and has not yet been let go. */
  get held(): boolean {
    return this.phase === 'held';
  }

  key(state: TalkKeyState): void {
    if (state === 'down') {
      // A second down without an up in between: the up was lost. Start afresh only from idle.
      if (this.phase !== 'idle') return;
      this.phase = 'pending';
      this.timer = this.timers.set(() => {
        this.timer = null;
        if (this.phase !== 'pending') return;
        this.phase = 'held';
        this.hooks.start();
      }, this.holdMs);
      return;
    }
    const was = this.phase;
    this.reset();
    if (was !== 'held') return;
    if (state === 'up') this.hooks.release();
    else this.hooks.cancel();
  }

  /**
   * The key's reports stopped (the engine or helper went away, or talk was turned off), so no
   * "up" is coming. A hold that already started listening is dropped, never sent.
   */
  drop(): void {
    const was = this.phase;
    this.reset();
    if (was === 'held') this.hooks.cancel();
  }

  /** Forgets the current hold without telling anyone. */
  reset(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    this.phase = 'idle';
  }
}
