import { describe, expect, it } from 'vitest';
import { findNames } from '../../../scripts/generality-check.mjs';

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
