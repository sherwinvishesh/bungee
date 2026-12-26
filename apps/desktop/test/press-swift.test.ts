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

  it('counts a press as done when the control went away with it, so nothing that moves into its place is pressed', () => {
    const line = read('Act.swift').split('\n').find((l) => l.startsWith('func pressed('))!;
    expect(line.indexOf('axStr(el, "AXRole") != nil')).toBeGreaterThan(0);
    expect(line.indexOf('axStr(el, "AXRole") != nil')).toBeLessThan(line.indexOf('perform(el, "AXPress")'));
    expect(line).toContain('(there && e == .invalidUIElement)');
  });

  it('looks at whose window is under the point before every click, the second one too', () => {
    const act = read('Act.swift');
    for (const at of [...act.matchAll(/\bclickAt\(/g)].map((m) => m.index)) expect(act.slice(Math.max(act.lastIndexOf('    case "', at), act.lastIndexOf('\nfunc ', at)), at)).toMatch(/pointBelongs\(/);
    expect(read('Input.swift')).toContain('if i > 1, let covered = pointBelongs(p, to: pid) { return covered }');
  });

  it('counts a stop as it is read, before the action it has to reach, and typing listens for it', () => {
    const main = read('main.swift');
    const handle = main.slice(main.indexOf('func handle('));
    expect(handle.indexOf('stops.add()')).toBeGreaterThan(0);
    expect(handle.indexOf('stops.add()')).toBeLessThan(handle.indexOf('queue.async'));
    expect(handle.indexOf('params[STOPS_AT_READ] = stops.count')).toBeLessThan(handle.indexOf('queue.async'));
    expect(read('Input.swift')).toContain('if stops.count != since { return .stopped }');
  });

  it('types and presses text keys only after looking for a password field', () => {
    const act = read('Act.swift');
    const key = act.slice(act.indexOf('    case "key":'), act.indexOf('    case "scroll":'));
    expect(key.indexOf('entersText(combo), typingBlocked(')).toBeGreaterThan(0);
    expect(key.indexOf('entersText(combo), typingBlocked(')).toBeLessThan(key.indexOf('pressKey('));
    // Every way of sending text goes through the one function that looks before each piece.
    const sends = readdirSync(dir).flatMap((f) => read(f).split('\n').filter((l) => l.includes('keyboardSetUnicodeString')));
    expect(sends).toHaveLength(1);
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

  it('looks for an open list only when asked to, and never takes the menu bar for one', () => {
    const ax = read('AX.swift');
    const lines = (of: RegExp) => readdirSync(dir).filter((f) => f !== 'OpenList.swift').flatMap((f) => read(f).split('\n').filter((l) => of.test(l)));
    // Twice behind its own switch, and once to shut a list that a truly heard press left up.
    expect(lines(/\bopenList\(appEl/)).toHaveLength(3);
    expect(read('Act.swift')).toContain('if trying.contains("true-press") || trying.contains("full-tree"), !openListFrames(pid: pid).isEmpty {');
    expect(lines(/\bownListOrNone\(/).every((l) => l.includes('trying.contains("open-list") ?'))).toBe(true);
    expect(ax).toContain('trying.contains("open-list") ? openList(appEl, pid: pid) : .none');
    expect(read('Act.swift')).toMatch(/trying\.contains\("open-list"\) \{\n\s+switch openList\(appEl/);
    expect(read('OpenList.swift')).toContain('if role == "AXMenuBar" { return nil }');
    // Read once: before the window, and passed over if the window has it too.
    const window = ax.slice(ax.indexOf('func readWindow('));
    expect(window.indexOf('walkOpenList(open)')).toBeLessThan(window.indexOf('"AXSheet"'));
    expect(ax).toContain('if let l = openOne, CFEqual(l, el) { return }');
  });

  it('deals with a list that is already open before it opens another, and uses the control’s own as it is', () => {
    const act = read('Act.swift');
    const body = act.slice(act.indexOf('func selectOption('));
    expect(body).toContain('var menu = trying.contains("open-list") ? ownListOrNone(el, appEl, pid: pid) : nil');
    expect(body.indexOf('ownListOrNone(')).toBeLessThan(body.indexOf('pressed(el)'));
    expect(body.indexOf('if menu == nil {')).toBeLessThan(body.indexOf('pressed(el)'));
    // Whose list it is comes from the control itself, never from where the list happens to be drawn.
    const own = read('OpenList.swift').split('func ownListOrNone(')[1] ?? '';
    expect(own.indexOf('menuOf(el)')).toBeGreaterThan(0);
    expect(own.indexOf('menuOf(el)')).toBeLessThan(own.indexOf('"AXCancel"'));
  });

  it('opens a drop-down with the pointer only when a press is not on offer', () => {
    const act = read('Act.swift');
    const body = act.slice(act.indexOf('func selectOption('));
    expect(body.indexOf('if offersPress(el, pid: pid, drive: drive) {')).toBeGreaterThan(0);
    expect(body.indexOf('if offersPress(el, pid: pid, drive: drive) {')).toBeLessThan(body.indexOf('pointerPress('));
  });

  it('goes by whether the full description was switched on, not by the answer to the request', () => {
    const wake = read('AX.swift').slice(read('AX.swift').indexOf('func wake('), read('AX.swift').indexOf('func stillWaking('));
    // The answer is noted for whoever looks into it, and decides nothing.
    expect(wake).not.toMatch(/guard answer|if answer/);
    expect(wake).toContain('askedAt[pid] = nowMs()');
  });

  it('waits for a page that is still waking before it says the real pointer is needed, and never in Drive mode', () => {
    const act = read('Act.swift');
    const can = act.slice(act.indexOf('func canPress('), act.indexOf('func pointerPress('));
    expect(can).toMatch(/if drive \{ return false \}\s+while woken\.stillWaking\(pid\) > 0/);
    // Nothing may decide on its own that a press is not on offer.
    expect(act.slice(act.indexOf('func pointerPress(')).match(/axActions\(\w+\)\.contains\("AXPress"\)/g)).toBeNull();
  });

  it('gives apps back their usual way of answering, both when told to stop and when Bungee is gone', () => {
    expect(read('main.swift').match(/woken\.letGo\(\)/g)).toHaveLength(2);
  });
});
