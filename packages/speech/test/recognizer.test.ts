import { afterEach, describe, expect, it, vi } from 'vitest';
import { PARAKEET_TDT_V2 } from '../src/catalog';
import { loudness, MAX_SECONDS, nothingSaid, Recognizer, recognizerConfig, SAMPLE_RATE, type SherpaModule, type SherpaStream } from '../src/recognizer';

function fakeSherpa(text = 'scroll down') {
  const fed: Float32Array[] = [];
  let created = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  const sherpa: SherpaModule = {
    OfflineRecognizer: {
      createAsync: async () => {
        created++;
        await gate;
        return {
          createStream: (): SherpaStream => ({ acceptWaveform: (w) => fed.push(w.samples) }),
          decodeAsync: () => Promise.resolve({ text: ` ${text} ` }),
        };
      },
    },
  };
  return { sherpa, fed, created: () => created, release: () => release() };
}

const speech = (seconds: number, level = 0.2) => Float32Array.from({ length: Math.round(SAMPLE_RATE * seconds) }, (_, i) => level * Math.sin(i / 8));

afterEach(() => vi.useRealTimers());

describe('Recognizer', () => {
  it('loads the model once, however many times it is asked at once', async () => {
    const f = fakeSherpa();
    const r = new Recognizer(f.sherpa, PARAKEET_TDT_V2, '/models/p');
    const a = r.prepare();
    const b = r.transcribe(speech(1));
    expect(r.loaded).toBe(false);
    f.release();
    await a;
    expect(await b).toBe('scroll down');
    expect(f.created()).toBe(1);
    expect(r.loaded).toBe(true);
  });

  it('adds a little silence after the speech', async () => {
    const f = fakeSherpa();
    f.release();
    const r = new Recognizer(f.sherpa, PARAKEET_TDT_V2, '/m');
    await r.transcribe(speech(1));
    expect(f.fed[0]!.length).toBeGreaterThan(SAMPLE_RATE);
    expect(f.fed[0]![f.fed[0]!.length - 1]).toBe(0);
  });

  it('refuses audio at the wrong rate or longer than the limit', async () => {
    const f = fakeSherpa();
    f.release();
    const r = new Recognizer(f.sherpa, PARAKEET_TDT_V2, '/m');
    await expect(r.transcribe(speech(1), 44_100)).rejects.toThrow(/16000 Hz/);
    await expect(r.transcribe(speech(MAX_SECONDS + 1))).rejects.toThrow(/longer than/);
  });

  it('lets the model go after a while without use', async () => {
    vi.useFakeTimers();
    const f = fakeSherpa();
    f.release();
    const r = new Recognizer(f.sherpa, PARAKEET_TDT_V2, '/m', { idleMs: 1000 });
    await r.prepare();
    expect(r.loaded).toBe(true);
    vi.advanceTimersByTime(999);
    expect(r.loaded).toBe(true);
    vi.advanceTimersByTime(2);
    expect(r.loaded).toBe(false);
  });

  it('tries again after a failed load', async () => {
    let n = 0;
    const sherpa: SherpaModule = {
      OfflineRecognizer: {
        createAsync: () => (++n === 1 ? Promise.reject(new Error('no file')) : Promise.resolve({ createStream: () => ({ acceptWaveform: () => undefined }), decodeAsync: () => Promise.resolve({ text: 'help' }) })),
      },
    };
    const r = new Recognizer(sherpa, PARAKEET_TDT_V2, '/m');
    await expect(r.prepare()).rejects.toThrow('no file');
    expect(await r.transcribe(speech(1))).toBe('help');
  });

  it('points the library at the model files in the folder', () => {
    const c = recognizerConfig(PARAKEET_TDT_V2, '/m', 2) as { modelConfig: { transducer: { encoder: string }; tokens: string; modelType: string } };
    expect(c.modelConfig.transducer.encoder).toBe('/m/encoder.int8.onnx');
    expect(c.modelConfig.tokens).toBe('/m/tokens.txt');
    expect(c.modelConfig.modelType).toBe('nemo_transducer');
  });
});

describe('telling speech from nothing', () => {
  it('treats a tap or silence as nothing said', () => {
    expect(nothingSaid(speech(0.1))).toBe(true);
    expect(nothingSaid(new Float32Array(SAMPLE_RATE))).toBe(true);
    expect(nothingSaid(speech(1, 0.001))).toBe(true);
    expect(nothingSaid(speech(1))).toBe(false);
  });

  it('measures loudness', () => {
    const l = loudness(Float32Array.from([0.5, -0.5, 0.5, -0.5]));
    expect(l.peak).toBe(0.5);
    expect(l.rms).toBeCloseTo(0.5);
  });
});
