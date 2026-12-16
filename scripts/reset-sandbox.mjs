#!/usr/bin/env node
// Makes ./sandbox/ fresh from apps/desktop/test/fixtures/sandbox. Tests that
// work with files run here and nowhere else.
//
//   node scripts/reset-sandbox.mjs

import { cpSync, existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const from = join(root, 'apps', 'desktop', 'test', 'fixtures', 'sandbox');
const to = join(root, 'sandbox');

// Refuse anything but a plain folder inside the project.
if (existsSync(to) && !statSync(to).isDirectory()) {
  console.error(`${to} is not a folder; leaving it alone.`);
  process.exit(1);
}
if (dirname(to) !== root) throw new Error('The sandbox must sit directly inside the project.');

rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true });
const count = (d) => readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? count(join(d, e.name)) : 1), 0);
console.log(`Sandbox reset: ${count(to)} sample files in ${to}`);
