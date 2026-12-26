#!/usr/bin/env node
// The check a build has to pass before it is released:
//
//   1. the packed npm tarball installs with the network off and no scripts,
//   2. its bungee --version and bungee doctor work,
//   3. bungee install fetches the real Mac build from a release server on this
//      computer, checks it and installs it into a throwaway folder,
//   4. the same build with one byte changed is refused and nothing is installed,
//   5. a launcher packed with a release address installs from it with no options,
//   6. nothing made for tests is inside the build: not the door the test runner uses,
//      the recorder, the code that answers approvals, nor the practice apps,
//   7. that launcher refuses its own release once the app and the list are swapped.
//
//   node scripts/check-release.mjs
//
// Needs release/Bungee-<version>-mac-<arch>.zip (node scripts/package.mjs) and
// release/bungee-irci-<version>.tgz (node scripts/pack-npm.mjs). Writes
// test-results/release-check.json. Leaves nothing behind outside the project.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const release = join(root, 'release');
const version = JSON.parse(readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8')).version;
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
const zipName = `Bungee-${version}-mac-${arch}.zip`;
const tarball = join(release, `bungee-irci-${version}.tgz`);
const results = [];
const ok = (name, pass, detail) => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`);
};

if (process.platform !== 'darwin') {
  console.error('This check installs the Mac build, so it runs on macOS. The Windows and Linux builds are not in a release yet.');
  process.exit(2);
}
for (const p of [join(release, zipName), tarball]) {
  if (!existsSync(p)) {
    console.error(`Missing ${p}. Run node scripts/package.mjs and node scripts/pack-npm.mjs first.`);
    process.exit(2);
  }
}
execFileSync(process.execPath, [join(root, 'scripts', 'release-manifest.mjs'), release], { stdio: 'ignore' });

const tmp = mkdtempSync(join(tmpdir(), 'bungee-release-check-'));
let server;
try {
  // 1. Install the tarball offline, without scripts, into a throwaway prefix.
  const prefix = join(tmp, 'prefix');
  mkdirSync(prefix);
  const inst = spawnSync('npm', ['install', '--prefix', prefix, '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', tarball], {
    encoding: 'utf8',
    env: { ...process.env, npm_config_cache: join(tmp, 'npm-cache') },
  });
  ok('npm tarball installs with the network off and scripts off', inst.status === 0, inst.status === 0 ? `${(statSync(tarball).size / 1024).toFixed(0)} KB` : inst.stderr.trim().split('\n').slice(-3).join(' '));
  const bin = join(prefix, 'node_modules', '.bin', 'bungee');
  const deps = readdirSync(join(prefix, 'node_modules')).filter((n) => !n.startsWith('.'));
  ok('it brings no dependencies', deps.length === 1 && deps[0] === 'bungee-irci', deps.join(', '));

  // 2. Its commands work. HOME-like folders point into the throwaway folder.
  const env = { ...process.env, BUNGEE_HOME: join(tmp, 'home'), BUNGEE_INSTALL_DIR: join(tmp, 'Applications') };
  delete env.BUNGEE_RELEASE_URL;
  mkdirSync(env.BUNGEE_HOME, { mode: 0o700 });
  const v = spawnSync(bin, ['--version'], { encoding: 'utf8', env });
  ok('bungee --version', v.status === 0 && v.stdout.trim() === version, v.stdout.trim());
  const d = spawnSync(bin, ['doctor', '--json'], { encoding: 'utf8', env, timeout: 60_000 });
  let checks = null;
  try {
    checks = JSON.parse(d.stdout).checks;
  } catch {
    /* reported below */
  }
  ok('bungee doctor runs and reports', Array.isArray(checks) && checks.length > 3 && (d.status === 0 || d.status === 1), checks ? checks.map((c) => `${c.id ?? c.name}:${c.state}`).join(' ') : d.stderr.trim());

  // 3 and 4. A release server on this computer, with a good copy and a tampered one.
  const manifest = readFileSync(join(release, 'bungee-release.json'));
  const bad = join(tmp, 'tampered.zip');
  copyFileSync(join(release, zipName), bad);
  const size = statSync(bad).size;
  const fd = openSync(bad, 'r+');
  const b = Buffer.alloc(1);
  readSync(fd, b, 0, 1, size >> 1);
  b[0] ^= 0xff;
  writeSync(fd, b, 0, 1, size >> 1);
  closeSync(fd);
  const routes = { [`/good/bungee-release.json`]: manifest, [`/bad/bungee-release.json`]: manifest, [`/good/${zipName}`]: join(release, zipName), [`/bad/${zipName}`]: bad };
  const requests = [];
  server = createServer((req, res) => {
    requests.push(req.url);
    const r = routes[req.url ?? ''];
    if (!r) return void res.writeHead(404).end();
    if (Buffer.isBuffer(r)) return void res.writeHead(200, { 'content-type': 'application/json' }).end(r);
    res.writeHead(200, { 'content-length': statSync(r).size, 'content-type': 'application/zip' });
    createReadStream(r).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  // Asynchronous, so this script's own server can answer while the command downloads.
  const run = (args, exe = bin) =>
    new Promise((done) => {
      const out = [];
      const child = spawn(exe, args, { env });
      child.stdout.on('data', (c) => out.push(c));
      child.stderr.on('data', (c) => out.push(c));
      child.on('close', (code) => done({ code, out: Buffer.concat(out).toString('utf8') }));
    });

  const t0 = Date.now();
  const good = await run(['install', '--release', `${base}/good`, '--yes', '--json']);
  const app = join(env.BUNGEE_INSTALL_DIR, 'Bungee.app');
  let signed = false;
  let id = '';
  if (existsSync(app)) {
    signed = spawnSync('codesign', ['--verify', '--deep', '--strict', app]).status === 0;
    id = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
  }
  ok('bungee install fetches, checks and installs the Mac build from the local release server', good.code === 0 && signed && id === 'app.bungee.desktop', `${good.out.trim()} in ${((Date.now() - t0) / 1000).toFixed(1)} s; signature ${signed ? 'intact' : 'BROKEN'}; id ${id}`);
  // 6. Words that only the test code contains. The development build has the first one, so this can fail.
  const testOnly = ['bungee-gauntlet-door', 'BUNGEE_GAUNTLET', 'test.fieldwork', 'Stopped by the test watchdog', 'after-act'];
  const holds = (file) => { const b = readFileSync(file); return testOnly.filter((w) => b.includes(w)); };
  const shipped = readdirSync(app, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /\.(asar|js|cjs|mjs)$|helper$/i.test(f.name)).map((f) => join(f.parentPath, f.name));
  const found = shipped.flatMap(holds);
  ok('nothing made for tests is in the build', shipped.some((f) => f.endsWith('app.asar')) && found.length === 0, found.length ? found.join(', ') : `${shipped.length} files read`);
  const left = readdirSync(env.BUNGEE_INSTALL_DIR).filter((n) => n !== 'Bungee.app');
  ok('no download or staging folder is left behind', left.length === 0, left.join(', '));

  rmSync(env.BUNGEE_INSTALL_DIR, { recursive: true, force: true });

  // 5. The same launcher packed for a release knows where to download from.
  const baked = join(tmp, 'baked');
  execFileSync(process.execPath, [join(root, 'scripts', 'pack-npm.mjs'), '--release', `${base}/good/`, '--list', join(release, 'bungee-release.json'), '--dest', baked], { stdio: 'ignore' });
  const prefix2 = join(tmp, 'prefix2');
  mkdirSync(prefix2);
  const inst2 = spawnSync('npm', ['install', '--prefix', prefix2, '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', join(baked, `bungee-irci-${version}.tgz`)], { encoding: 'utf8', env: { ...process.env, npm_config_cache: join(tmp, 'npm-cache') } });
  const plain = inst2.status === 0 ? await run(['install', '--yes', '--json'], join(prefix2, 'node_modules', '.bin', 'bungee')) : { code: -1, out: inst2.stderr };
  ok('a launcher packed with --release installs from that release with no options', plain.code === 0 && existsSync(app), plain.out.trim().split('\n').slice(-1)[0]);
  rmSync(env.BUNGEE_INSTALL_DIR, { recursive: true, force: true });
  // 7. Someone who can change the release swaps both the app and the list that vouches for it.
  const theirs = JSON.parse(manifest.toString('utf8'));
  for (const f of theirs.files) if (f.name === zipName) f.sha256 = createHash('sha256').update(readFileSync(bad)).digest('hex');
  routes['/good/bungee-release.json'] = Buffer.from(JSON.stringify(theirs));
  routes[`/good/${zipName}`] = bad;
  const asked = requests.length;
  const other = await run(['install', '--yes', '--json'], join(prefix2, 'node_modules', '.bin', 'bungee'));
  ok(
    'that launcher refuses the same address once the list there is another one, and downloads nothing',
    other.code === 1 && requests.length === asked + 1 && /not the one this launcher was published with/.test(other.out) && (!existsSync(env.BUNGEE_INSTALL_DIR) || readdirSync(env.BUNGEE_INSTALL_DIR).length === 0),
    other.out.trim().split('\n').slice(-1)[0],
  );
  const tampered = await run(['install', '--release', `${base}/bad`, '--yes', '--json']);
  let msg = '';
  try {
    msg = JSON.parse(tampered.out).message;
  } catch {
    msg = tampered.out;
  }
  const nothing = !existsSync(env.BUNGEE_INSTALL_DIR) || readdirSync(env.BUNGEE_INSTALL_DIR).length === 0;
  ok('a tampered build is refused and nothing is installed', tampered.code === 1 && /does not match its checksum/.test(msg) && nothing, msg);
  ok('only the release server on this computer was asked', requests.every((u) => u.startsWith('/good/') || u.startsWith('/bad/')), requests.join(' '));

  // 8. Everything on npm: the app is a package too, served here by a stand-in for the registry.
  rmSync(env.BUNGEE_INSTALL_DIR, { recursive: true, force: true });
  const onNpm = join(tmp, 'on-npm');
  execFileSync(process.execPath, [join(root, 'scripts', 'pack-npm.mjs'), '--npm', '0.0.999', '--registry', `${base}/npm/`, '--dest', onNpm], { stdio: 'ignore' });
  const appPackage = 'bungee-irci-darwin-arm64-0.0.999.tgz';
  const prefix3 = join(tmp, 'prefix3');
  mkdirSync(prefix3);
  spawnSync('npm', ['install', '--prefix', prefix3, '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', join(onNpm, 'bungee-irci-0.0.999.tgz')], { encoding: 'utf8', env: { ...process.env, npm_config_cache: join(tmp, 'npm-cache') } });
  const npmBin = join(prefix3, 'node_modules', '.bin', 'bungee');
  routes[`/npm/bungee-irci-darwin-arm64/-/${appPackage}`] = join(onNpm, appPackage);
  const from = requests.length;
  const viaNpm = await run(['install', '--yes', '--json'], npmBin);
  const whole = existsSync(app) && spawnSync('codesign', ['--verify', '--deep', '--strict', app]).status === 0;
  ok('with everything on npm, the launcher installs the app from its package and asks for nothing else', viaNpm.code === 0 && whole && requests.length === from + 1 && readdirSync(env.BUNGEE_INSTALL_DIR).join() === 'Bungee.app', `${viaNpm.out.trim().split('\n').slice(-1)[0]}; signature ${whole ? 'intact' : 'BROKEN'}; ${requests.slice(from).join(' ')}`);
  rmSync(env.BUNGEE_INSTALL_DIR, { recursive: true, force: true });
  const changed = readFileSync(join(onNpm, appPackage));
  changed[changed.length >> 1] ^= 0xff;
  writeFileSync(join(tmp, 'changed.tgz'), changed);
  routes[`/npm/bungee-irci-darwin-arm64/-/${appPackage}`] = join(tmp, 'changed.tgz');
  const swapped = await run(['install', '--yes', '--json'], npmBin);
  ok('and refuses a changed app package', swapped.code === 1 && /does not match its checksum/.test(swapped.out) && (!existsSync(env.BUNGEE_INSTALL_DIR) || readdirSync(env.BUNGEE_INSTALL_DIR).length === 0), swapped.out.trim().split('\n').slice(-1)[0]);
} finally {
  server?.close();
  rmSync(tmp, { recursive: true, force: true });
}

mkdirSync(join(root, 'test-results'), { recursive: true });
writeFileSync(join(root, 'test-results', 'release-check.json'), JSON.stringify({ when: new Date().toISOString(), version, results }, null, 2) + '\n');
const failed = results.filter((r) => !r.pass).length;
console.log(failed ? `${failed} of ${results.length} checks failed.` : `All ${results.length} checks passed.`);
process.exit(failed ? 1 : 0);
