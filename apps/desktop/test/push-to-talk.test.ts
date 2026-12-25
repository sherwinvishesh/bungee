import { afterEach, describe, expect, it, vi } from 'vitest';
import { PushToTalk, type VoiceBridge, type VoiceUi } from '../src/renderer/bar/voice';
import type { VoiceStart } from '../src/shared/ipc';

function later<T>(): { promise: Promise<T>; resolve(v: T): void; reject(e: unknown): void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}

function setup(begin: () => Promise<VoiceStart>) {
  const shown: string[] = [];
  let hidden = 0;
  let cancelled = 0;
  const bridge: VoiceBridge = { voiceBegin: begin, voiceEnd: () => Promise.reject(new Error('not used')), voiceCancel: () => void cancelled++ };
  const ui: VoiceUi = { show: (phase, text) => void shown.push(`${phase}: ${text}`), hide: () => void hidden++, level: () => undefined, result: () => undefined };
  return { ptt: new PushToTalk(bridge, ui), shown, hidden: () => hidden, cancelled: () => cancelled };
}

const NO_MODEL = 'Push-to-talk needs the speech model (150 MB, once). Download it in Settings, under Voice.';

afterEach(() => vi.unstubAllGlobals());

describe('push-to-talk that cannot start', () => {
  it('says why when the person is still holding the key', async () => {
    const t = setup(async () => ({ ok: false, message: NO_MODEL }));
    await t.ptt.start('global');
    expect(t.shown.at(-1)).toBe(`problem: ${NO_MODEL}`);
    expect(t.ptt.busy).toBe(false);
  });

  it('says why when the key was let go on its own while it was starting', async () => {
    const begin = later<VoiceStart>();
    const t = setup(() => begin.promise);
    const started = t.ptt.start('global');
    t.ptt.release(true);
    begin.resolve({ ok: false, message: NO_MODEL });
    await started;
    expect(t.shown.at(-1)).toBe(`problem: ${NO_MODEL}`);
  });

  it('stays quiet when a click or another key joined while it was starting (an Option-click, not talk)', async () => {
    const begin = later<VoiceStart>();
    const t = setup(() => begin.promise);
    const started = t.ptt.start('global');
    t.ptt.release(false);
    begin.resolve({ ok: false, message: NO_MODEL });
    await started;
    expect(t.shown.filter((s) => s.startsWith('problem'))).toEqual([]);
    expect(t.hidden()).toBe(1);
    expect(t.ptt.busy).toBe(false);
  });

  it('stays quiet when the hold is dropped while the microphone is opening, and closes it', async () => {
    const mic = later<MediaStream>();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => mic.promise } });
    const t = setup(async () => ({ ok: true }));
    const started = t.ptt.start('global');
    await new Promise((r) => setTimeout(r, 0));
    t.ptt.release(false);
    // Main has already stopped listening, so the system refuses the microphone.
    mic.reject(new DOMException('denied', 'NotAllowedError'));
    await started;
    expect(t.shown.filter((s) => s.startsWith('problem'))).toEqual([]);
    expect(t.cancelled()).toBe(1);
    expect(t.ptt.busy).toBe(false);
  });

  describe('a microphone that never answers', () => {
    const silent = () => {
      vi.useFakeTimers();
      vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => new Promise(() => undefined) } });
      return setup(async () => ({ ok: true }));
    };
    afterEach(() => vi.useRealTimers());

    it('is given up on, said so, and the next hold starts afresh', async () => {
      const t = silent();
      const started = t.ptt.start('global');
      t.ptt.release(true);
      await vi.advanceTimersByTimeAsync(11_000);
      await started;
      expect(t.shown.at(-1)).toBe('problem: The microphone didn’t start. Try again, or type instead.');
      expect(t.cancelled()).toBe(1);
      expect(t.ptt.busy).toBe(false);
    });

    it('does not keep the bar when the hold is dropped', async () => {
      const t = silent();
      const started = t.ptt.start('global');
      await vi.advanceTimersByTimeAsync(10);
      t.ptt.release(false);
      await vi.advanceTimersByTimeAsync(0);
      await started;
      expect(t.hidden()).toBe(1);
      expect(t.ptt.busy).toBe(false);
      expect(t.shown.filter((s) => s.startsWith('problem'))).toEqual([]);
    });
  });

  it('still says the microphone is not allowed when nothing dropped the hold', async () => {
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => Promise.reject(new DOMException('denied', 'NotAllowedError')) } });
    const t = setup(async () => ({ ok: true }));
    await t.ptt.start('button');
    expect(t.shown.at(-1)).toMatch(/^problem: Bungee isn’t allowed to use the microphone/);
  });
});
