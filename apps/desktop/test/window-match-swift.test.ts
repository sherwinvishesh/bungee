// Which of the window server's windows an accessibility window is (WindowMatch.swift), compiled
// on its own and run. Two windows of one app can have the same frame, for one two full-screen
// windows on two desktops; the helper took whichever was listed first, which could be the one on
// the other desktop, and no picture can be taken of that. Only on a Mac with the Swift compiler.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const sources = join(__dirname, '..', 'native', 'macos', 'Sources');
const source = join(sources, 'WindowMatch.swift');
const hasSwift = process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' }).status === 0;
const dir = mkdtempSync(join(tmpdir(), 'bungee-window-match-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// One window per word: number,pid,layer,on|off,x,y,width,height. The first line is the frame asked for, and the pid.
const DRIVER = `
func window(_ s: Substring) -> [String: Any] {
    let p = s.split(separator: ",").map(String.init)
    let b = CGRect(x: Double(p[4])!, y: Double(p[5])!, width: Double(p[6])!, height: Double(p[7])!)
    var w: [String: Any] = [kCGWindowNumber as String: NSNumber(value: Int(p[0])!), kCGWindowOwnerPID as String: NSNumber(value: Int32(p[1])!),
                            kCGWindowLayer as String: NSNumber(value: Int(p[2])!), kCGWindowBounds as String: b.dictionaryRepresentation]
    if p[3] == "on" { w[kCGWindowIsOnscreen as String] = NSNumber(value: true) }
    return w
}
let asked = readLine()!.split(separator: ",").map { Double($0)! }
let list = (readLine() ?? "").split(separator: " ").map(window)
let n = windowWithFrame(CGRect(x: asked[0], y: asked[1], width: asked[2], height: asked[3]), pid: Int32(asked[4]), in: list)
print(n.map(String.init) ?? "none")
`;

let binary = '';
function match(frame: string, ...windows: string[]): string {
  if (!binary) {
    writeFileSync(join(dir, 'main.swift'), `import CoreGraphics\nimport Foundation\n${DRIVER}`);
    binary = join(dir, 'match');
    execFileSync('xcrun', ['swiftc', '-swift-version', '5', '-o', binary, source, join(dir, 'main.swift')], { stdio: 'pipe', timeout: 120_000 });
  }
  return execFileSync(binary, { input: `${frame}\n${windows.join(' ')}\n`, encoding: 'utf8' }).trim();
}

const FULL = '0,155,1512,827';

describe.skipIf(!hasSwift)('which window an accessibility window is', () => {
  it('takes the one on the screen when two of the app’s windows have the same frame', { timeout: 150_000 }, () => {
    // As it was on the owner’s Mac: the window on the other desktop is listed first.
    expect(match(`${FULL},91987`, '163015,91987,0,off,0,155,1512,827', '162740,91987,0,on,0,155,1512,827')).toBe('162740');
    expect(match(`${FULL},91987`, '162740,91987,0,on,0,155,1512,827', '163015,91987,0,off,0,155,1512,827')).toBe('162740');
  });

  it('takes the first when none of them is on the screen, and the front one when both are', () => {
    expect(match(`${FULL},7`, '11,7,0,off,0,155,1512,827', '12,7,0,off,0,155,1512,827')).toBe('11');
    expect(match(`${FULL},7`, '21,7,0,on,0,155,1512,827', '22,7,0,on,0,155,1512,827')).toBe('21');
  });

  it('never takes another app’s window, a window of another layer, or one of another size', () => {
    expect(match(`${FULL},7`, '31,8,0,on,0,155,1512,827')).toBe('none');
    expect(match(`${FULL},7`, '32,7,26,on,0,155,1512,827')).toBe('none');
    expect(match(`${FULL},7`, '33,7,0,on,0,33,1512,158', '34,7,0,on,0,155,1512,820')).toBe('none');
    expect(match(`${FULL},7`)).toBe('none');
  });

  it('allows the frame to be a point out, as the two lists round differently', () => {
    expect(match(`${FULL},7`, '41,7,0,on,1,154,1511,828')).toBe('41');
    expect(match(`${FULL},7`, '42,7,0,on,2,155,1512,827')).toBe('none');
  });
});

describe('the Mac helper: a window’s id', () => {
  const ax = readFileSync(join(sources, 'AX.swift'), 'utf8');
  const body = ax.slice(ax.indexOf('func windowIdOf('), ax.indexOf('\n}\n', ax.indexOf('func windowIdOf(')));

  it('asks the system for the window’s own number before it compares frames', () => {
    expect(body).toContain('axWindowNumber');
    expect(body.indexOf('axWindowNumber')).toBeLessThan(body.indexOf('windowWithFrame('));
  });

  it('looks the system’s answer up at run time, so a system without it still starts', () => {
    expect(ax).toContain('dlsym(');
    expect(ax).not.toContain('@_silgen_name("_AXUIElementGetWindow")');
  });
});
