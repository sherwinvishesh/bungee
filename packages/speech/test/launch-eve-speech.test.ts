// Launch-eve checks for push-to-talk's own package: what a bad recording does,
// what a bad or broken download leaves behind, and that turning speech into text
// opens no connection. Everything stays on this computer: temp folders, a file
// server on 127.0.0.1, and a stand-in for the speech library. The real model
// (660 MB) is never fetched.

import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import dns from 'node:dns';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { installNetworkGuard, NetworkRefused, type NetworkGuard } from '@bungee/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fileUrl, PARAKEET_TDT_V2, SPEECH_MODELS, totalBytes, type SpeechModel } from '../src/catalog';
import { bytesPresent, downloadSpeechModel, isInstalled, MARKER, SpeechDownloadError, type DownloadProgress } from '../src/download';
import { loudness, MAX_SECONDS, nothingSaid, Recognizer, SAMPLE_RATE, type SherpaModule } from '../src/recognizer';
import { CommandSnapper, onlyFiller, resolveSpoken } from '../src/snap';

const repo = join(__dirname, '..', '..', '..');
const run = promisify(execFile);

/** A stand-in for the speech library: it keeps what it is fed and always hears the same words. */
function standIn(text = 'scroll down') {
  const fed: Float32Array[] = [];
  let loads = 0;
  const sherpa: SherpaModule = {
    OfflineRecognizer: {
      createAsync: () => {
        loads++;
        return Promise.resolve({
          createStream: () => ({ acceptWaveform: (w) => void fed.push(w.samples) }),
          decodeAsync: () => Promise.resolve({ text: ` ${text} ` }),
        });
      },
    },
  };
  return { sherpa, fed, loads: () => loads };
}

const speech = (seconds: number, level = 0.2) => Float32Array.from({ length: Math.round(SAMPLE_RATE * seconds) }, (_, i) => level * Math.sin(i / 8));
const TAIL = Math.round(SAMPLE_RATE * 0.3);

describe('a bad recording handed to the recogniser', () => {
  it.each([0, 8000, 15_999, 16_000.5, 22_050, 44_100, 48_000, -16_000, Number.NaN, Number.POSITIVE_INFINITY])('refuses audio at %s Hz before the model is loaded', async (rate) => {
    const f = standIn();
    const r = new Recognizer(f.sherpa, PARAKEET_TDT_V2, '/m');
    await expect(r.transcribe(speech(1), rate)).rejects.toThrow(/16000 Hz/);
    expect(f.loads()).toBe(0);
  });

  it('takes exactly twenty seconds, and refuses one sample more or ten minutes without loading the model', async () => {
    const f = standIn();
    const r = new Recognizer(f.sherpa, PARAKEET_TDT_V2, '/m');
    for (const samples of [new Float32Array(SAMPLE_RATE * MAX_SECONDS + 1), new Float32Array(SAMPLE_RATE * 600)]) {
      await expect(r.transcribe(samples)).rejects.toThrow(/longer than 20 seconds/);
    }
    expect(f.loads()).toBe(0);
    expect(await r.transcribe(speech(MAX_SECONDS))).toBe('scroll down');
    expect(f.fed[0]!.length).toBe(SAMPLE_RATE * MAX_SECONDS + TAIL);
  });

  const odd: [string, Float32Array][] = [
    ['nothing at all', new Float32Array(0)],
    ['one sample', Float32Array.from([0.5])],
    ['only zeros', new Float32Array(SAMPLE_RATE)],
    ['only NaN', new Float32Array(SAMPLE_RATE).fill(Number.NaN)],
    ['speech with NaN in it', speech(1).fill(Number.NaN, 100, 200)],
    ['speech with Infinity in it', speech(1).fill(Number.POSITIVE_INFINITY, 100, 200).fill(Number.NEGATIVE_INFINITY, 300, 400)],
    ['samples far outside -1 to 1', speech(1, 1e30)],
    ['the smallest numbers there are', new Float32Array(SAMPLE_RATE).fill(1e-45)],
  ];

  it.each(odd)('neither falls over nor hangs on %s', async (_name, samples) => {
    const f = standIn();
    const r = new Recognizer(f.sherpa, PARAKEET_TDT_V2, '/m');
    expect(await r.transcribe(samples)).toBe('scroll down');
    // The library gets a copy with silence after it, never the caller's own array.
    expect(f.fed).toHaveLength(1);
    expect(f.fed[0]).toBeInstanceOf(Float32Array);
    expect(f.fed[0]).not.toBe(samples);
    expect(f.fed[0]!.length).toBe(samples.length + TAIL);
    expect(typeof nothingSaid(samples)).toBe('boolean');
    expect(loudness(samples).peak).toBeGreaterThanOrEqual(0);
    r.unload();
  });

  it('counts nothing, silence and a recording of only NaN as nothing said', () => {
    for (const [name, samples] of odd.slice(0, 4)) expect(nothingSaid(samples), name).toBe(true);
    expect(nothingSaid(new Float32Array(SAMPLE_RATE).fill(1e-45))).toBe(true);
  });

  it.each([
    ['a plain array', Array.from(speech(0.5))],
    ['64-bit samples', Float64Array.from(speech(0.5))],
    ['16-bit samples', Int16Array.from(speech(0.5), (x) => Math.round(x * 32767))],
  ])('hands the library a Float32Array even when it was given %s', async (_name, samples) => {
    const f = standIn();
    const r = new Recognizer(f.sherpa, PARAKEET_TDT_V2, '/m');
    expect(await r.transcribe(samples as unknown as Float32Array)).toBe('scroll down');
    expect(f.fed[0]).toBeInstanceOf(Float32Array);
    expect(f.fed[0]!.length).toBe(samples.length + TAIL);
    r.unload();
  });

  it('passes on what the library says when it cannot decode, and can be used again after', async () => {
    let n = 0;
    const sherpa: SherpaModule = {
      OfflineRecognizer: {
        createAsync: () =>
          Promise.resolve({
            createStream: () => ({ acceptWaveform: () => undefined }),
            decodeAsync: () => (++n === 1 ? Promise.reject(new Error('decode failed')) : Promise.resolve({})),
          }),
      },
    };
    const r = new Recognizer(sherpa, PARAKEET_TDT_V2, '/m');
    await expect(r.transcribe(speech(1))).rejects.toThrow('decode failed');
    // No text in the answer is heard as nothing, not as the word "undefined".
    expect(await r.transcribe(speech(1))).toBe('');
    r.unload();
  });
});

// ---------------------------------------------------------------------------
// The download

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const content: Record<string, Buffer> = { 'a.onnx': randomBytes(300_000), 'b.onnx': randomBytes(40_000), 'tokens.txt': Buffer.from('hello 0\nworld 1\n') };
const A = content['a.onnx']!;
const model: SpeechModel = {
  ...PARAKEET_TDT_V2,
  id: 'launch-eve-model',
  revision: 'r1',
  files: Object.entries(content).map(([name, b]) => ({ name, bytes: b.length, sha256: sha(b) })),
};

/**
 * A file server on the loopback address that honours Range. For one named file it can send the wrong
 * bytes, stop short with an honest length, break the connection off part way, or go quiet part way.
 */
let server: Server;
let base = '';
let trouble: { how: 'corrupt' | 'short' | 'drop' | 'hold'; file: string; after?: number } | null = null;
const asked: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '').slice(1));
    const whole = content[name];
    if (!whole) return void res.writeHead(404).end();
    const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
    const from = range ? Number(range[1]) : 0;
    asked.push(range ? `${name} from ${from}` : name);
    const t = trouble?.file === name ? trouble : null;
    let body = whole;
    if (t?.how === 'corrupt') body = Buffer.from(whole.map((x) => x ^ 1));
    if (t?.how === 'short') body = whole.subarray(0, t.after);
    res.writeHead(range ? 206 : 200, { 'content-length': body.length - from });
    if (t?.how === 'drop' || t?.how === 'hold') {
      res.write(body.subarray(from, from + (t.after ?? 0)), () => {
        if (t.how === 'drop') setTimeout(() => res.destroy(), 50);
      });
      return;
    }
    res.end(body.subarray(from));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(
  () =>
    new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    }),
);

let dir = '';
beforeEach(async () => {
  trouble = null;
  asked.length = 0;
  dir = await mkdtemp(join(tmpdir(), 'bungee-launch-eve-speech-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const urlFor = (f: { name: string }) => base + encodeURIComponent(f.name);
const get = (o: Parameters<typeof downloadSpeechModel>[2] = {}) => downloadSpeechModel(model, dir, { urlFor, spareBytes: 0, ...o });
const listing = async () => (await readdir(dir)).sort();
const exists = (name: string) =>
  stat(join(dir, name)).then(
    () => true,
    () => false,
  );

async function failure(p: Promise<unknown>): Promise<SpeechDownloadError> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(SpeechDownloadError);
  return e as SpeechDownloadError;
}

describe('a download that goes wrong leaves nothing that could pass for the model', () => {
  it('keeps the files that passed, deletes the one that failed its checksum, and fetches only what is missing next time', async () => {
    trouble = { how: 'corrupt', file: 'b.onnx' };
    const seen: DownloadProgress[] = [];
    const e = await failure(get({ onProgress: (p) => seen.push(p) }));
    expect(e.reason).toBe('checksum');
    expect(e.message).toBe("b.onnx didn't match the checksum Bungee expects, so Bungee deleted it. Try the download again.");
    expect(await listing()).toEqual(['a.onnx']);
    expect(await readFile(join(dir, 'a.onnx'))).toEqual(A);
    expect(await isInstalled(model, dir)).toBe(false);
    // The bad file's bytes are taken back out of the count, so the bar in Settings does not lie.
    expect(seen.at(-1)!.doneBytes).toBe(A.length);
    expect(await bytesPresent(model, dir)).toBe(A.length);

    trouble = null;
    asked.length = 0;
    await get();
    expect(asked).toEqual(['b.onnx', 'tokens.txt']);
    expect(await isInstalled(model, dir)).toBe(true);
  });

  it('throws away a partial file whose first part was wrong, and starts that file clean next time', async () => {
    await writeFile(join(dir, 'a.onnx.part'), randomBytes(120_000));
    const e = await failure(get());
    expect(e.reason).toBe('checksum');
    expect(asked).toEqual(['a.onnx from 120000']);
    expect(await listing()).toEqual([]);

    asked.length = 0;
    await get();
    expect(asked[0]).toBe('a.onnx');
    expect(await readFile(join(dir, 'a.onnx'))).toEqual(A);
    expect(await isInstalled(model, dir)).toBe(true);
  });

  it('throws away a partial file that is already bigger than the whole, and still counts the bytes right', async () => {
    await writeFile(join(dir, 'a.onnx.part'), Buffer.concat([A, Buffer.from('extra')]));
    const seen: DownloadProgress[] = [];
    await get({ onProgress: (p) => seen.push(p) });
    expect(asked[0]).toBe('a.onnx');
    expect(seen.every((p) => p.doneBytes >= 0 && p.doneBytes <= p.totalBytes)).toBe(true);
    expect(seen.at(-1)).toEqual({ doneBytes: totalBytes(model), totalBytes: totalBytes(model), fraction: 1 });
    expect(await isInstalled(model, dir)).toBe(true);
  });

  it('does not take a file that ended early for a whole one, and says to start again', async () => {
    trouble = { how: 'short', file: 'a.onnx', after: 70_000 };
    const e = await failure(get());
    expect(e.reason).toBe('network');
    expect(e.message).toBe('The download of a.onnx ended early. Start it again to pick up where it left off.');
    expect(await listing()).toEqual(['a.onnx.part']);
    expect((await stat(join(dir, 'a.onnx.part'))).size).toBe(70_000);
    expect(await isInstalled(model, dir)).toBe(false);

    trouble = null;
    asked.length = 0;
    await get();
    expect(asked[0]).toBe('a.onnx from 70000');
    expect(await readFile(join(dir, 'a.onnx'))).toEqual(A);
  });

  it('says so plainly when the connection drops, keeps what arrived, and picks up from that byte', async () => {
    trouble = { how: 'drop', file: 'a.onnx', after: 90_000 };
    const e = await failure(get());
    expect(e.reason).toBe('network');
    expect(e.message).toMatch(/^The download of a\.onnx (broke off \(.+\)|ended early)\. Start it again to pick up where it left off\.$/);
    expect(await listing()).toEqual(['a.onnx.part']);
    const part = await readFile(join(dir, 'a.onnx.part'));
    expect(part.length).toBeGreaterThan(0);
    expect(part.length).toBeLessThanOrEqual(90_000);
    expect(part.equals(A.subarray(0, part.length))).toBe(true);
    expect(await isInstalled(model, dir)).toBe(false);
    expect(await bytesPresent(model, dir)).toBe(part.length);

    trouble = null;
    asked.length = 0;
    await get();
    expect(asked).toEqual([`a.onnx from ${part.length}`, 'b.onnx', 'tokens.txt']);
    for (const [name, b] of Object.entries(content)) expect(await readFile(join(dir, name))).toEqual(b);
    expect(await isInstalled(model, dir)).toBe(true);
  });

  it('leaves a stopped download as finished files and one partial, with no marker, so it is never taken for the model', async () => {
    trouble = { how: 'hold', file: 'b.onnx', after: 1000 };
    const ac = new AbortController();
    const e = await failure(
      get({
        signal: ac.signal,
        onProgress: (p) => {
          if (p.doneBytes > A.length) ac.abort();
        },
      }),
    );
    expect(e.reason).toBe('stopped');
    expect(e.message).toBe('The speech model download was stopped. Start it again to pick up where it left off.');
    expect(await listing()).toEqual(['a.onnx', 'b.onnx.part']);
    expect(await exists(MARKER)).toBe(false);
    expect(await isInstalled(model, dir)).toBe(false);
    expect(await bytesPresent(model, dir)).toBeLessThan(totalBytes(model));
  });

  it('stops before asking for anything when it was stopped before it began', async () => {
    const e = await failure(get({ signal: AbortSignal.abort() }));
    expect(e.reason).toBe('stopped');
    expect(asked).toEqual([]);
    expect(await listing()).toEqual([]);
  });

  it('does not trust files of the right size and name that have no marker, or a marker for another revision', async () => {
    for (const [name, b] of Object.entries(content)) await writeFile(join(dir, name), b);
    expect(await isInstalled(model, dir)).toBe(false);
    const files = Object.fromEntries(model.files.map((f) => [f.name, f.sha256]));
    const others = [
      '',
      'not json',
      '[]',
      '{}',
      '"a string"',
      '7',
      JSON.stringify({ id: model.id, revision: 'r0', files }),
      JSON.stringify({ id: 'other', revision: model.revision, files }),
      JSON.stringify({ id: model.id, revision: model.revision }),
      JSON.stringify({ id: model.id, revision: model.revision, files: { ...files, 'b.onnx': sha(A) } }),
    ];
    for (const marker of others) {
      await writeFile(join(dir, MARKER), marker);
      expect(await isInstalled(model, dir), marker.slice(0, 40)).toBe(false);
    }
    await writeFile(join(dir, MARKER), JSON.stringify({ id: model.id, revision: model.revision, files }));
    expect(await isInstalled(model, dir)).toBe(true);
  });

  it('reads a marker file that holds only the word null as no marker, instead of failing', async () => {
    for (const [name, b] of Object.entries(content)) await writeFile(join(dir, name), b);
    await writeFile(join(dir, MARKER), 'null');
    expect(await isInstalled(model, dir)).toBe(false);
  });

  it('asks the server for nothing when the model is already here and whole', async () => {
    await get();
    asked.length = 0;
    await get();
    expect(asked).toEqual([]);
    expect(await isInstalled(model, dir)).toBe(true);
  });
});

/** A response body as the download reads it: bytes, a piece at a time. */
async function* chunks(b: Buffer): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < b.length; at += 16_384) yield b.subarray(at, at + 16_384);
}

describe('the only network use in the speech package is the model download', () => {
  it('asks only the pinned Hugging Face address for each file, and sends nothing but the request', async () => {
    // The real repository and revision with small stand-in files, and no test address: the URLs are the ones a real download asks.
    const pinned: SpeechModel = { ...model, repo: PARAKEET_TDT_V2.repo, revision: PARAKEET_TDT_V2.revision };
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fakeFetch = ((url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      const name = decodeURIComponent(new URL(String(url)).pathname.split('/').pop() ?? '');
      return Promise.resolve({ url: String(url), status: 200, body: chunks(content[name]!) });
    }) as unknown as typeof fetch;
    await downloadSpeechModel(pinned, dir, { fetch: fakeFetch, spareBytes: 0 });
    expect(calls.map((c) => c.url)).toEqual(pinned.files.map((f) => `https://huggingface.co/${PARAKEET_TDT_V2.repo}/resolve/${PARAKEET_TDT_V2.revision}/${f.name}`));
    for (const c of calls) {
      expect(Object.keys(c.init ?? {}).sort()).toEqual(['headers', 'redirect', 'signal']);
      expect(c.init?.headers).toEqual({});
      expect(c.init?.redirect).toBe('follow');
    }
    expect(await isInstalled(pinned, dir)).toBe(true);
  });

  it('sends only the byte it stopped at when it picks a file up again', async () => {
    const pinned: SpeechModel = { ...model, repo: PARAKEET_TDT_V2.repo, revision: PARAKEET_TDT_V2.revision };
    await writeFile(join(dir, 'a.onnx.part'), A.subarray(0, 1000));
    const headers: unknown[] = [];
    const fakeFetch = ((url: string, init?: RequestInit) => {
      headers.push(init?.headers);
      const name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
      const from = headers.length === 1 ? 1000 : 0;
      return Promise.resolve({ url, status: from ? 206 : 200, body: chunks(content[name]!.subarray(from)) });
    }) as unknown as typeof fetch;
    await downloadSpeechModel(pinned, dir, { fetch: fakeFetch, spareBytes: 0 });
    expect(headers).toEqual([{ Range: 'bytes=1000-' }, {}, {}]);
  });

  it('pins every file of every model to https on huggingface.co, one revision and one SHA-256, under a plain file name', () => {
    for (const m of SPEECH_MODELS) {
      expect(m.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(new Set(m.files.map((f) => f.name)).size).toBe(m.files.length);
      for (const f of m.files) {
        const u = new URL(fileUrl(m, f));
        expect(u.origin).toBe('https://huggingface.co');
        expect(u.pathname).toBe(`/${m.repo}/resolve/${m.revision}/${f.name}`);
        expect(u.search + u.hash + u.username + u.password).toBe('');
        // A name that could not leave the model's folder, whatever it is joined to.
        expect(f.name).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
        expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(Number.isInteger(f.bytes) && f.bytes > 0).toBe(true);
      }
    }
  });

  it('has no other way out in its source: no network module, and fetch only in the download', async () => {
    const src = join(__dirname, '..', 'src');
    const files = (await readdir(src)).filter((f) => f.endsWith('.ts')).sort();
    expect(files).toEqual(['catalog.ts', 'download.ts', 'index.ts', 'recognizer.ts', 'snap.ts']);
    for (const file of files) {
      const text = await readFile(join(src, file), 'utf8');
      const imports = [...text.matchAll(/\bfrom\s+'([^']+)'/g)].map((m) => m[1]!);
      for (const from of imports) expect(from, `${file} imports ${from}`).toMatch(/^(\.\/\w+|@bungee\/core|node:(crypto|fs|fs\/promises|path))$/);
      expect(text, file).not.toMatch(/\brequire\s*\(|\bimport\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|child_process/);
      if (file !== 'download.ts') expect(text, file).not.toMatch(/\bfetch\b/);
      // The only addresses written down are the model's own, in the catalogue.
      const addresses = text.match(/https?:\/\/[^\s'"`)]+/g) ?? [];
      if (file !== 'catalog.ts') expect(addresses, file).toEqual([]);
      else for (const a of addresses) expect(a).toMatch(/^https:\/\/huggingface\.co\//);
    }
  });
});

// ---------------------------------------------------------------------------
// Speech to text without the network

describe('turning speech into text opens no connection', () => {
  let guard: NetworkGuard;
  let lookups = 0;

  beforeAll(() => {
    guard = installNetworkGuard();
    // The guard watches sockets, UDP and fetch. A name looked up on its own would slip past it, so that is counted too.
    vi.spyOn(dns, 'lookup').mockImplementation((() => void lookups++) as unknown as typeof dns.lookup);
    vi.spyOn(dns.promises, 'lookup').mockImplementation((() => Promise.reject(new Error(`lookup ${++lookups}`))) as unknown as typeof dns.promises.lookup);
  });
  afterAll(() => {
    guard.restore();
    vi.restoreAllMocks();
  });

  it('loads, recognises, corrects and unloads with no socket, no UDP, no fetch and no name lookup', async () => {
    const f = standIn('scrawl down');
    const r = new Recognizer(f.sherpa, PARAKEET_TDT_V2, join(tmpdir(), 'no-such-model'), { idleMs: 10_000 });
    await r.prepare();
    const snapper = new CommandSnapper({ os: 'mac' });
    for (const clip of [speech(0.5), speech(3), speech(MAX_SECONDS), new Float32Array(SAMPLE_RATE)]) {
      expect(nothingSaid(clip)).toBe(clip.every((x) => x === 0));
      const heard = await r.transcribe(clip);
      expect(onlyFiller(heard)).toBe(false);
      expect(resolveSpoken(heard, snapper, 'mac')).toMatchObject({ text: 'scroll down', corrected: true, run: true });
    }
    for (const said of ['um', 'next time', 'tidy up my desktop and then tell me what is on it']) resolveSpoken(said, snapper, 'mac');
    r.unload();
    expect(f.loads()).toBe(1);
    expect(f.fed).toHaveLength(4);
    expect(guard.refused).toEqual([]);
    // Not even this computer was called: nothing was allowed through, because nothing was asked.
    expect(guard.allowed).toEqual([]);
    expect(lookups).toBe(0);
  });

  it('would have been caught: the same guard refuses a request that leaves this computer', async () => {
    await expect(fetch('https://example.invalid/')).rejects.toBeInstanceOf(NetworkRefused);
    expect(guard.refused).toEqual(['https://example.invalid']);
    // A download from the model's real address is refused the same way with the guard on, and says so in plain words.
    const where = await mkdtemp(join(tmpdir(), 'bungee-launch-eve-guarded-'));
    try {
      const pinned: SpeechModel = { ...model, repo: PARAKEET_TDT_V2.repo, revision: PARAKEET_TDT_V2.revision };
      const e = await failure(downloadSpeechModel(pinned, where, { spareBytes: 0 }));
      expect(e.reason).toBe('network');
      expect(e.message).toMatch(/^Bungee couldn't reach the download server \(.*Only this computer is allowed\.\)\. Check the connection and try again\.$/);
      expect(await readdir(where)).toEqual([]);
    } finally {
      await rm(where, { recursive: true, force: true });
    }
    expect(guard.refused).toEqual(['https://example.invalid', 'https://huggingface.co']);
    expect(lookups).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// The real speech library, when this checkout has it. Its model is not here, so nothing is recognised.

const desktop = createRequire(join(repo, 'apps', 'desktop', 'package.json'));
const realLibrary = (() => {
  try {
    desktop.resolve(`sherpa-onnx-${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}/package.json`);
    return desktop.resolve('sherpa-onnx-node');
  } catch {
    return null;
  }
})();

describe.skipIf(!realLibrary)('the real speech library in this checkout', () => {
  it('has no network module in its own JavaScript', async () => {
    const folder = join(realLibrary!, '..');
    const scripts = (await readdir(folder)).filter((f) => f.endsWith('.js'));
    expect(scripts.length).toBeGreaterThan(3);
    for (const file of scripts) {
      const text = await readFile(join(folder, file), 'utf8');
      const required = [...text.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]!.replace(/^node:/, ''));
      for (const name of required) expect(name, `${file} requires ${name}`).not.toMatch(/^(https?|http2|net|tls|dgram|dns|child_process|worker_threads|cluster|undici|ws|axios|node-fetch)(\/|$)/);
      expect(text, file).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource/);
    }
  });

  it('refuses a model that is missing or damaged with an error, and does not take the process down with it', async () => {
    // In a process of its own, so a library that gave up by exiting could not take the tests with it.
    const script = `
      const fs = require('node:fs'), path = require('node:path');
      const [lib, dir] = process.argv.slice(1);
      const at = (f) => path.join(dir, f);
      const config = {
        featConfig: { sampleRate: 16000, featureDim: 80 },
        modelConfig: { transducer: { encoder: at('encoder.int8.onnx'), decoder: at('decoder.int8.onnx'), joiner: at('joiner.int8.onnx') }, tokens: at('tokens.txt'), modelType: 'nemo_transducer', numThreads: 1, provider: 'cpu', debug: 0 },
        decodingMethod: 'greedy_search',
      };
      const attempt = () => require(lib).OfflineRecognizer.createAsync(config).then(() => 'loaded', (e) => 'refused: ' + String(e && e.message).split('\\n')[0]);
      (async () => {
        const missing = await attempt();
        for (const f of ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx']) fs.writeFileSync(at(f), require('node:crypto').randomBytes(4096));
        fs.writeFileSync(at('tokens.txt'), 'a 0\\nb 1\\n');
        const damaged = await attempt();
        console.log(JSON.stringify({ missing, damaged }));
      })();
    `;
    const { stdout } = await run(process.execPath, ['-e', script, realLibrary!, dir], { timeout: 30_000 });
    const said = JSON.parse(stdout.trim().split('\n').at(-1)!) as { missing: string; damaged: string };
    expect(said.missing).toMatch(/^refused: /);
    expect(said.damaged).toMatch(/^refused: /);
  }, 40_000);
});
