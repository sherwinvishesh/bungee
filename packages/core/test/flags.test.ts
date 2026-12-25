import { describe, expect, it } from 'vitest';
import { FLAGS, resolveFlags } from '../src';
import { onlyFlags, tryOut } from '../src/engine/flags';

const registry = { 'open-menus': { says: 'x', on: false, since: 'round 1' }, 'no-guessing': { says: 'y', on: true, since: 'round 1' } };

describe('behaviour flags', () => {
  it('gives every flag a value, so a sweep can record them all', () => {
    expect(resolveFlags([], registry)).toEqual({ 'open-menus': false, 'no-guessing': true });
    expect(Object.keys(resolveFlags())).toEqual(Object.keys(FLAGS));
  });

  it('turns flags on by name and off with no- in front', () => {
    expect(resolveFlags(['open-menus', 'no-no-guessing'], registry)).toEqual({ 'open-menus': true, 'no-guessing': false });
  });

  it('can be set to exactly these and no others, whatever the defaults are', () => {
    expect(onlyFlags(['open-menus'], registry)).toEqual({ 'open-menus': true, 'no-guessing': false });
    expect(onlyFlags([], registry)).toEqual({ 'open-menus': false, 'no-guessing': false });
    expect(() => onlyFlags(['open-menu'], registry)).toThrow('no flag called');
  });

  it('hands a driver the names that are on, and nothing at all when none is', () => {
    expect(tryOut({ a: false, b: false })).toEqual({});
    expect(tryOut({ a: true, b: false, c: true })).toEqual({ tryOut: ['a', 'c'] });
  });

  it('refuses a flag that is not there, so a typo cannot pass for a measurement', () => {
    expect(() => resolveFlags(['open-menu'], registry)).toThrow('no flag called "open-menu"');
    expect(() => resolveFlags(['no-such'], registry)).toThrow('no flag called "such"');
  });
});
