import { describe, expect, it } from 'vitest';
import type { Snapshot, SnapshotElement } from '@bungee/driver';
import { whatChanged } from '../src/engine/changes';

const el = (ref: string, role: string, name: string, more: Partial<SnapshotElement> = {}): SnapshotElement =>
  ({ ref, role, name, enabled: true, focused: false, secure: false, actions: [], depth: 1, ...more }) as SnapshotElement;

const snap = (elements: SnapshotElement[], more: Partial<Snapshot> = {}): Snapshot =>
  ({ id: 's', takenAt: 0, app: { appId: 'a', name: 'Ledgerline' }, window: { id: 'w1', title: 'Members' }, elements, truncated: false, ...more }) as unknown as Snapshot;

describe('what a step changed', () => {
  it('says nothing when the two screens show the same things', () => {
    const a = [el('e1', 'button', 'Pin'), el('e2', 'text', 'Farid Nasser')];
    expect(whatChanged(snap(a), snap(a.map((e) => ({ ...e }))))).toEqual([]);
  });

  it('names what changed its state, by the reference it has now', () => {
    const before = snap([el('e1', 'button', 'Pin'), el('e2', 'button', 'Pin'), el('e3', 'checkbox', 'Weekly summary', { checked: false }), el('e4', 'textfield', 'Name', { value: '' })]);
    const after = snap([el('e7', 'button', 'Pin'), el('e8', 'button', 'Pin', { enabled: false }), el('e9', 'checkbox', 'Weekly summary', { checked: true }), el('e10', 'textfield', 'Name', { value: 'Ada' })]);
    expect(whatChanged(before, after)).toEqual(['e8 button "Pin" is now disabled.', 'e9 checkbox "Weekly summary" is now on.', 'e10 textfield "Name" now reads "Ada".']);
  });

  it('lists what appeared and what went away, a few by name and the rest by number', () => {
    const before = snap([el('e1', 'button', 'Save'), el('e2', 'text', 'Draft')]);
    const rows = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((n, i) => el(`e${i + 2}`, 'row', n));
    const out = whatChanged(before, snap([el('e1', 'button', 'Save'), ...rows]));
    expect(out).toContain('New on the screen: e2 row "One", e3 row "Two", e4 row "Three", e5 row "Four", and 2 more.');
    expect(out).toContain('No longer on the screen: text "Draft".');
  });

  it('says when a dialog opened, when the window changed, and where the focus went', () => {
    const base = [el('e1', 'button', 'Close')];
    expect(whatChanged(snap(base), snap([...base, el('e2', 'button', 'Replace', { inDialog: true })]))[0]).toBe('A dialog opened.');
    expect(whatChanged(snap(base), snap(base, { window: { id: 'w2', title: 'Prices' } } as Partial<Snapshot>))).toEqual(['Another window is in front now: "Prices".']);
    expect(whatChanged(snap(base), snap(base, { app: { appId: 'b', name: 'Paperdesk' } } as Partial<Snapshot>))).toEqual(['Paperdesk is in front now, not Ledgerline.']);
    expect(whatChanged(snap([el('e1', 'textfield', 'Name', { focused: true }), el('e2', 'textfield', 'Email')]), snap([el('e1', 'textfield', 'Name'), el('e2', 'textfield', 'Email', { focused: true })]))).toEqual(['The focus is now in e2 textfield "Email".']);
  });

  it('never compares what is in a password field', () => {
    const before = snap([el('e1', 'securefield', 'Password', { secure: true, value: '' })]);
    const after = snap([el('e1', 'securefield', 'Password', { secure: true, value: 'hunter2' })]);
    expect(whatChanged(before, after)).toEqual([]);
  });

  it('keeps to a few lines however much changed', () => {
    const many = (v: string) => Array.from({ length: 40 }, (_, i) => el(`e${i + 1}`, 'textfield', `Field ${i + 1}`, { value: v }));
    const out = whatChanged(snap(many('a')), snap(many('b')));
    expect(out.length).toBeLessThanOrEqual(10);
    expect(out.at(-1)).toMatch(/more things changed/);
  });

  it('does not call a scroll, a sort or a move "nothing": the same things in other places', () => {
    const at = (y: number) => ({ bounds: { x: 10, y, width: 100, height: 20 } });
    // A sort: the same rows in another order.
    const before = snap([el('e1', 'row', 'Clay planter', at(40)), el('e2', 'row', 'Brass hook', at(60)), el('e3', 'row', 'Cork board', at(80))]);
    const sorted = snap([el('e1', 'row', 'Brass hook', at(40)), el('e2', 'row', 'Clay planter', at(60)), el('e3', 'row', 'Cork board', at(80))]);
    expect(whatChanged(before, sorted)).toEqual(['The same things are on the screen, but not in the same places: it scrolled, or the order changed.']);
    // A scroll: the same things, each a little higher.
    const scrolled = snap(before.elements.map((e) => ({ ...e, bounds: { ...e.bounds!, y: e.bounds!.y - 20 } })));
    expect(whatChanged(before, scrolled)).toHaveLength(1);
    // Nothing moved: still nothing to say.
    expect(whatChanged(before, snap(before.elements.map((e) => ({ ...e }))))).toEqual([]);
  });

  it('does not say the page went away while a list is open in front of it', () => {
    const before = snap([el('e1', 'popup', 'Team'), el('e2', 'button', 'Save'), el('e3', 'text', 'Rota')]);
    const open = snap([el('e1', 'option', 'Day'), el('e2', 'option', 'Night')], { openList: 'place' } as Partial<Snapshot>);
    const out = whatChanged(before, open);
    expect(out.join(' ')).toContain('New on the screen');
    expect(out.join(' ')).not.toContain('No longer on the screen');
  });
});
