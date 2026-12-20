// Two rules of the Mac helper that no pretend desktop can show, read from its source: a menu is
// listed however it is pressed, and a press that timed out is never done a second time.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = join(__dirname, '..', 'native', 'macos', 'Sources');
const read = (f: string) => readFileSync(join(dir, f), 'utf8');

describe('the Mac helper: pressing', () => {
  it('lists a menu before pressing anything, for a press as for a click', () => {
    const act = read('Act.swift');
    for (const kind of ['press', 'click']) {
      const from = act.indexOf(`    case "${kind}":`);
      const body = act.slice(from, act.indexOf('\n    case "', from + 1));
      expect(body, kind).toContain('showMenu(el, pid: pid)');
      expect(body.indexOf('showMenu('), kind).toBeLessThan(body.indexOf('pressed(el)'));
    }
  });

  it('judges every AXPress through pressed(), which counts a slow answer as pressed', () => {
    const uses = readdirSync(dir).flatMap((f) => read(f).split('\n').filter((l) => /perform\(\w+, "AXPress"\)/.test(l)));
    expect(uses).toHaveLength(1);
    expect(uses[0]).toContain('func pressed(');
  });

  // Round 1 switches. Each is off until a sweep has shown what it is worth.
  it('reads the switches afresh for every look and every action, so one request cannot leak into the next', () => {
    expect(read('AX.swift')).toMatch(/func snapshot\(_ p: Params\)[^\n]*\n\s+takeTrying\(p\)/);
    expect(read('Act.swift')).toMatch(/func act\(_ p: Params\)[^\n]*\n[^\n]*\n\s+takeTrying\(p\)/);
  });

  it('looks for a control again only for actions that do one thing', () => {
    const only = /let ONE_THING: Set<String> = \[([^\]]*)\]/.exec(read('Act.swift'))?.[1] ?? '';
    expect(only.match(/\w+/g)).toEqual(['press', 'click', 'setChecked', 'focus']);
  });

  it('never flips a switch blind, and takes the pointer only in Drive', () => {
    const act = read('Act.swift');
    const from = act.indexOf('    case "setChecked":');
    const body = act.slice(from, act.indexOf('\n    case "', from + 1));
    expect(body.indexOf('now == nil')).toBeGreaterThan(0);
    expect(body.indexOf('now == nil')).toBeLessThan(body.indexOf('pointerPress('));
    const pointer = act.slice(act.indexOf('func pointerPress('));
    expect(pointer.indexOf('guard drive')).toBeLessThan(pointer.indexOf('clickAt('));
  });

  it('gives apps back their usual way of answering, both when told to stop and when Bungee is gone', () => {
    expect(read('main.swift').match(/woken\.letGo\(\)/g)).toHaveLength(2);
  });
});
