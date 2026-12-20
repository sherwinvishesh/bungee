import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';
import { Clipboard } from '../gauntlet/mac';

// A board of our own, never the owner's clipboard.
const BOARD = `bungee-test-${process.pid}`;
const js = (s: string): string => spawnSync('osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit'); const pb = $.NSPasteboard.pasteboardWithName('${BOARD}'); ${s}`], { encoding: 'utf8' }).stdout.trim();
const put = (forms: Record<string, string>): string =>
  js(`pb.clearContents; const it = $.NSPasteboardItem.alloc.init; ${Object.entries(forms).map(([t, v]) => `it.setStringForType(${JSON.stringify(v)}, '${t}');`).join(' ')} pb.writeObjects($([it])); ''`);
const get = (type: string): string => js(`const s = pb.stringForType('${type}'); s.isNil() ? '(none)' : s.js`);

describe.runIf(process.platform === 'darwin')('the clipboard during a sweep', () => {
  afterAll(() => void js('pb.releaseGlobally; ""'));

  it('is empty while tests run and comes back in every form it had', () => {
    put({ 'public.utf8-plain-text': 'Größe 10 “x”', 'public.html': '<b>Größe</b>' });
    const c = new Clipboard(BOARD);
    c.take();
    expect(get('public.utf8-plain-text')).toBe('(none)');
    put({ 'public.utf8-plain-text': 'left by a test' });
    c.giveBack();
    expect(get('public.utf8-plain-text')).toBe('Größe 10 “x”');
    expect(get('public.html')).toBe('<b>Größe</b>');
  });

  it("does not read a password manager's entry, and leaves nothing behind from a test", () => {
    put({ 'public.utf8-plain-text': 'hunter2', 'org.nspasteboard.ConcealedType': '' });
    const c = new Clipboard(BOARD);
    c.take();
    expect(JSON.stringify(c)).not.toContain(Buffer.from('hunter2').toString('base64'));
    put({ 'public.utf8-plain-text': 'left by a test' });
    c.giveBack();
    expect(get('public.utf8-plain-text')).toBe('(none)');
  });

  it('comes back when the run is stopped from outside', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bungee-stop-'));
    try {
      const out = join(dir, 'held.mjs');
      buildSync({ stdin: { contents: `import { atAnyEnd, Clipboard } from ${JSON.stringify(resolve('packages/bench/gauntlet/mac.ts'))}; const c = new Clipboard(${JSON.stringify(BOARD)}); atAnyEnd(() => c.giveBack()); c.take(); console.log('held'); setInterval(() => {}, 1000);`, resolveDir: process.cwd() }, bundle: true, platform: 'node', format: 'esm', outfile: out });
      put({ 'public.utf8-plain-text': 'mine' });
      const child = spawn(process.execPath, [out], { stdio: ['ignore', 'pipe', 'inherit'] });
      await once(child.stdout, 'data');
      expect(get('public.utf8-plain-text')).toBe('(none)');
      child.kill('SIGTERM');
      await once(child, 'exit');
      expect(get('public.utf8-plain-text')).toBe('mine');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
