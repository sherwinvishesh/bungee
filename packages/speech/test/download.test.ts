import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fileUrl, PARAKEET_TDT_V2, totalBytes, type SpeechModel } from '../src/catalog';
import { bytesPresent, downloadSpeechModel, isInstalled, MARKER, removeSpeechModel, SpeechDownloadError, type DownloadProgress } from '../src/download';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const content: Record<string, Buffer> = { 'a.onnx': randomBytes(300_000), 'b.onnx': randomBytes(40_000), 'tokens.txt': Buffer.from('hello 0\nworld 1\n') };

const model: SpeechModel = {
  ...PARAKEET_TDT_V2,
  id: 'test-model',
  revision: 'r1',
  files: Object.entries(content).map(([name, b]) => ({ name, bytes: b.length, sha256: sha(b) })),
};

/** A small file server on the loopback address that honours Range, unless told not to. */
let server: Server;
let base = '';
let mode: 'normal' | 'ignore-range' | 'corrupt' | 'missing' | 'too-big' | 'slow' = 'normal';
const ranges: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '').slice(1));
    let body = content[name];
    if (!body || mode === 'missing') return void res.writeHead(404).end();
    if (mode === 'corrupt') body = Buffer.from(body.map((x) => x ^ 1));
    if (mode === 'too-big') body = Buffer.concat([body, Buffer.from('extra')]);
    const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
    if (range) ranges.push(`${name}:${range[1]}`);
    if (range && mode !== 'ignore-range') {
      const from = Number(range[1]);
      res.writeHead(206, { 'content-length': body.length - from }).end(body.subarray(from));
      return;
    }
    if (mode === 'slow') {
      res.writeHead(200, { 'content-length': body.length });
      res.write(body.subarray(0, 1000));
      setTimeout(() => res.end(body.subarray(1000)), 2000).unref();
      return;
    }
    res.writeHead(200, { 'content-length': body.length }).end(body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

let dir = '';
beforeEach(async () => {
  mode = 'normal';
  ranges.length = 0;
  dir = await mkdtemp(join(tmpdir(), 'bungee-speech-dl-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const urlFor = (f: { name: string }) => base + encodeURIComponent(f.name);

async function failure(p: Promise<unknown>): Promise<SpeechDownloadError> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(SpeechDownloadError);
  return e as SpeechDownloadError;
}

describe('the model catalog', () => {
  it('pins every file of the default model to a revision and a SHA-256', () => {
    expect(PARAKEET_TDT_V2.revision).toMatch(/^[0-9a-f]{40}$/);
    for (const f of PARAKEET_TDT_V2.files) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(fileUrl(PARAKEET_TDT_V2, PARAKEET_TDT_V2.files[0]!)).toBe(`https://huggingface.co/${PARAKEET_TDT_V2.repo}/resolve/${PARAKEET_TDT_V2.revision}/encoder.int8.onnx`);
    expect(totalBytes(PARAKEET_TDT_V2)).toBeGreaterThan(600_000_000);
    expect(PARAKEET_TDT_V2.licence).toBe('CC BY 4.0');
  });

  it('credits every model in THIRD_PARTY_NOTICES.md exactly as Settings does', async () => {
    const notices = await readFile(join(__dirname, '..', '..', '..', 'THIRD_PARTY_NOTICES.md'), 'utf8');
    for (const m of [PARAKEET_TDT_V2]) {
      expect(notices).toContain(m.credit);
      expect(notices).toContain(m.page);
    }
  });
});

describe('downloading a speech model', () => {
  it('fetches every file, checks it, and marks the folder complete', async () => {
    const seen: DownloadProgress[] = [];
    await downloadSpeechModel(model, dir, { urlFor, onProgress: (p) => seen.push(p), spareBytes: 0 });
    for (const [name, b] of Object.entries(content)) expect(await readFile(join(dir, name))).toEqual(b);
    expect(await isInstalled(model, dir)).toBe(true);
    expect(seen.at(-1)).toEqual({ doneBytes: totalBytes(model), totalBytes: totalBytes(model), fraction: 1 });
    expect(seen.every((p, i) => i === 0 || p.doneBytes >= seen[i - 1]!.doneBytes)).toBe(true);
    if (process.platform !== 'win32') expect((await stat(join(dir, MARKER))).mode & 0o777).toBe(0o600);
  });

  it('picks up a partial file where it stopped', async () => {
    await writeFile(join(dir, 'a.onnx.part'), content['a.onnx']!.subarray(0, 120_000));
    expect(await bytesPresent(model, dir)).toBe(120_000);
    await downloadSpeechModel(model, dir, { urlFor, spareBytes: 0 });
    expect(ranges).toEqual(['a.onnx:120000']);
    expect(await isInstalled(model, dir)).toBe(true);
  });

  it('starts a file again when the server ignores the range', async () => {
    mode = 'ignore-range';
    await writeFile(join(dir, 'a.onnx.part'), content['a.onnx']!.subarray(0, 50_000));
    await downloadSpeechModel(model, dir, { urlFor, spareBytes: 0 });
    expect(await readFile(join(dir, 'a.onnx'))).toEqual(content['a.onnx']);
  });

  it('re-checks a finished file left by an earlier run instead of trusting it', async () => {
    await writeFile(join(dir, 'b.onnx'), Buffer.alloc(content['b.onnx']!.length, 7));
    await downloadSpeechModel(model, dir, { urlFor, spareBytes: 0 });
    expect(await readFile(join(dir, 'b.onnx'))).toEqual(content['b.onnx']);
  });

  it('deletes a file that fails its checksum and is not installed', async () => {
    mode = 'corrupt';
    const e = await failure(downloadSpeechModel(model, dir, { urlFor, spareBytes: 0 }));
    expect(e.reason).toBe('checksum');
    expect(e.message).toMatch(/didn't match the checksum/);
    await expect(stat(join(dir, 'a.onnx.part'))).rejects.toThrow();
    expect(await isInstalled(model, dir)).toBe(false);
  });

  it('stops a file that is bigger than it should be', async () => {
    mode = 'too-big';
    expect((await failure(downloadSpeechModel(model, dir, { urlFor, spareBytes: 0 }))).reason).toBe('checksum');
    expect(await bytesPresent(model, dir)).toBe(0);
  });

  it('says so in plain words when the server has no such file', async () => {
    mode = 'missing';
    const e = await failure(downloadSpeechModel(model, dir, { urlFor, spareBytes: 0 }));
    expect(e.reason).toBe('network');
    expect(e.message).toMatch(/answered 404/);
  });

  it('refuses to start without room to spare on the disk', async () => {
    const e = await failure(downloadSpeechModel(model, dir, { urlFor, spareBytes: Number.MAX_SAFE_INTEGER }));
    expect(e.reason).toBe('disk');
    expect(e.message).toMatch(/Free some space/);
  });

  it('stops when asked, and the next run finishes the job', async () => {
    mode = 'slow';
    const ac = new AbortController();
    const run = downloadSpeechModel(model, dir, {
      urlFor,
      spareBytes: 0,
      signal: ac.signal,
      onProgress: (p) => {
        if (p.doneBytes > 0) ac.abort();
      },
    });
    expect((await failure(run)).reason).toBe('stopped');
    expect(await isInstalled(model, dir)).toBe(false);
    mode = 'normal';
    await downloadSpeechModel(model, dir, { urlFor, spareBytes: 0 });
    expect(await isInstalled(model, dir)).toBe(true);
  });

  it('will not follow the real model address to anything but https', async () => {
    const fakeFetch = (() => Promise.resolve({ url: 'http://example.invalid/x', status: 200, body: null })) as unknown as typeof fetch;
    const e = await failure(downloadSpeechModel(model, dir, { fetch: fakeFetch, spareBytes: 0 }));
    expect(e.message).toMatch(/not secure/);
  });

  it('notices when an installed file has changed size, and removes the model cleanly', async () => {
    await downloadSpeechModel(model, dir, { urlFor, spareBytes: 0 });
    await writeFile(join(dir, 'other.txt'), 'keep me');
    await writeFile(join(dir, 'tokens.txt'), 'short');
    expect(await isInstalled(model, dir)).toBe(false);
    await removeSpeechModel(model, dir);
    expect(await bytesPresent(model, dir)).toBe(0);
    expect(await readFile(join(dir, 'other.txt'), 'utf8')).toBe('keep me');
  });
});
