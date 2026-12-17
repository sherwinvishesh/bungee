// Speech to text on this computer, through sherpa-onnx (ADR 0003). The native
// library is handed in by the caller, so this file has no native dependency of
// its own and the app decides where the library is loaded from.

import { join } from 'node:path';
import type { SpeechModel } from './catalog';

/** The small part of `sherpa-onnx-node` Bungee uses. */
export interface SherpaModule {
  OfflineRecognizer: {
    createAsync(config: unknown): Promise<SherpaRecognizer>;
  };
}

export interface SherpaRecognizer {
  createStream(): SherpaStream;
  decodeAsync(stream: SherpaStream): Promise<{ text?: string }>;
}

export interface SherpaStream {
  acceptWaveform(w: { samples: Float32Array; sampleRate: number }): void;
}

export const SAMPLE_RATE = 16_000;
/** Longest stretch of speech accepted in one go. */
export const MAX_SECONDS = 20;
/** Shortest: anything under this is a tap, not speech. */
export const MIN_SECONDS = 0.25;

/** Silence added after the speech, so a word cut off by letting go of the key still ends cleanly. */
const TAIL_SECONDS = 0.3;

export interface Loudness {
  rms: number;
  peak: number;
}

export function loudness(samples: Float32Array): Loudness {
  let sum = 0;
  let peak = 0;
  for (const s of samples) {
    sum += s * s;
    const a = Math.abs(s);
    if (a > peak) peak = a;
  }
  return { rms: samples.length ? Math.sqrt(sum / samples.length) : 0, peak };
}

/** True when there is nothing worth listening to: too short, or too quiet to be speech. */
export function nothingSaid(samples: Float32Array, sampleRate = SAMPLE_RATE): boolean {
  if (samples.length < sampleRate * MIN_SECONDS) return true;
  const l = loudness(samples);
  return l.peak < 0.01 || l.rms < 0.002;
}

export function recognizerConfig(m: SpeechModel, dir: string, threads: number): unknown {
  return {
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: join(dir, 'encoder.int8.onnx'), decoder: join(dir, 'decoder.int8.onnx'), joiner: join(dir, 'joiner.int8.onnx') },
      tokens: join(dir, 'tokens.txt'),
      modelType: m.kind === 'nemo-transducer' ? 'nemo_transducer' : '',
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
  };
}

/**
 * Loads the model on first use (or when asked to get ready) and lets it go after
 * a while without use, because it holds about a gigabyte of memory.
 */
export class Recognizer {
  private rec: SherpaRecognizer | null = null;
  private loading: Promise<SherpaRecognizer> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly sherpa: SherpaModule,
    private readonly model: SpeechModel,
    private readonly dir: string,
    private readonly o: { threads?: number; idleMs?: number } = {},
  ) {}

  get loaded(): boolean {
    return this.rec !== null;
  }

  /** Starts loading without waiting; the key going down calls this, so loading overlaps with speaking. */
  prepare(): Promise<void> {
    return this.load().then(() => undefined);
  }

  private load(): Promise<SherpaRecognizer> {
    this.touch();
    if (this.rec) return Promise.resolve(this.rec);
    this.loading ??= this.sherpa.OfflineRecognizer.createAsync(recognizerConfig(this.model, this.dir, this.o.threads ?? 2)).then(
      (r) => {
        this.rec = r;
        this.loading = null;
        return r;
      },
      (e: unknown) => {
        this.loading = null;
        throw e;
      },
    );
    return this.loading;
  }

  async transcribe(samples: Float32Array, sampleRate = SAMPLE_RATE): Promise<string> {
    if (sampleRate !== SAMPLE_RATE) throw new Error(`Audio must be ${SAMPLE_RATE} Hz.`);
    if (samples.length > SAMPLE_RATE * MAX_SECONDS) throw new Error(`Speech longer than ${MAX_SECONDS} seconds is not accepted.`);
    const rec = await this.load();
    const padded = new Float32Array(samples.length + Math.round(SAMPLE_RATE * TAIL_SECONDS));
    padded.set(samples);
    const stream = rec.createStream();
    stream.acceptWaveform({ samples: padded, sampleRate });
    const r = await rec.decodeAsync(stream);
    this.touch();
    return (r.text ?? '').trim();
  }

  /** Drops the model. Memory goes back once the garbage collector frees the native objects. */
  unload(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.rec = null;
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.unload(), this.o.idleMs ?? 5 * 60_000);
    this.idleTimer.unref?.();
  }
}
