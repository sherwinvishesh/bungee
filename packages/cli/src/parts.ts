// Puts the Bungee app together from its parts.
//
// The npm package holds everything that is Bungee's own, for every system: the app's code, its
// helper for the desktop, icons, signatures. It does not hold Electron (the window toolkit, 100 MB
// and more) or the speech library, which other projects publish. An install downloads those two from
// where their makers publish them, checks them against the SHA-256 in the package, and writes the app
// file by file from a recipe. A file that differs a little from Electron's own (its signature, its
// name, its icon) is Electron's file with a small patch.
//
// The recipe has the SHA-256 of every file, so the app is byte for byte the one that was built and
// signed, or it is not installed. scripts/make-parts.mjs writes the recipe.

import { createHash } from 'node:crypto';
import { chmodSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, symlinkSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { brotliDecompressSync, gunzipSync, inflateRawSync } from 'node:zlib';

/** One download: somebody else's published file. */
export interface Source {
  /** What it is, in words: "Electron 45.8.2". */
  what: string;
  url: string;
  sha256: string;
  size: number;
  kind: 'zip' | 'tgz';
}

export type Entry =
  | { path: string; link: string }
  | {
      path: string;
      sha256: string;
      /** A program, or something else that must be marked as one. */
      run?: true;
      /** The file in this package, in the recipe's folder. */
      own?: string;
      /** The file inside a source, by the source's number. */
      from?: [source: number, name: string];
      /** What turns that file into this one, in the recipe's folder. */
      patch?: string;
    };

export interface Recipe {
  /** The app's version. */
  version: string;
  os: 'darwin' | 'linux' | 'win32';
  arch: 'arm64' | 'x64';
  sources: Source[];
  entries: Entry[];
}

export const RECIPE = 'recipe.json';

export class PartsError extends Error {}

const bad = (why: string): never => {
  throw new PartsError(why);
};

/** A plain relative path: nothing that could land outside the app. */
const plainPath = (p: unknown): p is string =>
  typeof p === 'string' && p.length > 0 && p.length < 400 && !p.includes('\\') && !p.includes('\0') && !/^[a-z]:/i.test(p) && p.split('/').every((x) => x !== '' && x !== '.' && x !== '..');

/** Where a link leads, from its own folder, must still be inside the app. */
function linkStays(path: string, to: string): boolean {
  if (!to || to.startsWith('/') || to.includes('\\') || to.includes('\0')) return false;
  let depth = path.split('/').length - 1;
  for (const part of to.split('/')) {
    if (part === '..') depth--;
    else if (part !== '.' && part !== '') depth++;
    if (depth < 0) return false;
  }
  return true;
}

/** Reads a recipe strictly. It is part of the package, so anything odd means a damaged package. */
export function parseRecipe(raw: unknown): Recipe {
  const r = (raw ?? {}) as Partial<Recipe>;
  const sha = (x: unknown) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
  if (typeof r.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(r.version)) return bad('its version is odd');
  if (!['darwin', 'linux', 'win32'].includes(r.os as string) || !['arm64', 'x64'].includes(r.arch as string)) return bad('its system is odd');
  if (!Array.isArray(r.sources) || r.sources.length === 0 || r.sources.length > 8) return bad('its downloads are missing');
  for (const s of r.sources) {
    if (typeof s?.what !== 'string' || !/^https:\/\/[^\s]+$/.test(s.url ?? '') || !sha(s.sha256) || !Number.isInteger(s.size) || s.size <= 0 || (s.kind !== 'zip' && s.kind !== 'tgz')) return bad('a download in it is odd');
  }
  if (!Array.isArray(r.entries) || r.entries.length === 0 || r.entries.length > 20_000) return bad('its list of files is missing');
  const seen = new Set<string>();
  const links: string[] = [];
  for (const e of r.entries) {
    if (!plainPath(e?.path) || seen.has(e.path)) return bad('a path in it is odd');
    seen.add(e.path);
    if ('link' in e) {
      if (typeof e.link !== 'string' || !linkStays(e.path, e.link)) return bad('a link in it is odd');
      links.push(`${e.path}/`);
      continue;
    }
    if (!sha(e.sha256)) return bad('a file in it has no checksum');
    if (e.own !== undefined ? !plainPath(e.own) || e.from !== undefined || e.patch !== undefined : !Array.isArray(e.from) || !r.sources[e.from[0]] || typeof e.from[1] !== 'string') return bad('a file in it comes from nowhere');
    if (e.patch !== undefined && !plainPath(e.patch)) return bad('a patch in it is odd');
  }
  // A file written through a link would land where the link leads.
  if (links.some((l) => r.entries!.some((e) => e.path.startsWith(l)))) return bad('a file in it lies behind a link');
  return r as Recipe;
}

// ---- The two kinds of archive, read without any other program ----

type Reader = (name: string) => Buffer;

/** Reads a zip by its own list of contents. The files here are all well under 4 GB. */
export function openZip(path: string): { read: Reader; names: string[]; close(): void } {
  const fd = openSync(path, 'r');
  const size = fstatSync(fd).size;
  const at = (from: number, length: number): Buffer => {
    const b = Buffer.alloc(length);
    for (let done = 0; done < length; ) {
      const n = readSync(fd, b, done, length - done, from + done);
      if (n === 0) return bad('the download ends too early');
      done += n;
    }
    return b;
  };
  try {
    const tail = at(Math.max(0, size - 65_557), Math.min(size, 65_557));
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (end < 0) return bad('the download is not a zip file');
    const list = at(tail.readUInt32LE(end + 16), tail.readUInt32LE(end + 12));
    const files = new Map<string, { method: number; packed: number; size: number; offset: number }>();
    for (let i = 0; i + 46 <= list.length && list.readUInt32LE(i) === 0x02014b50; ) {
      const [n, x, c] = [list.readUInt16LE(i + 28), list.readUInt16LE(i + 30), list.readUInt16LE(i + 32)];
      files.set(list.toString('utf8', i + 46, i + 46 + n), { method: list.readUInt16LE(i + 10), packed: list.readUInt32LE(i + 20), size: list.readUInt32LE(i + 24), offset: list.readUInt32LE(i + 42) });
      i += 46 + n + x + c;
    }
    const read: Reader = (name) => {
      const f = files.get(name);
      if (!f) return bad(`the download has no ${name}`);
      const head = at(f.offset, 30);
      const data = at(f.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), f.packed);
      return f.method === 0 ? data : inflateRawSync(data, { maxOutputLength: f.size + 1 });
    };
    return { read, names: [...files.keys()], close: () => closeSync(fd) };
  } catch (e) {
    closeSync(fd);
    throw e;
  }
}

/** Reads an npm package's files. */
export function openTgz(path: string): { read: Reader; names: string[]; close(): void } {
  const tar = gunzipSync(readFileSync(path));
  const files = new Map<string, Buffer>();
  const words = (from: number, length: number) => tar.toString('utf8', from, from + length).replace(/\0.*$/s, '');
  let long: string | null = null;
  for (let i = 0; i + 512 <= tar.length && tar[i] !== 0; ) {
    const size = Number.parseInt(words(i + 124, 12).trim() || '0', 8);
    if (!Number.isInteger(size)) return bad('the download is not a package');
    const type = String.fromCharCode(tar[i + 156]!);
    const body = tar.subarray(i + 512, i + 512 + size);
    if (type === 'x') long = /(?:^|\n)\d+ path=([^\n]+)\n/.exec(body.toString('utf8'))?.[1] ?? null;
    else {
      const folder = words(i + 257, 5) === 'ustar' ? words(i + 345, 155) : '';
      if (type === '0' || type === '\0') files.set(long ?? (folder ? `${folder}/` : '') + words(i, 100), body);
      long = null;
    }
    i += 512 + Math.ceil(size / 512) * 512;
  }
  return { read: (name) => files.get(name) ?? bad(`the download has no ${name}`), names: [...files.keys()], close: () => undefined };
}

// ---- Patches ----

/** Before the steps of a patch: which kind of patch it is. */
export const PATCH_MARK = Buffer.from('BGP1');

/**
 * Applies a patch: a list of steps, each "copy this many bytes of the old file from here" and then
 * "add these new bytes". Numbers are seven bits a byte, lowest first. The place to copy from is
 * counted from where the last copy ended, with the sign in the lowest bit.
 */
export function applyPatch(old: Buffer, patch: Buffer, write: (b: Buffer) => void): void {
  const p = brotliDecompressSync(patch);
  if (!p.subarray(0, 4).equals(PATCH_MARK)) return bad('a patch in it is odd');
  let i = 4;
  const number = (): number => {
    let n = 0;
    for (let scale = 1; ; scale *= 128) {
      const b = p[i++];
      if (b === undefined || scale > 2 ** 42) return bad('a patch in it is cut short');
      n += (b & 127) * scale;
      if (b < 128) return n;
    }
  };
  let from = 0;
  while (i < p.length) {
    const copy = number();
    const jump = number();
    from += jump % 2 ? -(jump + 1) / 2 : jump / 2;
    const add = number();
    if (from < 0 || from + copy > old.length || i + add > p.length) return bad('a patch in it does not fit');
    if (copy) write(old.subarray(from, from + copy));
    from += copy;
    if (add) write(p.subarray(i, i + add));
    i += add;
  }
}

// ---- Putting it together ----

/** The recipe for a system, in a folder of parts, or null when there is none for it. */
export function recipeFor(parts: string, os: string, arch: string): { recipe: Recipe; dir: string } | null {
  const dir = join(parts, `${os}-${arch}`);
  if (!existsSync(join(dir, RECIPE))) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dir, RECIPE), 'utf8'));
  } catch {
    return bad('the list of its parts can’t be read');
  }
  return { recipe: parseRecipe(raw), dir };
}

/**
 * Writes the app into `out`, which is new and empty. `downloads` are the sources' files, checked
 * already, in the recipe's order. Every file is checked as it is written.
 */
export function assemble(recipe: Recipe, dir: string, downloads: string[], out: string, progress?: (done: number, total: number) => void): void {
  const open = recipe.sources.map((s, i) => (s.kind === 'zip' ? openZip(downloads[i]!) : openTgz(downloads[i]!)));
  try {
    let done = 0;
    for (const e of recipe.entries) {
      const to = join(out, ...e.path.split('/'));
      mkdirSync(dirname(to), { recursive: true });
      if ('link' in e) symlinkSync(e.link, to);
      else {
        const hash = createHash('sha256');
        // 'wx': two entries may never write to one place, whatever the disk thinks of capitals.
        const fd = openSync(to, 'wx', 0o644);
        const write = (b: Buffer) => {
          hash.update(b);
          for (let n = 0; n < b.length; ) n += writeSync(fd, b, n);
        };
        try {
          if (e.own !== undefined) write(readFileSync(join(dir, ...e.own.split('/'))));
          else {
            const old = open[e.from![0]]!.read(e.from![1]);
            if (e.patch === undefined) write(old);
            else applyPatch(old, readFileSync(join(dir, ...e.patch.split('/'))), write);
          }
        } finally {
          closeSync(fd);
        }
        if (hash.digest('hex') !== e.sha256) return bad(`${e.path} did not come out as it should`);
        if (e.run) chmodSync(to, 0o755);
      }
      progress?.(++done, recipe.entries.length);
    }
  } finally {
    for (const o of open) o.close();
  }
}
