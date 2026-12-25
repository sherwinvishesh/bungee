// The helper's rules for writing and reading the date of a native date field, compiled on their own.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const source = join(__dirname, '..', 'native', 'macos', 'Sources', 'Dates.swift');
const hasSwift = process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' }).status === 0;
const dir = mkdtempSync(join(tmpdir(), 'bungee-dates-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeAll(() => {
  if (!hasSwift) return;
  writeFileSync(join(dir, 'main.swift'), DRIVER);
  execFileSync('xcrun', ['swiftc', '-swift-version', '5', '-o', join(dir, 'dates'), source, join(dir, 'main.swift')], { stdio: 'pipe', timeout: 240_000 });
}, 260_000);

const DRIVER = `import Foundation
let zone = TimeZone(identifier: "Europe/Paris")!
let now = ISO8601DateFormatter().date(from: "2027-02-14T08:45:30Z")!
while let line = readLine() {
    let q = try! JSONSerialization.jsonObject(with: line.data(using: .utf8)!) as! [String: Any]
    let parts = DateParts(bits: q["bits"] as? Int)
    let d = dateFrom(q["text"] as! String, now: now, parts, zone: zone)
    print("\\(parts.form)|\\(dateText(now, parts, zone: zone))|\\(d.map { dateText($0, DateParts(bits: 0xEE), zone: zone) } ?? "no")")
}
`;
const DAY = 0xe0;
const CLOCK = 0x0c;
const ask = (bits: number, text: string) => {
  const [form, shown, set] = execFileSync(join(dir, 'dates'), { input: `${JSON.stringify({ bits, text })}\n`, encoding: 'utf8' }).trim().split('|');
  return { form, shown, set };
};

describe.skipIf(!hasSwift)('the Mac helper: native date fields', () => {
  it('shows the parts a field has, and how to write them', () => {
    expect(ask(DAY, '')).toMatchObject({ form: 'YYYY-MM-DD', shown: '2027-02-14' });
    expect(ask(CLOCK, '')).toMatchObject({ form: 'HH:MM', shown: '09:45' });
    expect(ask(DAY | CLOCK, '')).toMatchObject({ form: 'YYYY-MM-DD HH:MM', shown: '2027-02-14 09:45' });
    expect(ask(DAY | 0x0e, '')).toMatchObject({ form: 'YYYY-MM-DD HH:MM:SS', shown: '2027-02-14 09:45:30' });
    expect(ask(0xc0, '')).toMatchObject({ form: 'YYYY-MM', shown: '2027-02' });
  });

  it('sets what is given and keeps the rest', () => {
    expect(ask(DAY, '2027-04-16').set).toBe('2027-04-16 09:45:30');
    expect(ask(CLOCK, '18:05').set).toBe('2027-02-14 18:05:00');
    expect(ask(DAY | CLOCK, '2028-02-29 07:00').set).toBe('2028-02-29 07:00:00');
    expect(ask(DAY | CLOCK, '2028-02-29T07:00').set).toBe('2028-02-29 07:00:00');
  });

  it('refuses what is no such date, and does not guess', () => {
    for (const text of ['', '04/05/2027', '16 April', '2027-02-31', '2027-13-01', '27-04-16', '2027-04', '2027-04-16 09:00', '2027-04-16 2027-04-17']) expect(ask(DAY, text).set, text).toBe('no');
    expect(ask(CLOCK, '25:00').set).toBe('no');
    expect(ask(CLOCK, '2027-04-16').set).toBe('no');
  });
});
