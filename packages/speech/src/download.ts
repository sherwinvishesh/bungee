// Downloads a speech model's files into a folder, checks each against its
// pinned SHA-256, and records that the folder is complete. A stopped download
// picks up where it left off. Nothing is used until every file has passed.

import { createHash, type Hash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileUrl, totalBytes, type SpeechModel, type SpeechModelFile } from './catalog';

/** Written last, so a folder holding it is complete and checked. */
export const MARKER = 'bungee-speech-model.json';

export interface DownloadProgress {
  doneBytes: number;
  totalBytes: number;
  fraction: number;
}

export interface DownloadOptions {
  fetch?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (p: DownloadProgress) => void;
  /** Free space to leave on the disk after the download. Default 1 GB. */
  spareBytes?: number;
  /** Only for tests: where the files come from instead of the model's pinned address. */
  urlFor?: (f: SpeechModelFile) => string;
}

export type DownloadFailure = 'disk' | 'network' | 'checksum' | 'stopped';

export class SpeechDownloadError extends Error {
  constructor(
    readonly reason: DownloadFailure,
    message: string,
  ) {
    super(message);
    this.name = 'SpeechDownloadError';
  }
}

interface Marker {
  id: string;
  revision: string;
  files: Record<string, string>;
}

/** True when the folder holds this model, checked when it was downloaded, with every file still the right size. */
export async function isInstalled(m: SpeechModel, dir: string): Promise<boolean> {
  let marker: Marker | null;
  try {
    marker = JSON.parse(await readFile(join(dir, MARKER), 'utf8')) as Marker | null;
  } catch {
    return false;
  }
  if (!marker || typeof marker !== 'object' || marker.id !== m.id || marker.revision !== m.revision) return false;
  for (const f of m.files) {
    if (marker.files?.[f.name] !== f.sha256) return false;
    const s = await stat(join(dir, f.name)).catch(() => null);
    if (!s || s.size !== f.bytes) return false;
  }
  return true;
}

/** Bytes already on disk toward this model, finished or partial. */
export async function bytesPresent(m: SpeechModel, dir: string): Promise<number> {
  let n = 0;
  for (const f of m.files) {
    const whole = await stat(join(dir, f.name)).catch(() => null);
    if (whole?.size === f.bytes) {
      n += f.bytes;
      continue;
    }
    const part = await stat(join(dir, `${f.name}.part`)).catch(() => null);
    if (part) n += Math.min(part.size, f.bytes);
  }
  return n;
}

/** Removes the model's files (finished and partial) and the marker. Leaves anything else in the folder. */
export async function removeSpeechModel(m: SpeechModel, dir: string): Promise<void> {
  await rm(join(dir, MARKER), { force: true });
  for (const f of m.files) {
    await rm(join(dir, f.name), { force: true });
    await rm(join(dir, `${f.name}.part`), { force: true });
  }
}

const stopped = () => new SpeechDownloadError('stopped', 'The speech model download was stopped. Start it again to pick up where it left off.');
const gb = (b: number) => (b / 1024 ** 3).toFixed(1);

async function hashInto(h: Hash, path: string, signal?: AbortSignal): Promise<void> {
  for await (const chunk of createReadStream(path)) {
    if (signal?.aborted) throw stopped();
    h.update(chunk as Buffer);
  }
}

export async function downloadSpeechModel(m: SpeechModel, dir: string, o: DownloadOptions = {}): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await rm(join(dir, MARKER), { force: true });

  const total = totalBytes(m);
  let done = await bytesPresent(m, dir);
  const free = await statfs(dir).then((s) => s.bavail * s.bsize).catch(() => Number.POSITIVE_INFINITY);
  const spare = o.spareBytes ?? 1024 ** 3;
  if (free < total - done + spare) {
    throw new SpeechDownloadError('disk', `The speech model needs ${gb(total - done)} GB more and Bungee leaves ${gb(spare)} GB free, but only ${gb(free)} GB is free. Free some space and try again.`);
  }
  const report = () => o.onProgress?.({ doneBytes: done, totalBytes: total, fraction: total ? done / total : 1 });
  report();

  for (const f of m.files) {
    if (o.signal?.aborted) throw stopped();
    const target = join(dir, f.name);
    const whole = await stat(target).catch(() => null);
    if (whole) {
      if (whole.size === f.bytes) {
        // Left by a run that stopped before the marker was written: check it rather than trust it.
        const h = createHash('sha256');
        await hashInto(h, target, o.signal);
        if (h.digest('hex') === f.sha256) continue;
        done -= f.bytes;
      }
      await rm(target, { force: true });
      // Any partial copy beside it wasn't counted, so start this file clean.
      await rm(`${target}.part`, { force: true });
    }
    await fetchFile(o.urlFor ? o.urlFor(f) : fileUrl(m, f), f, `${target}.part`, o, (n) => {
      done += n;
      report();
    });
    await rename(`${target}.part`, target);
  }

  const marker: Marker = { id: m.id, revision: m.revision, files: Object.fromEntries(m.files.map((f) => [f.name, f.sha256])) };
  await writeFile(join(dir, MARKER), JSON.stringify(marker, null, 2), { mode: 0o600 });
  report();
}

/** Fetches one file into `part`, resuming a partial one, and checks its SHA-256. */
async function fetchFile(url: string, f: SpeechModelFile, part: string, o: DownloadOptions, onBytes: (n: number) => void): Promise<void> {
  const doFetch = o.fetch ?? fetch;
  const h = createHash('sha256');
  let have = (await stat(part).catch(() => null))?.size ?? 0;
  if (have > f.bytes) {
    await rm(part, { force: true });
    onBytes(-f.bytes);
    have = 0;
  }
  if (have > 0) await hashInto(h, part, o.signal);

  if (have < f.bytes) {
    let res: Response;
    try {
      res = await doFetch(url, { signal: o.signal, redirect: 'follow', headers: have > 0 ? { Range: `bytes=${have}-` } : {} });
    } catch (e) {
      if (o.signal?.aborted) throw stopped();
      throw new SpeechDownloadError('network', `Bungee couldn't reach the download server (${e instanceof Error ? e.message : String(e)}). Check the connection and try again.`);
    }
    if (!res.url.startsWith('https://') && !o.urlFor) {
      throw new SpeechDownloadError('network', 'The download server sent Bungee to an address that is not secure, so it stopped.');
    }
    if (have > 0 && res.status === 200) {
      // The server ignored the range: start this file again.
      await rm(part, { force: true });
      onBytes(-have);
      return fetchFileFresh(res, f, part, o, onBytes);
    }
    if (res.status !== 200 && res.status !== 206) {
      await res.body?.cancel().catch(() => undefined);
      throw new SpeechDownloadError('network', `The download server answered ${res.status} for ${f.name}. Try again later.`);
    }
    await writeBody(res, part, h, have, f, o, onBytes);
  }

  if (h.digest('hex') !== f.sha256) {
    await rm(part, { force: true });
    onBytes(-f.bytes);
    throw new SpeechDownloadError('checksum', `${f.name} didn't match the checksum Bungee expects, so Bungee deleted it. Try the download again.`);
  }
}

async function fetchFileFresh(res: Response, f: SpeechModelFile, part: string, o: DownloadOptions, onBytes: (n: number) => void): Promise<void> {
  const h = createHash('sha256');
  await writeBody(res, part, h, 0, f, o, onBytes);
  if (h.digest('hex') !== f.sha256) {
    await rm(part, { force: true });
    onBytes(-f.bytes);
    throw new SpeechDownloadError('checksum', `${f.name} didn't match the checksum Bungee expects, so Bungee deleted it. Try the download again.`);
  }
}

async function writeBody(res: Response, part: string, h: Hash, have: number, f: SpeechModelFile, o: DownloadOptions, onBytes: (n: number) => void): Promise<void> {
  if (!res.body) throw new SpeechDownloadError('network', `The download server sent nothing for ${f.name}. Try again.`);
  const fh = await open(part, have > 0 ? 'a' : 'w', 0o600);
  let size = have;
  let tooBig = false;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      if (o.signal?.aborted) throw stopped();
      if (size + chunk.byteLength > f.bytes) {
        tooBig = true;
        throw new SpeechDownloadError('checksum', `${f.name} is bigger than expected, so Bungee deleted it. Try the download again.`);
      }
      size += chunk.byteLength;
      h.update(chunk);
      await fh.write(chunk);
      onBytes(chunk.byteLength);
    }
  } catch (e) {
    if (e instanceof SpeechDownloadError) throw e;
    if (o.signal?.aborted) throw stopped();
    throw new SpeechDownloadError('network', `The download of ${f.name} broke off (${e instanceof Error ? e.message : String(e)}). Start it again to pick up where it left off.`);
  } finally {
    await fh.close();
    if (tooBig) {
      await rm(part, { force: true });
      onBytes(-size);
    }
  }
  if (size !== f.bytes) throw new SpeechDownloadError('network', `The download of ${f.name} ended early. Start it again to pick up where it left off.`);
}
