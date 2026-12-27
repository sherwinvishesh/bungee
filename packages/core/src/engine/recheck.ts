// A "yes" is for what the person saw. The approval can take seconds, and the
// screen can change meanwhile: a page swaps the button, someone edits the
// recipient, a list moves its selection, a dialog rewrites its question. Before
// acting on a yes, Bungee looks again and compares.
//
// Compared: the app and window, the target itself (role, name, value, state and
// place), every field, switch and selection in the window, and the text of the
// dialog the target sits in. What cannot be seen is not compared: the inside of
// a canvas is only pixels, so a change there goes unnoticed (the click on it was
// already asked as an unidentified target).
//
// Focus is left out of that comparison: the approval window can take it. For a
// key press it is the whole question, though, since a key goes to whatever has
// the focus when it is pressed. So a key press is compared by the control it
// would press (recheckPress), and only when both looks report where the focus is.

import type { Point, Rect, Snapshot, SnapshotElement } from '@bungee/driver';
import { plain } from '../plain';

/** Roles whose content decides what a press does elsewhere in the window. */
const FIELD_ROLES = new Set(['textfield', 'textarea', 'securefield', 'searchfield', 'combobox', 'checkbox', 'switch', 'radio', 'popup', 'slider', 'stepper']);

/** Layout noise below this many points is not a move. */
const NUDGE = 3;

export interface Recheck {
  changed: boolean;
  /** Plain words for the person and the model. */
  why?: string;
}

/** Compares the screen a yes was given for with the screen now. */
export function recheckApproval(then: Snapshot, now: Snapshot, el: SnapshotElement | null, point?: Point): Recheck {
  if (now.screenLocked) return { changed: true, why: 'The screen locked.' };
  if ((then.app?.appId ?? null) !== (now.app?.appId ?? null)) return { changed: true, why: 'A different app is in front now.' };
  if ((then.window?.id ?? null) !== (now.window?.id ?? null) || (then.window?.title ?? '') !== (now.window?.title ?? '')) {
    return { changed: true, why: 'The window changed.' };
  }

  // The target.
  // The target as it was when the person was asked. `el` may come from an older look.
  const old = el ? (find(then, el) ?? el) : point ? under(then, point) : null;
  const cur = old ? (el ? find(now, old) : point ? under(now, point) : null) : null;
  if (old) {
    if (!cur) return { changed: true, why: `"${clip(old.name) || old.role}" is no longer there.` };
    if (cur.role !== old.role || cur.name !== old.name) return { changed: true, why: `"${clip(old.name) || old.role}" became "${clip(cur.name) || cur.role}".` };
    if (state(cur) !== state(old)) return { changed: true, why: `"${clip(old.name) || old.role}" changed.` };
    if (moved(old.bounds, cur.bounds)) return { changed: true, why: `"${clip(old.name) || old.role}" moved.` };
  }

  // What surrounds it.
  const a = scene(then, old);
  const b = scene(now, cur);
  // Most telling first: a thing that changed in place, then a thing that appeared
  // (a reworded dialog shows up as its new words), then a thing that went away.
  const keys = [...a.keys()];
  const edited = keys.find((k) => b.has(k) && b.get(k) !== a.get(k));
  if (edited) return { changed: true, why: describe(edited, 'edited') };
  const added = [...b.keys()].find((k) => !a.has(k));
  if (added) return { changed: true, why: describe(added, 'added') };
  const gone = keys.find((k) => !b.has(k));
  if (gone) return { changed: true, why: describe(gone, 'gone') };
  return { changed: false };
}

/** What a key press would reach on one look at the screen: the control in focus, and every control the key could press. */
export interface Reach {
  focus: SnapshotElement | null;
  pressed: SnapshotElement[];
}

/** A yes to a key press is a yes to the controls it could press then. Compares those with the ones it could press now. */
export function recheckPress(then: Reach, now: Reach): Recheck {
  // The same control: its kind, its name and its place. Two rows can each have a "Delete".
  const same = (a: SnapshotElement, b: SnapshotElement) => a.role === b.role && a.name === b.name && !moved(a.bounds, b.bounds);
  const say = (e: SnapshotElement) => `"${clip(e.name) || e.role}"`;
  // The focus is where the key goes. It is compared when both looks say where it is: the approval
  // window can hold it for a moment, and then nothing is concluded from its absence.
  if (then.focus && now.focus && !same(then.focus, now.focus)) {
    return { changed: true, why: then.focus.name === now.focus.name && then.focus.role === now.focus.role ? `The focus moved to another ${say(now.focus)}.` : `The focus moved from ${say(then.focus)} to ${say(now.focus)}.` };
  }
  // Whatever the key could press now must be something the person was asked about. This needs no
  // focus: with none reported, the key is judged by the window's default button, which was among
  // them before if it was there.
  const added = now.pressed.find((p) => !then.pressed.some((t) => same(t, p)));
  if (added) return { changed: true, why: `The key would now press ${say(added)}.` };
  return { changed: false };
}

/** The same element on a newer look, or null when it is gone. */
export function sameIn(snap: Snapshot, old: SnapshotElement): SnapshotElement | null {
  return find(snap, old);
}

/** The same element in a newer snapshot: same role and name, nearest to where it was. */
function find(snap: Snapshot, old: SnapshotElement): SnapshotElement | null {
  const same = snap.elements.filter((e) => e.role === old.role && e.name === old.name);
  if (same.length <= 1) {
    if (same[0]) return same[0];
    // Renamed in place: the element at the same reference, if it is the same kind of thing.
    const byRef = snap.elements.find((e) => e.ref === old.ref);
    return byRef && byRef.role === old.role ? byRef : null;
  }
  if (!old.bounds) return same.find((e) => e.ref === old.ref) ?? same[0] ?? null;
  const c = centre(old.bounds);
  return same.map((e) => ({ e, d: e.bounds ? dist(c, centre(e.bounds)) : Infinity })).sort((x, y) => x.d - y.d)[0]?.e ?? null;
}

/** The smallest element at a point. */
function under(snap: Snapshot, p: Point): SnapshotElement | null {
  return (
    snap.elements
      .filter((e) => e.bounds && p.x >= e.bounds.x && p.y >= e.bounds.y && p.x <= e.bounds.x + e.bounds.width && p.y <= e.bounds.y + e.bounds.height)
      .sort((x, y) => (x.bounds as Rect).width * (x.bounds as Rect).height - (y.bounds as Rect).width * (y.bounds as Rect).height)[0] ?? null
  );
}

/** Keyed facts about the window around a target. Keys hold identity; values hold state. */
function scene(snap: Snapshot, target: SnapshotElement | null | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const seen = new Map<string, number>();
  const key = (k: string) => {
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    return n === 1 ? k : `${k}#${n}`;
  };
  for (const e of snap.elements) {
    if (target && e.ref === target.ref && e.role === target.role) continue;
    if (FIELD_ROLES.has(e.role)) out.set(key(`field\u0000${e.role}\u0000${e.name}`), state(e));
    else if (e.selected === true) out.set(key(`selected\u0000${e.role}\u0000${e.name}`), 'yes');
    else if (target?.inDialog && e.inDialog && (e.role === 'text' || e.role === 'heading' || e.role === 'button')) out.set(key(`dialog\u0000${e.role}\u0000${e.name}`), state(e));
  }
  return out;
}

function state(e: SnapshotElement): string {
  return [e.secure ? (e.value ? 'filled' : '') : (e.value ?? ''), e.enabled ? '' : 'disabled', e.checked === undefined ? '' : String(e.checked), e.selected ? 'selected' : '', e.expanded === undefined ? '' : String(e.expanded)].join('\u0000');
}

function describe(k: string, how: 'edited' | 'added' | 'gone'): string {
  const [kind, role, name] = k.replace(/#\d+$/, '').split('\u0000');
  const what = name ? `"${clip(name)}"` : `a ${role}`;
  if (how === 'edited') return `${what} changed.`;
  if (how === 'added') return kind === 'selected' ? `${what} is now selected.` : kind === 'dialog' ? `The dialog now says ${what}.` : `${what} appeared.`;
  return kind === 'selected' ? `${what} is no longer selected.` : `${what} is gone.`;
}

function moved(a: Rect | undefined, b: Rect | undefined): boolean {
  if (!a || !b) return Boolean(a) !== Boolean(b);
  return Math.abs(a.x - b.x) > NUDGE || Math.abs(a.y - b.y) > NUDGE || Math.abs(a.width - b.width) > NUDGE || Math.abs(a.height - b.height) > NUDGE;
}

function centre(r: Rect): Point {
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** A name from the screen, for Bungee's own words: one line, and short. */
function clip(s: string): string {
  return plain(s, 60);
}
