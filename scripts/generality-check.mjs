#!/usr/bin/env node
// Fails when engine code or the model's instructions name a particular app, site,
// bundle id or test fixture. A fix that names one app is no use to a person who
// uses another (prompt-v2.md, section 2.3).
//
//   npm run generality
//
// Only text that runs is checked: strings, templates and patterns, not comments.
// scripts/generality.json holds the names, the data files and hosts that are allowed
// and why, and the old uses still to be removed. That last list may only get shorter.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HOST = /\b(?:[a-z0-9-]+\.)+(?:com|org|net|tv|io|dev|app)\b/gi;
const BUNDLE = /\b(?:com|org|net|io|dev|md|us|co)\.[a-z0-9-]+\.[a-z0-9.-]+/gi;
/** Names set aside for examples and tests; no real site can have them. */
const INVENTED = /(?:^|\.)(?:example\.(?:com|org|net)|[a-z0-9-]+\.example)$/i;

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every banned name in the running text of one source file. */
export function findNames(source, names, file = 'x.ts') {
  const found = [];
  const words = names.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'gu') : null;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const check = (node, text) => {
    const hits = [...(words ? text.matchAll(words) : []), ...text.matchAll(BUNDLE), ...text.matchAll(HOST)].map((m) => m[0]);
    const line = tree.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    for (const name of new Set(hits)) if (!INVENTED.test(name)) found.push({ name, line });
  };
  const walk = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isRegularExpressionLiteral(node)) check(node, node.text);
    ts.forEachChild(node, walk);
  };
  walk(tree);
  return found;
}

function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
}

export function check(rules, base = root) {
  const problems = [];
  const left = new Map(Object.entries(rules.old).map(([k, v]) => [k, v]));
  for (const d of ['packages/core/src', 'packages/driver/src', 'packages/providers/src']) {
    for (const path of sources(join(base, d))) {
      const file = relative(base, path).split(sep).join('/');
      if (Object.keys(rules.dataFiles).some((f) => file === f || (f.endsWith('/') && file.startsWith(f)))) continue;
      const counts = new Map();
      for (const f of findNames(readFileSync(path, 'utf8'), rules.names, file)) {
        if (rules.hosts[f.name.toLowerCase()]) continue;
        const key = `${file}: ${f.name}`;
        if (rules.allowed[key]) continue;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        if (counts.get(key) > (rules.old[key] ?? 0)) problems.push(`${file}:${f.line} names "${f.name}".`);
      }
      for (const [k, n] of counts) if (left.has(k) && n >= left.get(k)) left.delete(k);
    }
  }
  for (const k of left.keys()) problems.push(`"${k}" is used less than scripts/generality.json says. Lower or remove its entry in "old".`);
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = join(root, 'scripts', 'generality.json');
  if (!existsSync(file)) throw new Error(`${file} is missing.`);
  const rules = JSON.parse(readFileSync(file, 'utf8'));
  const problems = check(rules);
  for (const p of problems) console.error(p);
  const old = Object.values(rules.old).reduce((n, v) => n + v, 0);
  console.log(problems.length ? `${problems.length} problems. Engine code and instructions must work for any app; see scripts/generality-check.mjs.` : `No new app, site or fixture names in the engine. ${old} old uses left to remove.`);
  process.exitCode = problems.length ? 1 : 0;
}
