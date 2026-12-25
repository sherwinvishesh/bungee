// The helper's rule for "open this folder", compiled on its own: only a folder is opened that way.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const source = join(__dirname, '..', 'native', 'macos', 'Sources', 'Folders.swift');
const hasSwift = process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' }).status === 0;
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bungee-folders-')));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const DRIVER = `import Foundation
while let line = readLine() {
    let (folder, why) = folderAt(line)
    print(folder.map { "open|" + $0 } ?? "no|" + (why ?? ""))
}
`;

beforeAll(() => {
  if (!hasSwift) return;
  mkdirSync(join(dir, 'Reports'));
  mkdirSync(join(dir, 'Tool.app', 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(join(dir, 'run.command'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(join(dir, 'notes.txt'), 'a');
  symlinkSync(join(dir, 'Reports'), join(dir, 'to-folder'));
  symlinkSync(join(dir, 'run.command'), join(dir, 'to-script'));
  symlinkSync(join(dir, 'Tool.app'), join(dir, 'to-program'));
  writeFileSync(join(dir, 'main.swift'), DRIVER);
  execFileSync('xcrun', ['swiftc', '-swift-version', '5', '-o', join(dir, 'folders'), source, join(dir, 'main.swift')], { stdio: 'pipe', timeout: 240_000 });
}, 260_000);

const ask = (name: string) => {
  const [verdict, rest] = execFileSync(join(dir, 'folders'), { input: `${join(dir, name)}\n`, encoding: 'utf8' }).trim().split('|');
  return { verdict, rest };
};

describe.skipIf(!hasSwift)('the Mac helper: what "open this folder" will open', () => {
  it('opens a folder, and a link to one as the folder it leads to', () => {
    // The system may write the same place with or without its /private prefix.
    for (const name of ['Reports', 'to-folder']) {
      const got = ask(name);
      expect(got.verdict).toBe('open');
      expect(realpathSync(got.rest!)).toBe(join(dir, 'Reports'));
    }
  });

  it('refuses a script and any other file', () => {
    expect(ask('run.command')).toMatchObject({ verdict: 'no', rest: expect.stringContaining('a file, not a folder') });
    expect(ask('notes.txt')).toMatchObject({ verdict: 'no', rest: expect.stringContaining('a file, not a folder') });
  });

  it("refuses a program's bundle, which is a folder on disk", () => {
    expect(ask('Tool.app')).toMatchObject({ verdict: 'no', rest: expect.stringContaining('a program or a bundle') });
  });

  it('judges a link by where it leads', () => {
    expect(ask('to-script').verdict).toBe('no');
    expect(ask('to-program').verdict).toBe('no');
  });

  it('says so when nothing is there', () => {
    expect(ask('gone')).toMatchObject({ verdict: 'no', rest: expect.stringContaining('no folder at that path') });
  });
});
