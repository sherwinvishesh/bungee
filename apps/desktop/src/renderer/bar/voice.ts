// Push-to-talk in the bar: hold the talk key (Option or Alt on its own) or the
// microphone button, speak, let go. The samples go to the main process, which
// turns them into text on this computer. Nothing is saved, and the microphone is
// open only while the key or button is held.

import { TALK_HOLD_MS, type VoiceResult, type VoiceStart } from '../../shared/ipc';

export const RATE = 16_000;
const MAX_MS = 20_000;
const MAX_SAMPLES = (RATE * MAX_MS) / 1000;
const MIN_SAMPLES = RATE / 4;
/** Holding the talk key this long on its own starts listening; a tap or a chord is something else. */
export const HOLD_MS = TALK_HOLD_MS;
/** People let go as the last word ends, so listening carries on a moment longer. */
const TAIL_MS = 220;
/** Longer than the audio process takes to wake on a busy computer. */
const OPEN_MS = 10_000;

export interface VoiceBridge {
  voiceBegin(): Promise<VoiceStart>;
  voiceEnd(samples: Float32Array, sampleRate: number): Promise<VoiceResult>;
  voiceCancel(): void;
}

export type VoicePhase = 'starting' | 'listening' | 'hearing' | 'problem';

export interface VoiceUi {
  show(phase: VoicePhase, text: string): void;
  hide(): void;
  /** How loud the microphone is, 0 to 1, while listening. */
  level(x: number): void;
  result(r: VoiceResult): void;
}

interface Mic {
  stream: MediaStream;
  ctx: AudioContext;
  node: AudioWorkletNode;
  chunks: Float32Array[];
  length: number;
  timer: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function micProblem(e: unknown): string {
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Bungee isn’t allowed to use the microphone. Allow it in System Settings, then try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone found. Connect one, or type instead.';
  if (name === 'NotReadableError') return 'The microphone is busy or switched off. Try again, or type instead.';
  return 'The microphone didn’t start. Try again, or type instead.';
}

/** Samples at another rate, brought to 16 kHz with the browser's own resampler. */
async function resample(x: Float32Array, from: number): Promise<Float32Array> {
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil((x.length * RATE) / from)), RATE);
  const b = off.createBuffer(1, x.length, from);
  b.copyToChannel(x as Float32Array<ArrayBuffer>, 0);
  const src = off.createBufferSource();
  src.buffer = b;
  src.connect(off.destination);
  src.start();
  return (await off.startRendering()).getChannelData(0);
}

export class PushToTalk {
  private phase: 'idle' | 'starting' | 'listening' | 'hearing' = 'idle';
  private mic: Mic | null = null;
  private pending: 'send' | 'cancel' | null = null;
  /** Ends the wait for the microphone when the hold is dropped. */
  private dropped: (() => void) | null = null;
  /** What started listening, so only the same thing stops it: the key in this page, the button, or the key held in any app. */
  by: 'key' | 'button' | 'global' | null = null;

  constructor(
    private readonly bridge: VoiceBridge,
    private readonly ui: VoiceUi,
  ) {}

  get busy(): boolean {
    return this.phase !== 'idle';
  }

  get listening(): boolean {
    return this.phase === 'starting' || this.phase === 'listening';
  }

  async start(by: 'key' | 'button' | 'global'): Promise<void> {
    if (this.phase !== 'idle') return;
    this.phase = 'starting';
    this.by = by;
    this.pending = null;
    this.ui.show('starting', 'Getting the microphone ready…');
    let r: VoiceStart;
    try {
      r = await this.bridge.voiceBegin();
    } catch {
      r = { ok: false, message: 'Bungee couldn’t start listening. Try again, or type instead.' };
    }
    if (!r.ok) return this.fail(r.message);
    if (this.pending === 'cancel') {
      this.bridge.voiceCancel();
      this.ui.hide();
      return this.idle();
    }
    try {
      this.mic = await this.openInTime();
    } catch (e) {
      this.bridge.voiceCancel();
      return this.fail(micProblem(e));
    }
    this.phase = 'listening';
    this.ui.show('listening', 'Listening. Let go when you’re done.');
    const pending = this.pending;
    if (pending) this.release(pending === 'send');
  }

  /** The key or button was let go (send), or something else was pressed (drop it). */
  release(send: boolean): void {
    if (this.phase === 'starting') {
      this.pending = send ? 'send' : 'cancel';
      if (!send) this.dropped?.();
      return;
    }
    if (this.phase !== 'listening' || !this.mic) return;
    void this.finish(this.mic, send);
  }

  private async finish(mic: Mic, send: boolean): Promise<void> {
    this.mic = null;
    this.phase = 'hearing';
    this.by = null;
    clearTimeout(mic.timer);
    if (send) await sleep(TAIL_MS);
    let samples: Float32Array;
    try {
      samples = await this.close(mic);
    } catch {
      samples = new Float32Array(0);
    }
    if (!send) {
      this.bridge.voiceCancel();
      this.ui.hide();
      return this.idle();
    }
    if (samples.length < MIN_SAMPLES) {
      this.bridge.voiceCancel();
      return this.stopWith('Too short to hear. Hold the key while you speak.');
    }
    this.ui.show('hearing', 'Turning your words into text, on this computer…');
    let r: VoiceResult;
    try {
      r = await this.bridge.voiceEnd(samples, RATE);
    } catch {
      r = { kind: 'error', heard: '', text: '', corrected: false, message: 'Bungee couldn’t turn that into text. Try again, or type instead.' };
    }
    samples.fill(0);
    this.idle();
    this.ui.result(r);
  }

  /** Listening couldn't start. Said only if the person still wants to talk, not after a chord or click dropped the hold. */
  private fail(message: string): void {
    if (this.pending !== 'cancel') return this.stopWith(message);
    this.ui.hide();
    this.idle();
  }

  private stopWith(message: string): void {
    this.idle();
    this.ui.show('problem', message);
  }

  private idle(): void {
    this.phase = 'idle';
    this.by = null;
    this.pending = null;
  }

  /**
   * Wakes the browser's audio process, which is slow only the first time (up to seconds on a busy
   * computer), so the first words after Bungee starts are not lost. The microphone is not opened:
   * this lists the devices and loads the recorder, and nothing listens.
   */
  async warm(): Promise<void> {
    if (this.phase !== 'idle') return;
    try {
      await navigator.mediaDevices.enumerateDevices();
      const ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
      await ctx.audioWorklet.addModule('capture.js');
      await ctx.close();
    } catch {
      // Only slower the first time.
    }
  }

  /**
   * The microphone, or an error if the system does not hand it over in good time: without a limit the
   * bar would say it is getting ready for as long as the system stays silent. One that comes too late,
   * or after the hold was dropped, is closed again at once.
   */
  private async openInTime(): Promise<Mic> {
    const opening = this.open();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const givenUp = new Promise<null>((r) => {
      timer = setTimeout(() => r(null), OPEN_MS);
      this.dropped = () => r(null);
      if (this.pending === 'cancel') r(null);
    });
    try {
      const mic = await Promise.race([opening, givenUp]);
      if (mic) return mic;
      void opening.then((late) => this.close(late)).catch(() => undefined);
      throw new Error('The microphone did not start.');
    } finally {
      clearTimeout(timer);
      this.dropped = null;
    }
  }

  private async open(): Promise<Mic> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true }, video: false });
    let ctx: AudioContext;
    try {
      ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
    } catch {
      ctx = new AudioContext({ latencyHint: 'interactive' });
    }
    try {
      await ctx.audioWorklet.addModule('capture.js');
      const node = new AudioWorkletNode(ctx, 'bungee-capture', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
      const mic: Mic = { stream, ctx, node, chunks: [], length: 0, timer: 0 };
      node.port.onmessage = (e: MessageEvent<unknown>) => {
        if (!(e.data instanceof Float32Array) || mic.length >= MAX_SAMPLES) return;
        const x = e.data.length + mic.length > MAX_SAMPLES ? e.data.subarray(0, MAX_SAMPLES - mic.length) : e.data;
        mic.chunks.push(x);
        mic.length += x.length;
        let sum = 0;
        for (let i = 0; i < x.length; i++) sum += x[i]! * x[i]!;
        this.ui.level(Math.min(1, Math.sqrt(sum / Math.max(1, x.length)) * 9));
      };
      ctx.createMediaStreamSource(stream).connect(node);
      // A context made before the page was used can start paused.
      if (ctx.state === 'suspended') await ctx.resume();
      // Twenty seconds at most, then it stops by itself.
      mic.timer = window.setTimeout(() => this.release(true), MAX_MS);
      return mic;
    } catch (e) {
      for (const t of stream.getTracks()) t.stop();
      void ctx.close().catch(() => undefined);
      throw e;
    }
  }

  /** Stops the microphone and returns what it heard, at 16 kHz. */
  private async close(mic: Mic): Promise<Float32Array> {
    // The last part-block is still on the audio thread.
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 300);
      const prev = mic.node.port.onmessage;
      mic.node.port.onmessage = (e: MessageEvent<unknown>) => {
        if (e.data === 'flushed') {
          clearTimeout(t);
          resolve();
        } else prev?.call(mic.node.port, e);
      };
      mic.node.port.postMessage('flush');
    });
    for (const t of mic.stream.getTracks()) t.stop();
    mic.node.port.onmessage = null;
    mic.node.disconnect();
    const rate = mic.ctx.sampleRate;
    await mic.ctx.close().catch(() => undefined);
    const all = new Float32Array(mic.length);
    let at = 0;
    for (const c of mic.chunks) {
      all.set(c, at);
      at += c.length;
      c.fill(0);
    }
    mic.chunks = [];
    return rate === RATE ? all : resample(all, rate);
  }
}
