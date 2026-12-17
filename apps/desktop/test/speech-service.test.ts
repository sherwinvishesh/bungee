import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PARAKEET_TDT_V2, SAMPLE_RATE, type DownloadProgress, type SherpaModule, type SpeechModel } from '@bungee/speech';
import { SpeechService } from '../src/engine/speech';
import * as check from '../src/main/validate';
import { DEFAULTS, parseSettings } from '../src/main/settings';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const content: Record<string, Buffer> = { 'encoder.int8.onnx': randomBytes(120_000), 'decoder.int8.onnx': randomBytes(20_000), 'joiner.int8.onnx': randomBytes(9_000), 'tokens.txt': Buffer.from('a 0\nb 1\n') };
const model: SpeechModel = { ...PARAKEET_TDT_V2, id: 'test-speech', revision: 'r1', files: Object.entries(content).map(([name, b]) => ({ name, bytes: b.length, sha256: sha(b) })) };

let server: Server;
let base = '';
let hold = false;
const asked: string[] = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '').slice(1));
    asked.push(name);
    const body = content[name];
    if (!body) return void res.writeHead(404).end();
    const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
    const from = range ? Number(range[1]) : 0;
    res.writeHead(range ? 206 : 200, { 'content-length': body.length - from });
    if (hold) {
      res.write(body.subarray(from, from + 100));
      return; // left hanging until the download is stopped
    }
    res.end(body.subarray(from));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(
  () =>
    new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    }),
);

function fakeSherpa(text: string) {
  let loads = 0;
  const sherpa: SherpaModule = {
    OfflineRecognizer: {
      createAsync: () => {
        loads++;
        return Promise.resolve({
          createStream: () => ({ acceptWaveform: () => undefined }),
          decodeAsync: () => Promise.resolve({ text }),
        });
      },
    },
  };
  return { sherpa, loads: () => loads };
}

const speech = (seconds: number) => Float32Array.from({ length: Math.round(SAMPLE_RATE * seconds) }, (_, i) => 0.2 * Math.sin(i / 8));

let dir = '';
let progress: DownloadProgress[] = [];
beforeEach(async () => {
  hold = false;
  asked.length = 0;
  progress = [];
  dir = await mkdtemp(join(tmpdir(), 'bungee-speech-svc-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

function service(heard = 'scroll down', extra: Partial<ConstructorParameters<typeof SpeechService>[0]> = {}) {
  const f = fakeSherpa(heard);
  const s = new SpeechService({
    modulesDir: null,
    modelsDir: dir,
    os: 'mac',
    model,
    sherpa: f.sherpa,
    onProgress: (p) => progress.push(p),
    urlFor: (file) => `${base}/${encodeURIComponent(file)}`,
    ...extra,
  });
  return { s, f };
}

describe('the engine’s speech service', () => {
  it('says the model is missing until it is downloaded, then reports it installed', async () => {
    const { s } = service();
    const before = await s.status();
    expect(before).toMatchObject({ installed: false, presentBytes: 0, downloading: false, loaded: false, problem: null });
    expect(before.model.bytes).toBe(Object.values(content).reduce((n, b) => n + b.length, 0));
    await expect(s.prepare()).rejects.toThrow(/needs the speech model/);
    await expect(s.transcribe(speech(1), SAMPLE_RATE)).rejects.toThrow(/needs the speech model/);
    const after = await s.download();
    expect(after).toMatchObject({ installed: true, downloading: false });
    expect(after.presentBytes).toBe(before.model.bytes);
    expect(progress.at(-1)?.fraction).toBe(1);
    expect(new Set(asked)).toEqual(new Set(Object.keys(content)));
  });

  it('turns speech into a command and leaves no audio behind', async () => {
    const { s, f } = service('Scroll down.');
    await s.download();
    const before = (await readdir(join(dir, model.id))).sort();
    await s.prepare();
    const t = await s.transcribe(speech(1), SAMPLE_RATE);
    expect(t).toMatchObject({ heard: 'Scroll down.', run: true });
    expect(f.loads()).toBe(1);
    expect((await readdir(join(dir, model.id))).sort()).toEqual(before);
    expect((await readdir(dir)).sort()).toEqual([model.id]);
    s.close();
  });

  it('corrects a near miss to the nearest command, but asks before an undo it had to guess', async () => {
    const near = service('scrawl down');
    await near.s.download();
    expect(await near.s.transcribe(speech(1), SAMPLE_RATE)).toMatchObject({ text: 'scroll down', corrected: true, run: true });
    const undo = service('snap bag');
    expect(await undo.s.transcribe(speech(1), SAMPLE_RATE)).toMatchObject({ text: 'snap back', corrected: true, run: false });
  });

  it('hears silence as nothing without loading the model', async () => {
    const { s, f } = service();
    const t = await s.transcribe(new Float32Array(SAMPLE_RATE), SAMPLE_RATE);
    expect(t).toMatchObject({ heard: '', text: '', run: false });
    expect(f.loads()).toBe(0);
  });

  it('refuses the wrong rate and audio over the limit', async () => {
    const { s } = service();
    await expect(s.transcribe(speech(1), 44_100)).rejects.toThrow(/16000 Hz/);
    await expect(s.transcribe(speech(21), SAMPLE_RATE)).rejects.toThrow(/longer than 20 seconds/);
  });

  it('can stop a download, keeps what arrived, and picks up from there', async () => {
    hold = true;
    const { s } = service();
    const going = s.download();
    await new Promise((r) => setTimeout(r, 150));
    expect((await s.status()).downloading).toBe(true);
    await expect(s.remove()).rejects.toThrow(/Stop the download first/);
    s.cancelDownload();
    await expect(going).rejects.toThrow(/Download stopped/);
    const mid = await s.status();
    expect(mid.downloading).toBe(false);
    expect(mid.installed).toBe(false);
    hold = false;
    expect((await s.download()).installed).toBe(true);
  });

  it('removes the model', async () => {
    const { s } = service();
    await s.download();
    const gone = await s.remove();
    expect(gone).toMatchObject({ installed: false, presentBytes: 0 });
  });

  it('says so when the build has no speech library', async () => {
    const s = new SpeechService({ modulesDir: null, modelsDir: dir, os: 'mac', model, onProgress: () => undefined });
    expect((await s.status()).problem).toMatch(/no speech library/);
    const t = new SpeechService({ modulesDir: dir, modelsDir: dir, os: 'mac', model, onProgress: () => undefined });
    expect((await t.status()).problem).toMatch(/no speech library for/);
  });
});

describe('voice messages from windows', () => {
  it('accepts only 16 kHz mono samples up to 20 seconds', () => {
    const ok = new Float32Array(16_000);
    expect(check.audio({ samples: ok, sampleRate: 16_000 })).toEqual({ samples: ok, sampleRate: 16_000 });
    for (const bad of [
      null,
      ok,
      { samples: ok, sampleRate: 44_100 },
      { samples: Array.from(ok), sampleRate: 16_000 },
      { samples: new Float64Array(16_000), sampleRate: 16_000 },
      { samples: new Float32Array(0), sampleRate: 16_000 },
      { samples: new Float32Array(16_000 * 20 + 1), sampleRate: 16_000 },
    ])
      expect(check.audio(bad)).toBeNull();
  });

  it('accepts only the three voice settings with their own values', () => {
    expect(check.voice({ talk: false })).toEqual({ talk: false });
    expect(check.voice({ afterSpeaking: 'fill', spokenReplies: true })).toEqual({ afterSpeaking: 'fill', spokenReplies: true });
    for (const bad of [null, {}, { talk: 'yes' }, { afterSpeaking: 'send' }, { talk: true, mode: 'drive' }, { spokenReplies: 1 }]) expect(check.voice(bad)).toBeNull();
  });

  it('reads voice settings with safe defaults', () => {
    expect(DEFAULTS).toMatchObject({ talk: true, afterSpeaking: 'run', spokenReplies: false });
    expect(parseSettings({ talk: false, afterSpeaking: 'fill', spokenReplies: true })).toMatchObject({ talk: false, afterSpeaking: 'fill', spokenReplies: true });
    expect(parseSettings({ talk: 'no', afterSpeaking: 'shout', spokenReplies: 'yes' })).toMatchObject({ talk: true, afterSpeaking: 'run', spokenReplies: false });
  });
});
