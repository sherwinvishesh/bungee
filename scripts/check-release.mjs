#!/usr/bin/env node
// The check a build has to pass before it is released:
//
//   1. the npm package installs with the network off and no scripts, and its commands work,
//   2. it holds the app for every system, and nothing private,
//   3. from it, bungee install puts the Mac app together, signature and all, exactly as it was built,
//      asking only for the two files the package names,
//   4. a changed download (either of the two), or a changed file in the package, is refused and nothing
//      is installed,
//   5. nothing made for tests is inside the build: not the door the test runner uses, the recorder,
//      the code that answers approvals, nor the practice apps,
//   6. a coding agent reaches Bungee's tools through the command the install leaves for it,
//   7. a build from a folder installs too, and a changed one is refused,
//   8. uninstalling takes the app and nothing beside it, and the settings only when asked.
//
//   node scripts/check-release.mjs
//
// Needs release/Bungee-<version>-mac-<arch>.zip (node scripts/package.mjs) and the npm package in
// release/ (node scripts/pack-npm.mjs): the one for the release, or --package <file>. Writes
// test-results/release-check.json. Leaves nothing behind outside the project.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const release = join(root, 'release');
const version = JSON.parse(readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8')).version;
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
const zipName = `Bungee-${version}-mac-${arch}.zip`;
const given = process.argv.indexOf('--package');
const tarball = given > 0 ? resolve(process.argv[given + 1]) : join(release, `bungee-irci-${version}.tgz`);
const packed = /^bungee-irci-(.+)\.tgz$/.exec(basename(tarball))?.[1];
const results = [];
const ok = (name, pass, detail) => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`);
};

if (process.platform !== 'darwin') {
  console.error('This check installs the Mac build, so it runs on macOS. scripts/make-parts.mjs checks that the others go together again.');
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
  ok('bungee --version', v.status === 0 && v.stdout.trim() === packed, v.stdout.trim());
  const d = spawnSync(bin, ['doctor', '--json'], { encoding: 'utf8', env, timeout: 60_000 });
  let checks = null;
  try {
    checks = JSON.parse(d.stdout).checks;
  } catch {
    /* reported below */
  }
  ok('bungee doctor runs and reports', Array.isArray(checks) && checks.length > 3 && (d.status === 0 || d.status === 1), checks ? checks.map((c) => `${c.id ?? c.name}:${c.state}`).join(' ') : d.stderr.trim());

  const pkg = join(prefix, 'node_modules', 'bungee-irci');
  const systems = JSON.parse(readFileSync(join(pkg, 'app', 'parts.json'), 'utf8')).systems;
  ok('it holds the app for every system', ['darwin-arm64', 'win32-x64', 'linux-x64', 'linux-arm64'].every((s) => systems.includes(s) && existsSync(join(pkg, 'app', s, 'recipe.json'))), systems.join(', '));
  const all = readdirSync(pkg, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));
  const home = Buffer.from(process.env.HOME ?? '/no home');
  const secret = /(?:sk-(?:ant|proj)-[A-Za-z0-9_-]{16}|gh[pousr]_[A-Za-z0-9]{30}|npm_[A-Za-z0-9]{30}|-----BEGIN [A-Z ]*PRIVATE KEY)/;
  const wrong = all.filter((f) => {
    const b = readFileSync(f);
    return b.includes(home) || secret.test(b.toString('latin1')) || /(?:^|\/)(?:\.env|exam-\d+|.*\.test\.ts)$/.test(f);
  });
  ok('nothing private is in it', wrong.length === 0, wrong.length ? wrong.map((f) => f.slice(pkg.length + 1)).join(', ') : `${all.length} files read`);

  // The two downloads, served here from the copies that were checked when the parts were made.
  const recipe = JSON.parse(readFileSync(join(pkg, 'app', `darwin-${arch}`, 'recipe.json'), 'utf8'));
  const names = recipe.sources.map((s) => basename(new URL(s.url).pathname));
  const fetched = join(root, 'build', 'fetched');
  const good = Object.fromEntries(names.map((n) => [`/good/${n}`, join(fetched, n)]));
  const changedCopy = (from) => {
    const b = readFileSync(from);
    b[b.length >> 1] ^= 0xff;
    const to = join(tmp, `changed-${basename(from)}`);
    writeFileSync(to, b);
    return to;
  };
  const list = readFileSync(join(release, 'bungee-release.json'));
  const routes = {
    ...good,
    [`/bad/${names[0]}`]: changedCopy(join(fetched, names[0])),
    [`/bad/${names[1]}`]: join(fetched, names[1]),
    [`/bad2/${names[0]}`]: join(fetched, names[0]),
    [`/bad2/${names[1]}`]: changedCopy(join(fetched, names[1])),
    '/build/bungee-release.json': list,
    [`/build/${zipName}`]: join(release, zipName),
    '/swapped/bungee-release.json': list,
    [`/swapped/${zipName}`]: changedCopy(join(release, zipName)),
  };
  const requests = [];
  server = createServer((req, res) => {
    requests.push(req.url);
    const r = routes[req.url ?? ''];
    if (!r) return void res.writeHead(404).end();
    if (Buffer.isBuffer(r)) return void res.writeHead(200, { 'content-type': 'application/json' }).end(r);
    res.writeHead(200, { 'content-length': statSync(r).size }).on('error', () => undefined);
    createReadStream(r).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  // Asynchronous, so this script's own server can answer while the command downloads.
  const run = (args, more = {}) =>
    new Promise((done) => {
      const out = [];
      const child = spawn(bin, args, { env: { ...env, ...more } });
      child.stdout.on('data', (c) => out.push(c));
      child.stderr.on('data', (c) => out.push(c));
      child.on('close', (code) => done({ code, out: Buffer.concat(out).toString('utf8') }));
    });
  const last = (r) => r.out.trim().split('\n').slice(-1)[0];
  const app = join(env.BUNGEE_INSTALL_DIR, 'Bungee.app');
  const nothing = () => !existsSync(env.BUNGEE_INSTALL_DIR) || readdirSync(env.BUNGEE_INSTALL_DIR).length === 0;
  const whole = () => existsSync(app) && spawnSync('codesign', ['--verify', '--deep', '--strict', app]).status === 0;

  const t0 = Date.now();
  const fromPackage = await run(['install', '--yes', '--json'], { BUNGEE_DOWNLOADS: `${base}/good` });
  const took = ((Date.now() - t0) / 1000).toFixed(1);
  const id = existsSync(app) ? execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim() : '';
  ok('bungee install puts the Mac app together from the package', fromPackage.code === 0 && whole() && id === 'app.bungee.desktop', `${last(fromPackage)} in ${took} s; signature ${whole() ? 'intact' : 'BROKEN'}; id ${id}`);
  ok('it asks only for the two downloads the package names', requests.join() === names.map((n) => `/good/${n}`).join(), requests.join(' '));
  const built = join(tmp, 'built');
  mkdirSync(built);
  execFileSync('/usr/bin/ditto', ['-x', '-k', join(release, zipName), built]);
  const differ = spawnSync('/usr/bin/diff', ['-r', join(built, 'Bungee.app'), app], { encoding: 'utf8' });
  ok('it is file for file the app that was built and signed', differ.status === 0, differ.stdout.trim().split('\n').slice(0, 3).join('; '));
  rmSync(built, { recursive: true, force: true });

  // Words that only the test code contains. The development build has the first one, so this can fail.
  const testOnly = ['bungee-gauntlet-door', 'BUNGEE_GAUNTLET', 'test.fieldwork', 'Stopped by the test watchdog', 'after-act'];
  const holds = (file) => { const b = readFileSync(file); return testOnly.filter((w) => b.includes(w)); };
  const shipped = readdirSync(app, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /\.(asar|js|cjs|mjs)$|helper$/i.test(f.name)).map((f) => join(f.parentPath, f.name));
  const found = shipped.flatMap(holds);
  ok('nothing made for tests is in the build', shipped.some((f) => f.endsWith('app.asar')) && found.length === 0, found.length ? found.join(', ') : `${shipped.length} files read`);
  const left = readdirSync(env.BUNGEE_INSTALL_DIR).filter((n) => n !== 'Bungee.app');
  ok('no download or staging folder is left behind', left.length === 0, left.join(', '));
  rmSync(env.BUNGEE_INSTALL_DIR, { recursive: true, force: true });

  const swapped = await run(['install', '--yes', '--json'], { BUNGEE_DOWNLOADS: `${base}/bad` });
  ok('a changed download is refused and nothing is installed', swapped.code === 1 && /does not match its checksum/.test(swapped.out) && nothing(), last(swapped));
  const swapped2 = await run(['install', '--yes', '--json'], { BUNGEE_DOWNLOADS: `${base}/bad2` });
  ok('so is a changed speech library, though the first download was right', swapped2.code === 1 && new RegExp(`${names[1].replaceAll('.', '\\.')} does not match its checksum`).test(swapped2.out) && nothing(), last(swapped2));
  // One file of Bungee's own changed inside the package.
  const code = recipe.entries.find((e) => e.path.endsWith('/app.asar')).own;
  const kept = join(tmp, 'kept.asar');
  const inside = join(pkg, 'app', `darwin-${arch}`, code);
  cpSync(inside, kept);
  cpSync(changedCopy(inside), inside);
  const damaged = await run(['install', '--yes', '--json'], { BUNGEE_DOWNLOADS: `${base}/good` });
  cpSync(kept, inside);
  ok('a changed file in the package is refused and nothing is installed', damaged.code === 1 && /did not come out as it should/.test(damaged.out) && nothing(), last(damaged));

  // Uninstalling: the app goes, what lies beside it stays, and the settings go only when asked.
  await run(['install', '--yes', '--json'], { BUNGEE_DOWNLOADS: `${base}/good` });
  const beside = [join(env.BUNGEE_INSTALL_DIR, 'My notes.txt'), join(env.BUNGEE_INSTALL_DIR, 'Other.app', 'Contents', 'Info.plist'), join(tmp, 'home-neighbour.txt')];
  for (const f of beside) {
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, 'mine');
  }
  writeFileSync(join(env.BUNGEE_HOME, 'settings.json'), '{"version":1}');
  const still = () => beside.every((f) => existsSync(f) && readFileSync(f, 'utf8') === 'mine');
  const gone1 = await run(['uninstall', '--yes', '--json']);
  ok('bungee uninstall takes the app, and leaves the settings and everything beside it', gone1.code === 0 && !existsSync(app) && still() && existsSync(join(env.BUNGEE_HOME, 'settings.json')), last(gone1));
  await run(['install', '--yes', '--json'], { BUNGEE_DOWNLOADS: `${base}/good` });
  const gone2 = await run(['uninstall', '--data', '--yes', '--json']);
  ok('bungee uninstall --data takes the settings too, and still nothing else', gone2.code === 0 && !existsSync(app) && !existsSync(env.BUNGEE_HOME) && still(), last(gone2));
  const gone3 = await run(['uninstall', '--data', '--yes', '--json']);
  ok('and a second uninstall finds nothing and says so', gone3.code === 0 && /"removed":\[\]/.test(gone3.out) && still(), last(gone3));
  for (const f of beside.slice(0, 2)) rmSync(join(env.BUNGEE_INSTALL_DIR, f.slice(env.BUNGEE_INSTALL_DIR.length + 1).split('/')[0]), { recursive: true, force: true });
  mkdirSync(env.BUNGEE_HOME, { recursive: true, mode: 0o700 });

  // What a coding agent does: start the command it was given, and ask for the tools.
  const agent = spawnSync(bin, ['mcp'], { env, encoding: 'utf8', timeout: 20_000, input: [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check', version: '1' } } }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'begin', arguments: { job: 'Open Calculator' } } }].map((m) => JSON.stringify(m)).join('\n') + '\n' });
  const answers = agent.stdout.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const tools = answers.find((a) => a.id === 2)?.result?.tools?.map((t) => t.name) ?? [];
  ok('a coding agent gets Bungee’s tools, and is told how to get Bungee where it is not installed', tools.includes('begin') && tools.includes('do_task') && /npx bungee-irci/.test(answers.find((a) => a.id === 3)?.result?.content?.[0]?.text ?? ''), tools.join(', '));

  const folder = await run(['install', '--release', `${base}/build`, '--yes', '--json']);
  ok('a build from an address installs too', folder.code === 0 && whole(), last(folder));
  rmSync(env.BUNGEE_INSTALL_DIR, { recursive: true, force: true });
  const tampered = await run(['install', '--release', `${base}/swapped`, '--yes', '--json']);
  ok('and is refused when it was changed', tampered.code === 1 && /does not match its checksum/.test(tampered.out) && nothing(), last(tampered));
} finally {
  server?.close();
  rmSync(tmp, { recursive: true, force: true });
}

mkdirSync(join(root, 'test-results'), { recursive: true });
writeFileSync(join(root, 'test-results', 'release-check.json'), JSON.stringify({ when: new Date().toISOString(), version, results }, null, 2) + '\n');
const failed = results.filter((r) => !r.pass).length;
console.log(failed ? `${failed} of ${results.length} checks failed.` : `All ${results.length} checks passed.`);
process.exit(failed ? 1 : 0);
