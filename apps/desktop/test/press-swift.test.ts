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
});
