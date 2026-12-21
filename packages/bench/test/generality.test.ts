import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { INSTRUCTIONS, instructionsFor } from '@bungee/core';
import { findNames } from '../../../scripts/generality-check.mjs';
import { ZOO } from '../gauntlet/zoo';

const names = (src: string): string[] => findNames(src, ['Notes', 'Google Chrome', 'Chrome']).map((f) => f.name);

describe('the generality check', () => {
  it('finds app names, bundle ids and sites in text that runs', () => {
    expect(names("const a = 'open Notes';")).toEqual(['Notes']);
    expect(names('const a = `go to ${x} in Google Chrome`;')).toEqual(['Google Chrome']);
    expect(names("if (id === 'com.acme.editor') f();")).toEqual(['com.acme.editor']);
    expect(names("open('https://www.somewhere.com/x');")).toEqual(['www.somewhere.com']);
    expect(names('const r = /Chrome/;')).toEqual(['Chrome']);
  });

  it('leaves comments, imports, longer words and invented sites alone', () => {
    expect(names("// Notes does this\nimport x from './Notes';")).toEqual([]);
    expect(names("const a = 'Notestand, notes';")).toEqual([]);
    expect(names("const a = 'https://shop.example.com and https://cinema.example/x';")).toEqual([]);
  });
});

describe('what the model is told', () => {
  const real = (JSON.parse(readFileSync(resolve('scripts/generality.json'), 'utf8')) as { names: string[] }).names;
  const inText = (text: string): string[] => findNames(`const a = ${JSON.stringify(text)};`, real).map((f) => f.name);

  it('teaches with made-up examples when asked to, and says all the rest the same way', () => {
    const told = instructionsFor({ 'made-up-names': true });
    expect(inText(told)).toEqual([]);
    expect(inText(INSTRUCTIONS).length).toBeGreaterThan(0);
    const verbs = (t: string) => [...t.matchAll(/^- \{"do":"([a-z]+)"/gm)].map((m) => m[1]);
    expect(verbs(told)).toEqual(verbs(INSTRUCTIONS));
    const [a, b] = [told.split('\n'), INSTRUCTIONS.split('\n')];
    expect(a.length).toBe(b.length);
    expect(a.filter((l, i) => l !== b[i])).toHaveLength(5);
    expect(instructionsFor()).toBe(INSTRUCTIONS);
  });
});

describe('the Gauntlet’s own words', () => {
  // Words any app may use. The engine had them before the Gauntlet did.
  const COMMON = new Set(['new name', 'empty bin', 'not now', 'open folder']);

  it('are nowhere in the engine: no scene title, request, or label of two words or more', () => {
    const labels = new Set<string>();
    for (const t of ZOO)
      for (const seed of [1, 2, 3]) {
        const i = t.make(seed);
        const names = (i.solve ?? []).flatMap((x) => [x.name, x.onto?.name]).filter((n): n is string => typeof n === 'string');
        for (const l of [i.title, ...i.wordings, ...names]) if (l.trim().includes(' ') && !COMMON.has(l.trim().toLowerCase())) labels.add(l.trim());
      }
    expect(labels.size).toBeGreaterThan(300);
    const root = resolve(import.meta.dirname, '../../..');
    const hits = ['core', 'driver', 'providers'].flatMap((d) => {
      const dir = join(root, 'packages', d, 'src');
      return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !f.startsWith('fake')).flatMap((f) => {
        const text = readFileSync(join(dir, f), 'utf8').toLowerCase();
        return [...labels].filter((l) => text.includes(l.toLowerCase())).map((l) => `${d}/src/${f}: ${l}`);
      });
    });
    expect(hits).toEqual([]);
  });
});
