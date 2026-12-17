// Snap back table row "deleted files" on this Mac (brief section 14.2/14.6): Bungee's
// file tools move a test file and a test folder from ./sandbox to the real bin through
// the desktop helper, then snap back puts each one back with the same contents.
//
// Nothing on the screen is touched; only Bungee's own test items enter and leave the bin.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FileTools, Vault, type Bin, type FileUndo } from '@bungee/core';
import { HelperDriver } from '@bungee/driver';
import { ENABLED } from './harness';

const ROOT = resolve(__dirname, '../../../..');
const HELPER = join(ROOT, 'build', 'helper', 'bungee-helper');
const run = ENABLED && process.platform === 'darwin' && existsSync(HELPER);

describe.runIf(run)('the macOS bin, through the helper', () => {
  let d: HelperDriver;
  let dir: string;
  let vaultDir: string;
  let tools: FileTools;
  /** Items this test put in the bin and has not yet taken back. */
  const inBin = new Map<string, string>();

  beforeAll(async () => {
    d = new HelperDriver({ command: HELPER, platform: 'darwin' });
    await d.start();
    mkdirSync(join(ROOT, 'sandbox'), { recursive: true });
    dir = mkdtempSync(join(ROOT, 'sandbox', 'bin-e2e-'));
    vaultDir = mkdtempSync(join(tmpdir(), 'bungee-vault-e2e-'));
    const bin: Bin = {
      put: async (p) => {
        const r = await d.trash(p);
        if (r.binPath) inBin.set(r.binPath, p);
        return r;
      },
      restore: async (b, to) => {
        await d.untrash(b, to);
        inBin.delete(b);
      },
    };
    tools = new FileTools({ bin, vault: new Vault({ dir: vaultDir }), home: homedir() });
  });

  afterAll(async () => {
    // Anything a failed step left in the bin comes back, so the bin ends as it started.
    for (const [b, to] of inBin) await d.untrash(b, to).catch(() => undefined);
    await d?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
    if (vaultDir) rmSync(vaultDir, { recursive: true, force: true });
  });

  async function binAndBack(path: string) {
    const planned = await tools.plan({ do: 'bin', path }, [dir]);
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    const done = await tools.perform(planned.plan, null);
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.confirmed).toBe(true);
    expect(existsSync(path)).toBe(false);
    const undo = done.undo[0] as Extract<FileUndo, { kind: 'file-unbin' }>;
    expect(undo.kind).toBe('file-unbin');
    expect(undo.binPath).toMatch(/\/\.Trash(es)?\//);
    expect(existsSync(undo.binPath!)).toBe(true);
    const back = await tools.reverse(undo);
    expect(back.result).toBe('reversed');
    expect(existsSync(undo.binPath!)).toBe(false);
    // A second snap back finds it already in place.
    expect((await tools.reverse(undo)).result).toBe('already');
  }

  it('puts a binned file back, byte for byte', async () => {
    const f = join(dir, 'notes.txt');
    const body = `Bungee bin test ${Date.now()}\n`;
    writeFileSync(f, body);
    await binAndBack(f);
    expect(readFileSync(f, 'utf8')).toBe(body);
  });

  it('puts a binned folder back with everything in it', async () => {
    const f = join(dir, 'Old drafts');
    mkdirSync(join(f, 'inner'), { recursive: true });
    writeFileSync(join(f, 'one.txt'), 'one');
    writeFileSync(join(f, 'inner', 'two.txt'), 'two');
    await binAndBack(f);
    expect(readFileSync(join(f, 'one.txt'), 'utf8')).toBe('one');
    expect(readFileSync(join(f, 'inner', 'two.txt'), 'utf8')).toBe('two');
  });

  it('does not overwrite something new in the old place', async () => {
    const f = join(dir, 'report.txt');
    writeFileSync(f, 'first');
    const planned = await tools.plan({ do: 'bin', path: f }, [dir]);
    if (!planned.ok) throw new Error(planned.why);
    const done = await tools.perform(planned.plan, null);
    if (!done.ok) throw new Error(done.why);
    writeFileSync(f, 'the person made a new one');
    const back = await tools.reverse(done.undo[0] as FileUndo);
    expect(back.result).toBe('conflict');
    expect(readFileSync(f, 'utf8')).toBe('the person made a new one');
    // Once the new one is gone, the old one comes back, and the bin is left as it was.
    rmSync(f);
    expect((await tools.reverse(done.undo[0] as FileUndo)).result).toBe('reversed');
    expect(readFileSync(f, 'utf8')).toBe('first');
  });

  it('the helper takes items only out of the bin', async () => {
    const f = join(dir, 'not-in-bin.txt');
    writeFileSync(f, 'x');
    await expect(d.untrash(f, join(dir, 'elsewhere.txt'))).rejects.toThrow();
    await expect(d.untrash('relative/.Trash/x', join(dir, 'y'))).rejects.toThrow();
    expect(existsSync(join(dir, 'elsewhere.txt'))).toBe(false);
  });
});
