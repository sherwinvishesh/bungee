import { describe, expect, it } from 'vitest';
import { TalkKeyHold, type Timers } from '../src/main/talk-key';
import { TALK_HOLD_MS } from '../src/shared/ipc';

/** Timers that run only when the test moves the clock. */
function clock(): Timers & { advance(ms: number): void; pending(): number } {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; fn: () => void }>();
  return {
    set(fn, ms) {
      const id = next++;
      due.set(id, { at: now + ms, fn });
      return id;
    },
    clear(h) {
      due.delete(h as number);
    },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...due].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at > now) continue;
        due.delete(id);
        t.fn();
      }
    },
    pending: () => due.size,
  };
}

function hold() {
  const seen: string[] = [];
  const timers = clock();
  const h = new TalkKeyHold({ start: () => seen.push('start'), release: () => seen.push('release'), cancel: () => seen.push('cancel') }, { timers });
  return { h, seen, timers };
}

describe('the talk key from any app', () => {
  it('starts listening only after the key is held on its own, and sends on letting go', () => {
    const { h, seen, timers } = hold();
    h.key('down');
    timers.advance(TALK_HOLD_MS - 1);
    expect(seen).toEqual([]);
    expect(h.held).toBe(false);
    timers.advance(1);
    expect(seen).toEqual(['start']);
    expect(h.held).toBe(true);
    h.key('up');
    expect(seen).toEqual(['start', 'release']);
    expect(h.held).toBe(false);
  });

  it('does nothing for a tap, a chord or an Option-click that ends before the hold', () => {
    const { h, seen, timers } = hold();
    h.key('down');
    timers.advance(60);
    h.key('up');
    h.key('down');
    timers.advance(60);
    h.key('cancel');
    timers.advance(1000);
    expect(seen).toEqual([]);
    expect(timers.pending()).toBe(0);
  });

  it('drops what was heard when another key or a click joins in after listening started', () => {
    const { h, seen, timers } = hold();
    h.key('down');
    timers.advance(TALK_HOLD_MS + 50);
    h.key('cancel');
    // The key is let go afterwards; that is not a second ending.
    h.key('up');
    expect(seen).toEqual(['start', 'cancel']);
  });

  it('ignores a repeated down and starts afresh after a reset', () => {
    const { h, seen, timers } = hold();
    h.key('down');
    timers.advance(100);
    h.key('down');
    timers.advance(100);
    expect(seen).toEqual(['start']);
    h.reset();
    expect(h.held).toBe(false);
    h.key('up');
    expect(seen).toEqual(['start']);
    h.key('down');
    timers.advance(TALK_HOLD_MS);
    h.key('up');
    expect(seen).toEqual(['start', 'start', 'release']);
  });

  it('an up or a cancel with no hold is nothing', () => {
    const { h, seen } = hold();
    h.key('up');
    h.key('cancel');
    expect(seen).toEqual([]);
  });

  it('uses the same hold time as the bar', async () => {
    const voice = await import('../src/renderer/bar/voice');
    expect(voice.HOLD_MS).toBe(TALK_HOLD_MS);
  });

  it('drops a hold in progress when the key’s reports stop, so the microphone is not left on and nothing is sent', () => {
    const { h, seen, timers } = hold();
    h.key('down');
    timers.advance(TALK_HOLD_MS);
    expect(seen).toEqual(['start']);
    // The engine stopped: no "up" will ever come.
    h.drop();
    expect(seen).toEqual(['start', 'cancel']);
    expect(h.held).toBe(false);
    // A hold that had not started listening yet goes quietly.
    h.key('down');
    h.drop();
    timers.advance(TALK_HOLD_MS);
    expect(seen).toEqual(['start', 'cancel']);
    expect(timers.pending()).toBe(0);
  });
});
