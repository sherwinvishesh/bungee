// The Mac helper's rule for typing (Typing.swift), compiled on its own and run against a pretend form:
// the place the keys land is looked at before each one, and nothing goes into a password field.
// Only on a Mac with the Swift compiler; skipped elsewhere.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const source = join(__dirname, '..', 'native', 'macos', 'Sources', 'Typing.swift');
const hasSwift = process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' }).status === 0;
const dir = mkdtempSync(join(tmpdir(), 'bungee-typing-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Each line is a request: the text, whether it goes one character at a time, and what happens in the form. */
const DRIVER = `import Foundation
struct Ask: Decodable { let text: String; let oneByOne: Bool; let jumpAfter: Int?; let stopAfter: Int?; let leaveAfter: Int? }
while let line = readLine() {
    let a = try! JSONDecoder().decode(Ask.self, from: Data(line.utf8))
    var fields = ["", ""], at = 0, sent = 0  // the second field is a password
    let halt = typeLooking(typedPieces(a.text, oneByOne: a.oneByOne), look: { _ in
        if let n = a.stopAfter, sent >= n { return .stopped }
        if let n = a.leaveAfter, sent >= n { return .otherApp }
        return at == 1 ? .secure : nil
    }) { piece in
        switch piece {
        case .tab, .enter: at = 1
        case .text(let u): fields[at] += String(decoding: u, as: UTF16.self)
        }
        sent += piece.length
        if let n = a.jumpAfter, sent >= n { at = 1 }
    }
    let out: [String: Any] = ["name": fields[0], "password": fields[1], "why": halt?.why.rawValue ?? "", "typed": halt?.typed ?? sent]
    print(String(data: try! JSONSerialization.data(withJSONObject: out), encoding: .utf8)!)
}
`;

beforeAll(() => {
  if (!hasSwift) return;
  writeFileSync(join(dir, 'main.swift'), DRIVER);
  execFileSync('xcrun', ['swiftc', '-swift-version', '5', '-o', join(dir, 'typing'), source, join(dir, 'main.swift')], { stdio: 'pipe', timeout: 240_000 });
}, 260_000);

const type = (text: string, o: { oneByOne?: boolean; jumpAfter?: number; stopAfter?: number; leaveAfter?: number } = {}) =>
  JSON.parse(execFileSync(join(dir, 'typing'), { input: `${JSON.stringify({ text, oneByOne: true, ...o })}\n`, encoding: 'utf8' })) as { name: string; password: string; why: string; typed: number };

describe.skipIf(!hasSwift)('the Mac helper: typing looks where each key would land', () => {
  it('types plain text whole, one character or a run at a time', () => {
    for (const oneByOne of [true, false]) expect(type('Mira Costa, café 👩‍👩‍👧 naïve', { oneByOne })).toEqual({ name: 'Mira Costa, café 👩‍👩‍👧 naïve', password: '', why: '', typed: 24 });
  });

  it('types nothing after a Tab or Enter that leads to a password field', () => {
    for (const oneByOne of [true, false]) {
      expect(type('mira\thunter2', { oneByOne })).toEqual({ name: 'mira', password: '', why: 'secure', typed: 5 });
      expect(type('mira\nhunter2', { oneByOne })).toMatchObject({ password: '', why: 'secure' });
      expect(type('mira\r\nhunter2', { oneByOne })).toMatchObject({ password: '', why: 'secure', typed: 5 });
    }
  });

  it('types nothing more when the page moves on to a password field by itself', () => {
    expect(type('123456789', { jumpAfter: 4 })).toEqual({ name: '1234', password: '', why: 'secure', typed: 4 });
  });

  it('ends at once when the person stops Bungee, or another app comes to the front', () => {
    expect(type('a long sentence', { stopAfter: 6 })).toMatchObject({ name: 'a long', why: 'stopped', typed: 6 });
    expect(type('a long sentence', { leaveAfter: 1 })).toMatchObject({ name: 'a', why: 'otherApp', typed: 1 });
  });
});
