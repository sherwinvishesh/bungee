// The helper's rules for knowing a control again and for what is in view, compiled on their own.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const source = join(__dirname, '..', 'native', 'macos', 'Sources', 'Again.swift');
const hasSwift = process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' }).status === 0;
const dir = mkdtempSync(join(tmpdir(), 'bungee-again-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeAll(() => {
  if (!hasSwift) return;
  writeFileSync(join(dir, 'main.swift'), `import CoreGraphics\nimport Foundation\n${DRIVER}`);
  execFileSync('xcrun', ['swiftc', '-swift-version', '5', '-o', join(dir, 'again'), source, join(dir, 'main.swift')], { stdio: 'pipe', timeout: 120_000 });
}, 150_000);

const DRIVER = `
func known(_ v: Any?) -> [Known] {
    (v as? [[String]] ?? []).map { Known(role: $0[0], name: $0[1], beside: $0[2]) }
}
func rect(_ v: [Double]) -> CGRect { CGRect(x: v[0], y: v[1], width: v[2], height: v[3]) }
while let line = readLine() {
    let q = try! JSONSerialization.jsonObject(with: line.data(using: .utf8)!) as! [String: Any]
    if let i = q["index"] as? Int {
        print(sameOne(i, then: known(q["then"]), now: known(q["now"])).map(String.init) ?? "none")
    } else {
        print(inView(rect(q["frame"] as! [Double]), edges: (q["edges"] as! [[Double]]).map(rect)))
    }
}
`;

type Seen = [role: string, name: string, beside: string];
const ask = (q: object): string => execFileSync(join(dir, 'again'), { input: `${JSON.stringify(q)}\n`, encoding: 'utf8' }).trim();
const again = (index: number, then: Seen[], now: Seen[]): string => ask({ index, then, now });

describe.skipIf(!hasSwift)('the Mac helper: finding a control again', () => {
  const row = (who: string): Seen[] => [['text', who, ''], ['button', 'Delete', who]];

  it('takes the only control with that role and name, wherever it is now', () => {
    expect(again(0, [['button', 'Save', 'Draft 1']], [['text', 'Draft 2', ''], ['button', 'Save', 'Draft 2']])).toBe('1');
  });

  it('does not take a control of another kind, or one that has gone', () => {
    expect(again(0, [['button', 'Save', '']], [['link', 'Save', '']])).toBe('none');
    expect(again(0, [['button', 'Save', '']], [])).toBe('none');
  });

  it('tells rows apart by the text beside them, also when they have moved', () => {
    expect(again(1, [...row('Ann'), ...row('Bo')], [...row('Cy'), ...row('Bo'), ...row('Ann')])).toBe('5');
  });

  it('never takes the button of another row because its own row has gone', () => {
    expect(again(1, [...row('Ann'), ...row('Bo')], row('Bo'))).toBe('none');
    expect(again(1, [...row('Ann'), ...row('Bo')], [...row('Cy'), ...row('Bo')])).toBe('none');
  });

  it('gives up when nothing tells two controls apart, or the control has no name', () => {
    expect(again(0, [['button', 'Delete', ''], ['button', 'Delete', '']], [['button', 'Delete', ''], ['button', 'Delete', '']])).toBe('none');
    expect(again(1, [...row('Ann'), ...row('Ann')], [...row('Ann'), ...row('Ann')])).toBe('none');
    expect(again(0, [['button', '', 'Ann']], [['button', '', 'Ann']])).toBe('none');
  });
});

describe.skipIf(!hasSwift)('the Mac helper: what is in view on a page', () => {
  const page = [0, 100, 800, 600];
  const see = (frame: number[], ...edges: number[][]): string => ask({ frame, edges: edges.length ? edges : [page] });

  it('sees anything that has a size', () => {
    expect(see([10, 120, 200, 20])).toBe('yes');
  });

  it('knows what is squashed at an edge goes on past it', () => {
    expect(see([10, 700, 200, 0])).toBe('cutOff');
    expect(see([10, 100, 200, 0])).toBe('cutOff');
    expect(see([800, 300, 0, 20])).toBe('cutOff');
    expect(see([10, 300, 200, 0], page, [0, 200, 400, 100])).toBe('cutOff');
  });

  it('says nothing about something folded away in the middle', () => {
    expect(see([10, 400, 200, 0])).toBe('nowhere');
  });
});
