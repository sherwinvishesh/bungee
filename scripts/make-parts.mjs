// Takes a finished Bungee app apart into what the npm package holds for one system: Bungee's own
// files, small patches to Electron's, and a recipe that says where each file comes from and what its
// SHA-256 is. packages/cli/src/parts.ts puts the app together again. scripts/package.mjs calls this
// with the app it has just built and signed.
//
// Then it does what an install does, with the same code, and compares every file with the app it
// started from, so a recipe that is wrong never leaves this computer.

import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants } from 'node:zlib';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sha = (b, kind = 'sha256', as = 'hex') => createHash(kind).update(b).digest(as);
const fetched = join(root, 'build', 'fetched');

/** The launcher's own code for reading archives and applying patches, so both sides are the same. */
async function launcherParts() {
  const out = join(root, 'build', 'parts.cjs');
  await build({ entryPoints: [join(root, 'packages', 'cli', 'src', 'parts.ts')], outfile: out, bundle: true, platform: 'node', format: 'cjs', target: 'node22', logLevel: 'warning' });
  const require = createRequire(import.meta.url);
  delete require.cache[out];
  return require(out);
}

/** Electron's own build for a system: its address, and a copy checked against Electron's list of checksums. */
async function electronSource(version, os, arch) {
  const name = `electron-v${version}-${os}-${arch}.zip`;
  const want = JSON.parse(readFileSync(join(root, 'node_modules', 'electron', 'checksums.json'), 'utf8'))[name];
  if (!want) throw new Error(`Electron ${version} lists no ${name}.`);
  const url = `https://github.com/electron/electron/releases/download/v${version}/${name}`;
  const file = await fetchOnce(url, name, (b) => sha(b) === want);
  return { what: `Electron ${version}`, url, file, kind: 'zip' };
}

/** The speech library's package for a system, checked against package-lock.json. */
async function speechSource(os, arch) {
  const name = `sherpa-onnx-${os === 'win32' ? 'win' : os}-${arch}`;
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).packages[`node_modules/${name}`];
  if (!lock?.resolved?.startsWith('https://registry.npmjs.org/') || !lock.integrity?.startsWith('sha512-')) throw new Error(`${name} is not in package-lock.json.`);
  const file = await fetchOnce(lock.resolved, basename(lock.resolved), (b) => `sha512-${sha(b, 'sha512', 'base64')}` === lock.integrity);
  return { what: `the speech library (sherpa-onnx ${lock.version})`, url: lock.resolved, file, kind: 'tgz' };
}

async function fetchOnce(url, name, right) {
  mkdirSync(fetched, { recursive: true });
  const file = join(fetched, name);
  if (existsSync(file) && right(readFileSync(file))) return file;
  console.log(`  fetching ${name}`);
  const res = await fetch(url, { signal: AbortSignal.timeout(15 * 60_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}.`);
  const body = Buffer.from(await res.arrayBuffer());
  if (!right(body)) throw new Error(`${name} does not match its checksum.`);
  writeFileSync(file, body);
  return file;
}

/** What Electron calls a file that electron-builder renamed. */
function electronName(path, os) {
  if (os === 'darwin') return path.replace(/^Bungee\.app/, 'Electron.app').replaceAll('Bungee Helper', 'Electron Helper').replace(/MacOS\/Bungee$/, 'MacOS/Electron');
  if (os === 'win32') return path === 'Bungee.exe' ? 'electron.exe' : path;
  return path === 'bungee' ? 'electron' : path;
}

const BLOCK = 64;

/**
 * The steps that turn `old` into `now`; see applyPatch in packages/cli/src/parts.ts. Most of a file
 * is where it was, so the search for a block that moved only starts where the two stop agreeing.
 */
function makePatch(old, now, mark) {
  const out = [mark];
  const number = (n) => {
    const b = [];
    for (; n >= 128; n = Math.floor(n / 128)) b.push((n % 128) | 128);
    b.push(n);
    out.push(Buffer.from(b));
  };
  let table = null;
  const hashAt = (b, i) => {
    let h = 0;
    for (let k = 0; k < BLOCK; k += 4) h = Math.imul(h ^ b.readInt32LE(i + k), 0x9e3779b1) ^ (h >>> 15);
    return (h ^ (h >>> 13)) & 0x7fffff;
  };
  const moved = (i) => {
    if (i + BLOCK > now.length) return -1;
    if (!table) {
      table = new Int32Array(0x800000).fill(-1);
      for (let k = old.length - (old.length % BLOCK) - BLOCK; k >= 0; k -= BLOCK) table[hashAt(old, k)] = k;
    }
    const k = table[hashAt(now, i)];
    return k >= 0 && old.compare(now, i, i + BLOCK, k, k + BLOCK) === 0 ? k : -1;
  };
  const same = (a, b) => {
    let n = 0;
    while (a + n + 4096 <= old.length && b + n + 4096 <= now.length && old.compare(now, b + n, b + n + 4096, a + n, a + n + 4096) === 0) n += 4096;
    while (a + n < old.length && b + n < now.length && old[a + n] === now[b + n]) n++;
    return n;
  };
  let end = 0; // where the last copy ended in the old file
  let shift = 0; // how far the old file is ahead of the new one
  for (let i = 0; i < now.length; ) {
    const from = i + shift;
    const copy = from >= 0 && from < old.length ? same(from, i) : 0;
    const start = copy ? from : end;
    i += copy;
    // New bytes, up to where the files agree again: in step for a while, or at a block found elsewhere.
    const added = i;
    for (; i < now.length; i++) {
      const at = i + shift;
      if (at >= 0 && at + 12 <= old.length && i + 12 <= now.length && old.compare(now, i, i + 12, at, at + 12) === 0) break;
      const k = moved(i);
      if (k >= 0) {
        shift = k - i;
        break;
      }
    }
    number(copy);
    const jump = start - end;
    number(jump < 0 ? -jump * 2 - 1 : jump * 2);
    number(i - added);
    out.push(now.subarray(added, i));
    end = start + copy;
  }
  return brotliCompressSync(Buffer.concat(out), { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_LGWIN]: 22 } });
}

function walk(dir, at = '') {
  return readdirSync(join(dir, at), { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((e) => (e.isDirectory() ? walk(dir, at ? `${at}/${e.name}` : e.name) : [at ? `${at}/${e.name}` : e.name]));
}

/**
 * @param {{ app: string, os: 'darwin' | 'linux' | 'win32', arch: 'arm64' | 'x64', version: string, electron: string, dest: string }} o
 *   app: the folder that holds the app's files (on macOS, the folder that holds Bungee.app)
 */
export async function makeParts(o) {
  const { openZip, openTgz, assemble, parseRecipe, RECIPE, PATCH_MARK } = await launcherParts();
  const sources = [await electronSource(o.electron, o.os, o.arch), await speechSource(o.os, o.arch)];
  const archives = sources.map((s) => (s.kind === 'zip' ? openZip(s.file) : openTgz(s.file)));
  const dir = join(o.dest, `${o.os}-${o.arch}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  // Every file of both downloads by what is in it, so one that was only moved is found too.
  const known = new Map();
  archives.forEach((a, i) => {
    for (const n of a.names) if (!n.endsWith('/')) known.set(sha(a.read(n)), [i, n]);
  });
  const entries = [];
  let own = 0;
  let patches = 0;
  for (const path of walk(o.app)) {
    const file = join(o.app, path);
    const st = lstatSync(file);
    if (st.isSymbolicLink()) {
      entries.push({ path, link: readlinkSync(file) });
      continue;
    }
    const now = readFileSync(file);
    const e = { path, sha256: sha(now), ...(o.os !== 'win32' && st.mode & 0o111 ? { run: true } : {}) };
    const as = known.get(e.sha256);
    const speech = /(?:^|\/)speech\/node_modules\/sherpa-onnx-(?:darwin|linux|win)-[^/]+\/(.+)$/.exec(path)?.[1];
    const old = speech ? [1, `package/${speech}`] : [0, electronName(path, o.os)];
    if (as) e.from = as;
    else if (now.length > 32 * 1024 && archives[old[0]].names.includes(old[1])) {
      const p = makePatch(archives[old[0]].read(old[1]), now, PATCH_MARK);
      e.from = old;
      e.patch = `patches/${++patches}.patch`;
      mkdirSync(join(dir, 'patches'), { recursive: true });
      writeFileSync(join(dir, e.patch), p);
    } else {
      // npm leaves folders called node_modules out of a package.
      e.own = `files/${path.replaceAll('node_modules', 'modules')}`;
      own++;
      mkdirSync(dirname(join(dir, e.own)), { recursive: true });
      cpSync(file, join(dir, e.own));
    }
    entries.push(e);
  }
  for (const a of archives) a.close();
  const recipe = { version: o.version, os: o.os, arch: o.arch, sources: sources.map((s) => ({ what: s.what, url: s.url, sha256: sha(readFileSync(s.file)), size: statSync(s.file).size, kind: s.kind })), entries };
  parseRecipe(recipe);
  writeFileSync(join(dir, RECIPE), JSON.stringify(recipe, null, 1) + '\n');

  // Together again, the way an install does it, and compared with the app this started from.
  const tmp = mkdtempSync(join(tmpdir(), 'bungee-parts-'));
  try {
    assemble(recipe, dir, sources.map((s) => s.file), tmp);
    const [a, b] = [walk(o.app), walk(tmp)];
    if (a.join('\n') !== b.join('\n')) throw new Error('The app put together from its parts does not have the same files.');
    for (const p of a) {
      const [x, y] = [join(o.app, p), join(tmp, p)];
      const [m, n] = [lstatSync(x), lstatSync(y)];
      if (m.isSymbolicLink() !== n.isSymbolicLink() || (m.isSymbolicLink() ? readlinkSync(x) !== readlinkSync(y) : !readFileSync(x).equals(readFileSync(y)))) throw new Error(`${p} is not the same once it is put together from its parts.`);
      if (o.os !== 'win32' && !m.isSymbolicLink() && !(m.mode & 0o111) !== !(n.mode & 0o111)) throw new Error(`${p} is marked as a program in one and not in the other.`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const bytes = walk(dir).reduce((n, p) => n + statSync(join(dir, p)).size, 0);
  const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
  console.log(`• Parts for ${o.os}-${o.arch}: ${mb(bytes)} (${own} files of Bungee's own, ${patches} patches, ${entries.length - own - patches} files as published); ${mb(recipe.sources.reduce((n, s) => n + s.size, 0))} to download. Put together again, it is the same app.`);
  return dir;
}

// By hand, for an app that is there already:
//   node scripts/make-parts.mjs <folder with the app> <os> <arch> <dest>
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [app, os, arch, dest] = process.argv.slice(2);
  if (!app || !os || !arch || !dest) {
    console.error('Usage: node scripts/make-parts.mjs <folder with the app> <darwin|linux|win32> <arm64|x64> <dest>');
    process.exit(2);
  }
  await makeParts({
    app: resolve(app),
    os,
    arch,
    dest: resolve(dest),
    version: JSON.parse(readFileSync(join(root, 'apps', 'desktop', 'package.json'), 'utf8')).version,
    electron: JSON.parse(readFileSync(join(root, 'node_modules', 'electron', 'package.json'), 'utf8')).version,
  });
}
