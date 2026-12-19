// Muting what is playing while the person talks (Sound.swift), compiled on its own with a
// pretend sound output and run. The computer's real sound is never touched. Only on a Mac
// with the Swift compiler; skipped elsewhere.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const source = join(__dirname, '..', 'native', 'macos', 'Sources', 'Sound.swift');
const hasSwift = process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' }).status === 0;
const dir = mkdtempSync(join(tmpdir(), 'bungee-quiet-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const DRIVER = `
final class Pretend: SoundOutput, @unchecked Sendable {
    var on = true, mute: Bool? = false, vol: [UInt32: Float32] = [1: 0.5, 2: 0.25]
    func playing() -> UInt32? { on ? 7 : nil }
    func muted(_ d: UInt32) -> Bool? { mute }
    func setMuted(_ d: UInt32, _ on: Bool) -> Bool { mute = on; return true }
    func volumes(_ d: UInt32) -> [UInt32: Float32] { vol }
    func setVolume(_ d: UInt32, _ p: UInt32, _ to: Float32) -> Bool { vol[p] = to; return true }
}
let out = Pretend()
var quiet = Quiet(out, longest: 0.4)
var was: [String: Any]?
while let line = readLine() {
    switch line {
    case "silent": out.on = false
    case "no-mute": out.mute = nil
    case "mute": out.mute = true
    case "unmute": out.mute = false
    case "turn-up": out.vol[1] = 0.9
    case "hold": let r = quiet.hold(); was = r ?? was; print(r == nil ? "nothing" : "held", terminator: " ")
    case "release": quiet.restore()
    case "new-helper": quiet = Quiet(out, longest: 60)
    case "release-from": quiet.restore(from: was)
    case "wait": Thread.sleep(forTimeInterval: 0.9)
    default: print("?", terminator: " ")
    }
}
print(out.mute.map { $0 ? "muted" : "sound" } ?? "\\(out.vol[1]!)/\\(out.vol[2]!)")
`;

let binary = '';
function run(...steps: string[]): string {
  if (!binary) {
    writeFileSync(join(dir, 'main.swift'), `import Foundation\n${DRIVER}`);
    binary = join(dir, 'quiet');
    execFileSync('xcrun', ['swiftc', '-swift-version', '5', '-o', binary, source, join(dir, 'main.swift')], { stdio: 'pipe', timeout: 120_000 });
  }
  return execFileSync(binary, { input: `${steps.join('\n')}\n`, encoding: 'utf8' }).trim();
}

describe.skipIf(!hasSwift)('quiet while the person talks', () => {
  it('mutes while the key is held and puts the sound back after', { timeout: 150_000 }, () => {
    expect(run('hold')).toBe('held muted');
    expect(run('hold', 'release')).toBe('held sound');
    expect(run('hold', 'hold', 'release')).toBe('held held sound');
  });

  it('touches nothing when nothing plays, or when it was muted already', () => {
    expect(run('silent', 'hold', 'release')).toBe('nothing sound');
    expect(run('mute', 'hold', 'release')).toBe('nothing muted');
  });

  it('uses the volume where there is no mute, and puts each side back', () => {
    expect(run('no-mute', 'hold')).toBe('held 0.0/0.0');
    expect(run('no-mute', 'hold', 'release')).toBe('held 0.5/0.25');
  });

  it('leaves a change the person made meanwhile', () => {
    expect(run('hold', 'unmute', 'release')).toBe('held sound');
    expect(run('no-mute', 'hold', 'turn-up', 'release')).toBe('held 0.9/0.25');
  });

  it('puts the sound back by itself when nobody asks, and only once', () => {
    expect(run('hold', 'wait')).toBe('held sound');
    expect(run('hold', 'release', 'mute', 'wait')).toBe('held muted');
  });

  it('a new helper can put back what one that stopped had muted', () => {
    expect(run('hold', 'new-helper', 'release')).toBe('held muted');
    expect(run('hold', 'new-helper', 'release-from')).toBe('held sound');
  });
});
