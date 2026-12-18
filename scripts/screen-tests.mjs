#!/usr/bin/env node
// Runs every test that drives this Mac's real screen, one file at a time, and prints a
// summary. Each file starts Bungee Dev itself and quits it afterwards, so Bungee Dev must
// not be running when this starts.
//
//   npm run test:screen             all of them
//   npm run test:screen -- instant  only the files named
//   npm run test:screen -- --local   the model parts with the local model, even with a key
//
// A cloud key in ./.env (OPENAI_API_KEY) is read here and handed to the tests that run a
// model, which give it to Bungee Dev for the session only. It is never printed or stored.
// Without a key, the model parts are skipped and say so.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const DIR = join(ROOT, 'apps/desktop/test/e2e');

/** Keys from ./.env, parsed here so nothing is echoed. Only the names below are taken. */
function keysFromEnvFile() {
  const want = new Set(['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY']);
  const file = join(ROOT, '.env');
  const out = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (!m || !want.has(m[1])) continue;
    const v = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (v) out[m[1]] = v;
  }
  return out;
}

function sh(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return r.status === 0 ? r.stdout : '';
}

const locked = () => /CGSSessionScreenIsLocked/.test(sh('ioreg', ['-n', 'Root', '-d1', '-a']));
const idleSeconds = () => {
  const m = sh('ioreg', ['-c', 'IOHIDSystem']).match(/"HIDIdleTime" = (\d+)/);
  return m ? Math.floor(Number(m[1]) / 1e9) : null;
};
const devRunning = () => sh('pgrep', ['-f', 'Bungee Dev.app/Contents/MacOS/']).trim().length > 0;

const keys = { ...keysFromEnvFile(), ...Object.fromEntries(['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY'].filter((k) => process.env[k]).map((k) => [k, process.env[k]])) };
const local = process.argv.includes('--local');
const cloud = keys.OPENAI_API_KEY && !local ? 'openai:gpt-6-luna' : null;
const appRunning = () => sh('pgrep', ['-f', 'Bungee.app/Contents/MacOS/Bungee']).trim().length > 0;

const FILES = [
  { name: 'instant', about: 'at least 30 instant commands, no model (acceptance 3)', minutes: 2 },
  { name: 'background', about: 'Background mode leaves the pointer and front app alone (acceptance 6)', minutes: 3 },
  { name: 'files-bin', about: 'a file moved to the Bin comes back (acceptance 23, files)', minutes: 1 },
  { name: 'mcp', about: 'a connected agent through MCP (acceptance 30)', minutes: 1 },
  { name: 'snapback', about: `snap back of a switch, typed text${cloud ? ' and a whole model task' : ''} (acceptance 23, 24)`, minutes: cloud ? 2 : 1, env: cloud ? { BUNGEE_SNAPBACK_MODEL: cloud } : {} },
  {
    name: 'form',
    about: cloud ? `the sign-up form with ${cloud}, ten runs (acceptance 10)` : 'the sign-up form with the local model (acceptance 9)',
    minutes: 6,
    env: cloud ? { BUNGEE_FORM_MODEL: cloud } : {},
  },
];

const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const picked = only.length ? FILES.filter((f) => only.includes(f.name)) : FILES;
if (only.length && picked.length !== only.length) {
  console.error(`Unknown test. Choose from: ${FILES.map((f) => f.name).join(', ')}.`);
  process.exit(2);
}

if (locked()) {
  console.error('The screen is locked. Unlock it, then run this again.');
  process.exit(1);
}
if (devRunning()) {
  console.error('Bungee Dev is running. Quit it first; each test starts it with the settings it needs.');
  process.exit(1);
}
if (!existsSync(join(ROOT, 'build', 'Bungee Dev.app'))) {
  console.log('Building Bungee Dev first (npm run dev). Give it Accessibility and Screen Recording when it asks.');
  const built = spawnSync('npm', ['run', '-s', 'dev'], { cwd: ROOT, stdio: 'inherit' });
  if (built.status !== 0) process.exit(1);
}

const total = picked.reduce((n, f) => n + f.minutes, 0);
console.log(`Screen tests: ${picked.map((f) => f.name).join(', ')}.`);
console.log(`Hands off the keyboard and mouse for about ${total} minutes. Bungee Dev will open the Playground, Calculator and a sandbox Finder window, and close them afterwards.`);
if (!cloud) console.log(local ? 'With --local: the model parts use the local model.' : 'No OPENAI_API_KEY in .env: the model parts use the local model or are skipped.');
if (appRunning()) console.log('Bungee (the installed app) is running too. It is left alone, but quitting it first keeps the two from sharing the shortcut.');
const idle = idleSeconds();
if (idle !== null && idle < 5) console.log('Starting in 10 seconds.');
spawnSync('sleep', [idle !== null && idle < 5 ? '10' : '3']);

const results = [];
for (const f of picked) {
  console.log(`\n=== ${f.name}: ${f.about}`);
  const started = Date.now();
  const r = spawnSync('npx', ['vitest', 'run', '-c', 'vitest.e2e.config.ts', join(DIR, `${f.name}.e2e.test.ts`)], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...keys, ...f.env, BUNGEE_E2E: '1' },
    timeout: (f.minutes * 3 + 2) * 60_000,
  });
  results.push({ name: f.name, ok: r.status === 0, secs: Math.round((Date.now() - started) / 1000), why: r.error ? r.error.message : r.signal ? `stopped by ${r.signal}` : null });
  if (locked()) {
    console.error('\nThe screen locked during the run; the rest are not run.');
    break;
  }
}

console.log('\nSummary');
for (const r of results) console.log(`  ${r.ok ? 'passed' : 'FAILED'}  ${r.name}  (${r.secs} s)${r.why ? `  ${r.why}` : ''}`);
for (const f of picked.slice(results.length)) console.log(`  not run  ${f.name}`);
console.log('Details: test-results/e2e-*.json');
process.exit(results.every((r) => r.ok) && results.length === picked.length ? 0 : 1);
