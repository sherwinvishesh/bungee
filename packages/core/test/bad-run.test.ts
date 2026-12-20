import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Snapshot, SnapshotElement } from '@bungee/driver';
import { badRun, badRunText, hideSecrets, Journal, LastScreens, MemoryJournalStore, readBadRun, REPORT_SCREENS, saveReport, withNote } from '../src';

const el = (ref: string, role: string, name: string, more: Partial<SnapshotElement> = {}): SnapshotElement => ({ ref, role: role as SnapshotElement['role'], name, enabled: true, focused: false, secure: false, actions: ['press'], depth: 1, ...more });

const screen = (elements: SnapshotElement[], title = 'Lease with Dana Whitfield'): Snapshot => ({
  id: 's1',
  takenAt: 5,
  app: { appId: 'org.example.ledger', name: 'Ledger', pid: 44, frontmost: true } as Snapshot['app'],
  window: { id: 'w1', title, bounds: { x: 0, y: 0, width: 800, height: 600 } } as unknown as Snapshot['window'],
  elements,
  truncated: false,
  secureFocus: false,
  elapsedMs: 3,
});

function ranTask(): Journal {
  let t = 1000;
  const j = new Journal(new MemoryJournalStore(), () => (t += 10));
  j.startTask('t1', { request: 'write to sam@example.com that the rent is paid', provider: 'OpenAI some-model', level: 'smart', mode: 'drive' });
  const at = { app: { appId: 'org.example.ledger', name: 'Ledger' }, before: null, undo: [], reversibility: 'yes' as never };
  const one = j.intent('t1', { ...at, action: { do: 'fill', ref: 'e2', text: 'The rent is paid, love D' }, described: 'fill e2 with 24 characters', target: { ref: 'e2', role: 'textfield', name: 'Message' }, before: { value: 'an older private draft' } as never });
  j.outcome('t1', one, { ok: true, confirmed: true, after: { value: 'The rent is paid, love D' } as never });
  const two = j.intent('t1', { ...at, action: { do: 'click', ref: 'e3', name: 'Save' }, described: 'click "Save" (e3)', target: { ref: 'e3', role: 'button', name: 'Save' } });
  j.outcome('t1', two, { ok: false, reason: 'Nothing changed.' });
  j.words('t1', 'no, the blue one, call 415-555-0134', 'person');
  j.timing('t1', 'think', 1500);
  j.timing('t1', 'think', 500);
  j.endTask('t1', 'failed', 'I could not save it for sam@example.com.');
  return j;
}

const about = { bungee: '0.1.0', system: 'macOS 26.3' };

describe('hideSecrets', () => {
  it.each([
    ['mail sam@example.com now', 'mail [email] now'],
    ['key sk-proj-abcdefghijklmnop1234 here', 'key [key] here'],
    ['card 4111 1111 1111 1111 ok', 'card [number] ok'],
    ['ring +1 (415) 555-0134', 'ring [number]'],
    ['open /Users/dana/Documents/tax.pdf', 'open ~/[path]'],
    ['see https://example.com/reset?token=abc123 please', 'see example.com please'],
    ['go to 5:10 and pick 3 of 12', 'go to 5:10 and pick 3 of 12'],
    ['Invoice 1047', 'Invoice 1047'],
    ['open /Users/dana/Tax returns/2024 final.pdf now', 'open ~/[path] now'],
    ['read /Users/dana/divorce papers.pdf', 'read ~/[path]'],
    ['C:\\Users\\dana\\notes.txt', '~/[path]'],
    ['go to bank.example.com/account/99?id=abc.', 'go to bank.example.com'],
    ['http://dana:hunter2@example.com/x', 'example.com'],
    ['file:///Users/dana/diary.txt', '[link]'],
    ['the code is 482913', 'the code is [number]'],
    ['pay DE89 3704 0044 0532 0130 00', 'pay [number]'],
    ['on 2026-12-22 at 1.5', 'on 2026-12-22 at 1.5'],
    ['call ٠١٢٣٤٥٦٧٨٩', 'call [number]'],
  ])('%s', (a, b) => expect(hideSecrets(a)).toBe(b));
});

describe('a bad-run report', () => {
  const report = () => {
    const j = ranTask();
    return badRun({ task: j.task('t1')!, records: j.store.read(), about, screens: [
      { at: 1005, snap: screen([
        el('e1', 'text', 'Dana, the clinic called about your results'),
        el('e2', 'textfield', 'Message', { value: 'an older private draft' }),
        el('e3', 'button', 'Save'),
        el('e4', 'textfield', 'Password', { secure: true, value: 'hunter2' }),
        el('e5', 'row', 'Clinic, 14 March', { selected: true }),
      ]) },
    ] });
  };

  it('keeps what is needed to follow the run', () => {
    const r = report();
    expect(r.status).toBe('failed');
    expect(r.steps).toMatchObject([
      { step: 1, verb: 'fill', control: { role: 'textfield', name: 'Message' }, result: 'done', saw: 'the change' },
      { step: 2, verb: 'click', control: { role: 'button', name: 'Save' }, result: 'failed', reason: 'Nothing changed.' },
    ]);
    expect(r.time).toEqual({ think: 2000 });
    expect(r.about).toEqual({ ...about, model: 'OpenAI some-model' });
    expect(r.screens[0]).toMatchObject({ app: 'Ledger', more: false });
    expect(r.screens[0]!.elements.find((e) => e.ref === 'e3')).toMatchObject({ role: 'button', name: 'Save', actions: ['press'] });
  });

  it('leaves out what was typed, what fields held, page text, window titles and passwords', () => {
    const text = badRunText(report());
    for (const s of ['rent is paid, love', 'older private draft', 'clinic', 'Clinic', 'hunter2', 'Whitfield', 'sam@example.com', '555-0134']) expect(text).not.toContain(s);
    expect(text).toContain('[24 characters]');
    expect(text).toContain('[email]');
  });

  it('says how long hidden text was, so that a layout can be rebuilt', () => {
    const e = report().screens[0]!.elements;
    expect(e.find((x) => x.ref === 'e1')!.name).toBe('[42 characters]');
    expect(e.find((x) => x.ref === 'e2')!.value).toBe('[22 characters]');
    expect(e.find((x) => x.ref === 'e4')).not.toHaveProperty('value');
  });

  it('is exactly the text it shows', () => {
    const r = report();
    expect(readBadRun(badRunText(r))).toEqual(r);
  });

  it('keeps only the newest screens when a run was long', () => {
    const j = ranTask();
    const many = Array.from({ length: 80 }, (_, i) => ({ at: i, snap: screen([el('e1', 'button', `Page ${i}`)]) }));
    const r = badRun({ task: j.task('t1')!, records: j.store.read(), about, screens: many });
    expect(r.screens).toHaveLength(30);
    expect(r.screens.at(-1)!.elements[0]!.name).toBe('Page 79');
    expect(r.left).toBe(50);
  });

  it('hides where files are and what they are called', () => {
    const j = new Journal(new MemoryJournalStore(), () => 1);
    j.startTask('t2', { request: 'tidy up', provider: 'openai', level: 'smart', mode: 'drive' });
    const n = j.intent('t2', { action: { do: 'rename', path: '/Users/dana/Desk/divorce papers.pdf', to: 'plan.pdf' }, described: 'rename divorce papers.pdf to plan.pdf', app: null, target: null, before: null, undo: [], reversibility: 'yes' as never });
    j.outcome('t2', n, { ok: false, reason: 'There is already a file called divorce papers.pdf in /Users/dana/Desk.' });
    j.endTask('t2', 'failed', 'I could not rename divorce papers.pdf.');
    const text = badRunText(badRun({ task: j.task('t2')!, records: j.store.read(), about }));
    expect(text).not.toMatch(/divorce|dana|plan\.pdf/);
    expect(text).toContain('[file].pdf');
  });

  it('hides a headline that can be clicked, and text the summary quotes', () => {
    const j = new Journal(new MemoryJournalStore(), () => 1);
    j.startTask('t3', { request: 'note it down', provider: 'openai', level: 'smart', mode: 'drive' });
    const n = j.intent('t3', { action: { do: 'type', text: 'gate code is blue heron' }, described: 'type 23 characters', app: null, target: null, before: null, undo: [], reversibility: 'yes' as never });
    j.outcome('t3', n, { ok: true });
    j.endTask('t3', 'done', 'I wrote "gate code is blue heron" in the note.');
    const headline = 'Dana Whitfield wins the appeal after nine years in the county court';
    const r = badRun({ task: j.task('t3')!, records: j.store.read(), about, screens: [{ at: 1, snap: screen([el('e1', 'link', headline), el('e2', 'link', 'Next page')]) }] });
    expect(badRunText(r)).not.toMatch(/heron|Whitfield/);
    expect(r.screens[0]!.elements.map((e) => e.name)).toEqual([`[${headline.length} characters]`, 'Next page']);
    expect(r.steps[0]).toMatchObject({ result: 'done', saw: 'no change' });
  });

  it.each(['', 'not json', '{}', '{"report":2}', '[]'])('refuses something that is not a report: %j', (s) => {
    expect(() => readBadRun(s)).toThrow('not a Bungee report');
  });
});

describe('what the person adds', () => {
  const j = ranTask();
  const r = badRun({ task: j.task('t1')!, records: j.store.read(), about });

  it('puts their words near the top, with addresses and numbers hidden, and takes them out again', () => {
    const said = withNote(r, '  It wrote to sam@example.com twice ');
    expect(said.note).toBe('It wrote to [email] twice');
    expect(Object.keys(said).slice(0, 3)).toEqual(['report', 'about', 'note']);
    expect(withNote(said, '   ')).toEqual(r);
    expect(readBadRun(badRunText(said))).toEqual(said);
  });
});

describe('the screens held for a report', () => {
  const page = (n: number) => screen([el('e1', 'button', `Page ${n}`)]);

  it('belong to the last task only', () => {
    const s = new LastScreens();
    s.add('t1', 1, page(1));
    s.add('t1', 2, page(2));
    expect(s.of('t1').screens.map((x) => x.at)).toEqual([1, 2]);
    s.add('t2', 3, page(3));
    expect(s.of('t1')).toEqual({ screens: [], lost: 0 });
    expect(s.of('t2').screens).toHaveLength(1);
  });

  it('let the oldest go, and the report says how many', () => {
    const s = new LastScreens();
    for (let i = 0; i < REPORT_SCREENS + 7; i++) s.add('t1', i, page(i));
    const held = s.of('t1');
    expect(held.screens).toHaveLength(REPORT_SCREENS);
    expect(held.screens[0]!.at).toBe(7);
    const j = ranTask();
    expect(badRun({ task: j.task('t1')!, records: j.store.read(), about, ...held }).left).toBe(7);
  });
});

describe('saving a report', () => {
  it('writes a file only this person can read, and never over another one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bungee-report-'));
    try {
      const at = new Date(2026, 0, 5, 9, 7);
      const one = saveReport(dir, 'first', at);
      const two = saveReport(dir, 'second', at);
      expect([one, two].map((p) => basename(p))).toEqual(['bungee-report-2026-01-05-0907.json', 'bungee-report-2026-01-05-0907-2.json']);
      expect(readFileSync(one, 'utf8')).toBe('first');
      expect(statSync(one).mode & 0o777).toBe(process.platform === 'win32' ? 0o666 : 0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says so when the folder is not there', () => {
    expect(() => saveReport(join(tmpdir(), 'no-such-folder-here'), 'x')).toThrow(/ENOENT/);
  });
});
