// Writes THIRD_PARTY_NOTICES.md from the lockfile: every package that ships
// inside Bungee (bundled into the app or the CLI), then the tools used to build
// it. With --licenses <file>, also writes the full licence texts, for packaging.
//
//   node scripts/notices.mjs [--check] [--licenses <file>]
//
// --check exits 1 when THIRD_PARTY_NOTICES.md is out of date.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).packages;
const args = process.argv.slice(2);
const licensesOut = args.includes('--licenses') ? args[args.indexOf('--licenses') + 1] : null;

function repoUrl(dir) {
  try {
    const p = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
    const r = typeof p.repository === 'string' ? p.repository : p.repository?.url;
    if (!r) return p.homepage ?? '';
    return r
      .replace(/^git\+/, '')
      .replace(/\.git$/, '')
      .replace(/^github:/, 'https://github.com/')
      .replace(/^([\w-]+\/[\w.-]+)$/, 'https://github.com/$1');
  } catch {
    return '';
  }
}

/** The standard Apache 2.0 text, for packages that declare it but ship no copy; taken from a package that does. */
function apacheText() {
  const t = licenceText('node_modules/typescript');
  return t && /^Apache License\s+Version 2\.0/.test(t) ? t : null;
}

function licenceText(dir) {
  const abs = join(root, dir);
  if (!existsSync(abs)) return null;
  const f = readdirSync(abs).find((n) => /^(licen[cs]e|copying)(\.|$)/i.test(n));
  return f ? readFileSync(join(abs, f), 'utf8').trim() : null;
}

const shipped = [];
const tools = [];
for (const [key, v] of Object.entries(lock)) {
  if (!key.startsWith('node_modules/') || v.link) continue;
  const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
  // A native build for another platform isn't installed here, so its page on npm stands in for its source.
  const row = { key, name, version: v.version, licence: v.license ?? 'see package', url: repoUrl(key) || `https://www.npmjs.com/package/${name}` };
  // Electron is a dev dependency of the workspace but ships as the app's runtime.
  if (name === 'electron') shipped.push({ ...row, note: 'the app runtime (includes Chromium and Node.js)' });
  // devOptional: wanted by a dev dependency, and otherwise only as an optional peer that a production install leaves out.
  else if (!v.dev && !v.devOptional && !v.optional) shipped.push(row);
  // Native builds for one platform each; an installer carries only its own.
  else if (!v.dev && !v.devOptional && v.optional) shipped.push({ ...row, note: 'native build for one platform' });
  else if (!key.includes('/node_modules/', 'node_modules/'.length) && !name.startsWith('@types/')) tools.push(row);
}
// Libraries compiled into a package above rather than listed in the lockfile.
const MIT_MICROSOFT = `MIT License

Copyright (c) Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;
shipped.push({ key: '', name: 'ONNX Runtime', version: '1.28.2', licence: 'MIT', url: 'https://github.com/microsoft/onnxruntime', note: 'compiled into the sherpa-onnx native builds', text: MIT_MICROSOFT });

// The Windows and Linux helper is a Go program, and a Go program carries Go's own library with it. The versions are the
// ones go.mod asks for.
const GO_LICENCE = `Copyright 2009 The Go Authors.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * Neither the name of Google LLC nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;
const goFolder = join(root, 'apps', 'desktop', 'native', 'helper');
const goMod = readFileSync(join(goFolder, 'go.mod'), 'utf8');
const goVersion = (name) => new RegExp(`^\\s*${name.replace(/[.]/g, '\\.')} v?(\\S+)$`, 'm').exec(goMod)[1];
shipped.push({ key: '', name: 'Go standard library', version: /^toolchain go(\S+)$/m.exec(goMod)[1], licence: 'BSD-3-Clause', url: 'https://go.dev', note: 'compiled into the Windows and Linux helper; not in the Mac app', text: GO_LICENCE });
for (const [module, licence, url, file] of [
  ['github.com/godbus/dbus/v5', 'BSD-2-Clause', 'https://github.com/godbus/dbus', 'godbus.txt'],
  ['github.com/jezek/xgb', 'BSD-3-Clause', 'https://github.com/jezek/xgb', 'xgb.txt'],
]) {
  shipped.push({ key: '', name: module, version: goVersion(module), licence, url, note: 'compiled into the Linux helper only', text: readFileSync(join(goFolder, 'licences', file), 'utf8').trim() });
}

// Models Bungee can download when the person asks. Kept in step with packages/speech/src/catalog.ts by a test there.
const models = [
  {
    name: 'NVIDIA Parakeet TDT 0.6B v2 (English), int8 ONNX export',
    licence: 'CC BY 4.0',
    url: 'https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2',
    credit: 'Parakeet TDT 0.6B v2 by NVIDIA, licensed CC BY 4.0; ONNX export by the sherpa-onnx project (Apache-2.0). NVIDIA does not endorse Bungee.',
  },
];

const byName = (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version);
shipped.sort(byName);

// Only the tools named in a workspace package.json, not everything they pull in.
const direct = new Set();
for (const [key, v] of Object.entries(lock)) {
  if (key !== '' && !(key.startsWith('packages/') || key.startsWith('apps/'))) continue;
  for (const n of Object.keys(v.devDependencies ?? {})) direct.add(n);
}
const directTools = tools.filter((t) => direct.has(t.name) && t.name !== 'electron').sort(byName);

// The Apache licence asks for a package's NOTICE file to be passed on, so whether there is one is looked up, not assumed.
const withNotice = shipped
  .map((r) => r.name)
  .filter((n) => existsSync(join(root, 'node_modules', n)) && readdirSync(join(root, 'node_modules', n)).some((f) => /^NOTICE(\.(md|txt))?$/i.test(f)));
if (withNotice.length) throw new Error(`These packages ship a NOTICE file, which has to be passed on: ${withNotice.join(', ')}. Add their text to the packaged licences first.`);
const notices = 'None of these packages ships a NOTICE file.';

const cell = (s) => String(s).replace(/\|/g, '\\|');
const table = (rows) => [
  '| Package | Version | Licence | Source |',
  '|---|---|---|---|',
  ...rows.map((r) => `| ${cell(r.name)}${r.note ? ` (${r.note})` : ''} | ${r.version} | ${cell(r.licence)} | ${r.url} |`),
];

const counts = {};
for (const r of shipped) counts[r.licence] = (counts[r.licence] ?? 0) + 1;

const md = [
  '# Third-party notices',
  '',
  'Bungee is licensed under Apache-2.0. It is built with, and ships, the open-source packages below.',
  'This file is generated by `node scripts/notices.mjs` from `package-lock.json`; do not edit it by hand.',
  '',
  'Bungee also studied other open-source projects without copying their code. Those are credited in `CREDITS.md`.',
  '',
  `## Shipped inside Bungee (${shipped.length} packages)`,
  '',
  `Licences: ${Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([l, n]) => `${l} ${n}`)
    .join(', ')}. ${notices} The full licence texts go into the packaged app as \`THIRD_PARTY_LICENSES.txt\`.`,
  '',
  ...table(shipped),
  '',
  '## Models downloaded only when the person asks (not shipped)',
  '',
  'Push-to-talk needs a speech model. Settings downloads it from the address below, pinned to one revision and checked file by file against SHA-256 hashes.',
  '',
  '| Model | Licence | Source | Credit |',
  '|---|---|---|---|',
  ...models.map((m) => `| ${cell(m.name)} | ${m.licence} | ${m.url} | ${cell(m.credit)} |`),
  '',
  '## Models your own model server downloads (not shipped)',
  '',
  'Bungee does not download or ship language models. When you pick a suggested local model in the first-run window, or run `bungee models pull`, Bungee asks the Ollama on your computer to fetch it from Ollama\'s library, and the model\'s own licence applies. The suggested models are:',
  '',
  '| Model | Licence | Source | Note |',
  '|---|---|---|---|',
  '| Qwen3-VL 2B Instruct (`qwen3-vl:2b-instruct`, the default) | Apache-2.0 | https://ollama.com/library/qwen3-vl | By the Qwen team. Licence read from the model\'s own licence file on this computer. |',
  '| Qwen3-VL 4B and 8B Instruct (`qwen3-vl:4b-instruct`, `qwen3-vl:8b-instruct`) | Apache-2.0 | https://ollama.com/library/qwen3-vl | By the Qwen team, published under the same licence as the 2B model. Not downloaded here. |',
  '',
  'Any other model you choose comes with its own terms; Ollama shows them with `ollama show --license <model>`.',
  '',
  '## Used to build and test Bungee (not shipped)',
  '',
  ...table(directTools),
  '',
].join('\n');

const out = join(root, 'THIRD_PARTY_NOTICES.md');
if (args.includes('--check')) {
  const now = existsSync(out) ? readFileSync(out, 'utf8') : '';
  if (now !== md) {
    console.error('THIRD_PARTY_NOTICES.md is out of date. Run node scripts/notices.mjs');
    process.exit(1);
  }
  console.log('THIRD_PARTY_NOTICES.md is up to date.');
} else {
  writeFileSync(out, md);
  console.log(`Wrote THIRD_PARTY_NOTICES.md: ${shipped.length} shipped packages, ${directTools.length} build tools.`);
}

if (licensesOut) {
  const parts = shipped.map((r) => {
    const text = r.text ?? (r.key ? licenceText(r.key) : null) ?? (r.licence === 'Apache-2.0' ? apacheText() : null);
    return `${'='.repeat(72)}\n${r.name} ${r.version} (${r.licence})\n${r.url}\n${'='.repeat(72)}\n\n${text ?? `No licence file is included in this package. Its package.json declares ${r.licence}.`}\n`;
  });
  writeFileSync(licensesOut, `Licence texts for the open-source packages shipped inside Bungee.\n\n${parts.join('\n')}`);
  console.log(`Wrote ${licensesOut}.`);
}
