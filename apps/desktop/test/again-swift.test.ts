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
    (v as? [[String]] ?? []).map { Known(role: $0[0], name: $0[1], beside: $0[2], after: $0.count > 3 ? $0[3] : "", inDialog: $0.count > 4 && $0[4] == "dialog", control: $0[0] != "text" && $0[0] != "heading") }
}
func rect(_ v: [Double]) -> CGRect { CGRect(x: v[0], y: v[1], width: v[2], height: v[3]) }
while let line = readLine() {
    let q = try! JSONSerialization.jsonObject(with: line.data(using: .utf8)!) as! [String: Any]
    if let i = q["index"] as? Int {
        print(sameOne(i, then: known(q["then"]), now: known(q["now"])).map(String.init) ?? "none")
    } else if let b = q["box"] as? [Double] {
        print(leftBox(rect(q["frame"] as! [Double]), rect(b)) ? "left" : "in")
    } else {
        print(inView(rect(q["frame"] as! [Double]), edges: (q["edges"] as! [[Double]]).map(rect), sliver: CGFloat(q["sliver"] as? Double ?? 0)))
    }
}
`;

type Seen = [role: string, name: string, beside: string, after?: string, where?: 'dialog' | ''];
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

  it('needs the text on both sides to be the same, for a button that comes before its own text', () => {
    // Rows drawn button first: the text before a button is the row above's.
    const first = (who: string, above: string): Seen[] => [['button', 'Delete', above, who], ['text', who, '']];
    const then = [...first('Ann', ''), ...first('Bo', 'Ann'), ...first('Cy', 'Bo')];
    // Drawn again as Bo, Ann, Cy: the only Delete now below "Ann" is Cy's. It is not taken for Bo's.
    const now = [...first('Bo', ''), ...first('Ann', 'Bo'), ...first('Cy', 'Ann')];
    expect(again(2, then, now)).toBe('none');
    // Drawn again in the same order, it is found.
    expect(again(2, then, then.map((k) => [...k] as Seen))).toBe('2');
  });

  it('does not carry a press over to another screen: a new dialog, or controls that were not there', () => {
    const page: Seen[] = [['button', 'Continue', ''], ['textfield', 'Name', '']];
    // The same button in a dialog that has come up.
    expect(again(0, page, [['button', 'Continue', '', '', 'dialog'], ['button', 'Cancel', '', '', 'dialog']])).toBe('none');
    // The next page of a form: the same button among other fields.
    expect(again(0, page, [['button', 'Continue', ''], ['textfield', 'Card number', ''], ['textfield', 'Expiry', '']])).toBe('none');
    // The same screen drawn again, with one label that changed in place.
    expect(again(0, [...page, ['button', 'Clear all', '']], [['button', 'Continue', ''], ['textfield', 'Name', ''], ['button', 'Clear', '']])).toBe('0');
    // Rows that came with the same buttons as the others are not a new screen.
    expect(again(0, [['button', 'Save', ''], ...row('Ann')], [['button', 'Save', ''], ...row('Ann'), ...row('Bo')])).toBe('0');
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

describe.skipIf(!hasSwift)('the Mac helper: what a box on a page cuts off', () => {
  const page = [120, 223, 1100, 617];
  const list = [157, 463, 1011, 191];
  const see = (frame: number[], sliver = 1): string => ask({ frame, edges: [page, list], sliver });

  it('leaves out what is squashed to a sliver at the edge of the page or of a list in it', () => {
    expect(see([158, 653, 994, 1])).toBe('cutOff');
    expect(see([158, 463, 994, 1])).toBe('cutOff');
    expect(see([300, 223, 60, 1])).toBe('cutOff');
    expect(see([157, 480, 1, 40])).toBe('cutOff');
    expect(see([158, 653, 994, 0])).toBe('cutOff');
  });

  it('keeps what shows, even in part, a thin line in the middle, and words kept for screen readers', () => {
    expect(see([158, 644, 994, 10])).toBe('yes');
    expect(see([158, 550, 994, 1])).toBe('yes');
    expect(see([158, 653, 1, 1])).toBe('yes');
  });

  it('knows a row that has left its list from one that shows in part', () => {
    const at = (y: number, height: number): string => ask({ frame: [158, y, 994, height], box: list });
    expect(at(374, 49)).toBe('left');
    expect(at(654, 50)).toBe('left');
    expect(at(463, 17)).toBe('in');
    expect(at(640, 50)).toBe('in');
  });

  it('changes nothing while it is not being tried', () => {
    expect(see([158, 653, 994, 1], 0)).toBe('yes');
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
