// The helper's Option-key decisions (TalkKey.swift), compiled on their own with a small
// driver and run. Only on a Mac with the Swift compiler; skipped elsewhere.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const source = join(__dirname, '..', 'native', 'macos', 'Sources', 'TalkKey.swift');
const hasSwift = process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' }).status === 0;
const dir = mkdtempSync(join(tmpdir(), 'bungee-talkkey-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Each line: a report from the tap, and what it should send ("-" for nothing).
//   opt+  Option itself goes down       opt-  Option comes back up
//   mod+  another modifier joins        mod-  that modifier is let go (Option still down)
//   key   a key or mouse button joins   drag+ Option goes down while a mouse button is down
//   off / on  push-to-talk switched off or on
const DRIVER = `
let w = TalkKeyWatch()
w.enabled = true
while let line = readLine() {
    let r: String?
    switch line {
    case "opt+": r = w.flags(optionKey: true, option: true, others: false, blocked: false)
    case "drag+": r = w.flags(optionKey: true, option: true, others: false, blocked: true)
    case "opt-": r = w.flags(optionKey: true, option: false, others: false, blocked: false)
    case "mod+": r = w.flags(optionKey: false, option: true, others: true, blocked: false)
    case "mod-": r = w.flags(optionKey: false, option: true, others: false, blocked: false)
    case "cmd+opt+": r = w.flags(optionKey: true, option: true, others: true, blocked: false)
    case "cmd-": r = w.flags(optionKey: false, option: true, others: false, blocked: false)
    case "key": r = w.interrupted() ? "cancel" : nil
    case "off": w.enabled = false; r = nil
    case "on": w.enabled = true; r = nil
    default: r = "?"
    }
    print(r ?? "-")
}
`;

let binary = '';
function run(steps: string[]): string[] {
  if (!binary) {
    writeFileSync(join(dir, 'main.swift'), DRIVER);
    binary = join(dir, 'talkkey');
    execFileSync('xcrun', ['swiftc', '-swift-version', '5', '-o', binary, source, join(dir, 'main.swift')], { stdio: 'pipe', timeout: 120_000 });
  }
  return execFileSync(binary, { input: `${steps.join('\n')}\n`, encoding: 'utf8' }).trim().split('\n');
}

describe.skipIf(!hasSwift)('the helper’s Option key', () => {
  it('a hold on its own is talk: down, then up', { timeout: 150_000 }, () => {
    expect(run(['opt+', 'opt-'])).toEqual(['down', 'up']);
  });

  it('a key or click joining the hold cancels it once, and letting go then sends nothing', () => {
    expect(run(['opt+', 'key', 'key', 'opt-'])).toEqual(['down', 'cancel', '-', '-']);
    expect(run(['opt+', 'mod+', 'mod-', 'opt-'])).toEqual(['down', 'cancel', '-', '-']);
  });

  it('Option pressed during a drag (to copy) sends nothing at all, and the next hold works again', () => {
    expect(run(['drag+', 'key', 'opt-', 'opt+', 'opt-'])).toEqual(['-', '-', '-', 'down', 'up']);
  });

  it('Option added to a held ⌘ is a shortcut, and letting go of ⌘ does not start a hold', () => {
    expect(run(['cmd+opt+', 'cmd-', 'opt-'])).toEqual(['-', '-', '-']);
  });

  it('switched off mid-hold, nothing more is sent', () => {
    expect(run(['opt+', 'off', 'opt-', 'on', 'opt+', 'opt-'])).toEqual(['down', '-', '-', '-', 'down', 'up']);
  });
});
