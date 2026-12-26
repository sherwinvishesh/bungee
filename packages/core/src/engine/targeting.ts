// Turns the model's choice of target into something the driver can find again.
//
// A reference must come from the latest snapshot. A point must carry the name
// of what is there, and it snaps to the nearest visible, enabled element with
// exactly that name. Destructive labels never move far, and ties go to the
// person.

import type { Point, Rect, Snapshot, SnapshotElement, Target } from '@bungee/driver';
import type { ModelAction } from '../actions/types';
import { basic, variants } from '../gate/normalise';
import { matchLabels } from '../gate/labels';
import { plain } from '../plain';
import { INTERACTIVE } from './prompt';
import { surfaceAt } from './sight';

export type Resolution =
  | { ok: true; element: SnapshotElement | null; target: Target | null; point?: Point; snappedFrom?: Point }
  | { ok: false; problem: 'unknown-ref' | 'no-match' | 'ambiguous' | 'too-far'; message: string; candidates?: SnapshotElement[] };

/** Furthest a click on a destructive label may be moved, in points. */
export const MAX_SNAP_DESTRUCTIVE = 24;
/** Furthest any other click may be moved, in points. */
export const MAX_SNAP = 400;
/** How far from a point in a picture a control of the same name may be, in points, to be what was meant. */
const NEAR_PICTURE = 60;
/** Two candidates closer than this to each other's distance are a tie. */
const TIE_MARGIN = 4;

export function targetFor(snap: Snapshot, el: SnapshotElement): Target {
  return { snapshotId: snap.id, ref: el.ref, expect: { role: el.role, name: el.name } };
}

function distance(p: Point, r: Rect): number {
  const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.width));
  const dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.height));
  return Math.hypot(dx, dy);
}

function contains(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
}

function isDestructive(name: string): boolean {
  return matchLabels(variants(name)).length > 0;
}

/** Whether a name the model gave fits the element. Lenient: only a clear mismatch counts. */
export function nameFits(said: string, el: SnapshotElement): boolean {
  const want = basic(said);
  const names = [el.name, el.description, el.value].map((x) => basic(x ?? '')).filter((x) => x !== '');
  if (!want || !names.length) return true;
  return names.some((n) => n === want || (Math.min(n.length, want.length) >= 3 && (n.includes(want) || want.includes(n))));
}

/**
 * `focus` is where keys go now, when this batch moved focus after the screen was read
 * (a field just filled). It must be an element of `snap`. `seen` is for a point read off a
 * screenshot. In a map, a game or a drawing it is that very point: what is drawn there is not in the
 * list, so no name on the list can be right or wrong about it. The same goes for one of several
 * choices inside one control. The gate judges both the element and the name that was given. A model
 * that `insists` on something the list knows nothing about gets that point too, with no element, and
 * then the gate asks the person.
 */
export function resolveTarget(action: ModelAction, snap: Snapshot, focus: SnapshotElement | null = null, seen: { insists: boolean } | null = null): Resolution {
  const byRef = new Map(snap.elements.map((e) => [e.ref, e]));
  const ref = 'ref' in action && typeof action.ref === 'string' ? action.ref : undefined;
  if (ref !== undefined) {
    const el = byRef.get(ref);
    if (!el) return { ok: false, problem: 'unknown-ref', message: `${ref} is not on the current screen. Choose a reference from the latest list.` };
    // A model can mix up references ("e2" for the button 2). When it says what it
    // means to press and the element is called something else, nothing is pressed.
    if (action.do === 'click' && action.name && !nameFits(action.name, el)) {
      return { ok: false, problem: 'no-match', message: `${ref} is ${el.role} "${plain(el.name)}", not "${plain(action.name)}". Nothing was pressed. Use the reference of the one you mean.` };
    }
    return { ok: true, element: el, target: targetFor(snap, el) };
  }
  if (action.do === 'click' && 'x' in action) {
    const p = { x: action.x, y: action.y };
    const want = basic(action.name);
    const drawn = seen ? surfaceAt(snap, p) : null;
    // A control of that very name close by is what was meant, on a picture as anywhere.
    const named = snap.elements.filter((e) => e.bounds && e.enabled && want !== '' && basic(e.name) === want && (!drawn || (INTERACTIVE.has(e.role) && distance(p, e.bounds) <= NEAR_PICTURE)));
    if (drawn && !named.length) return { ok: true, element: drawn, target: null, point: p };
    if (named.length) {
      const ranked = named.map((e) => ({ e, d: distance(p, e.bounds as Rect) })).sort((a, b) => a.d - b.d);
      const best = ranked[0]!;
      const limit = isDestructive(action.name) ? MAX_SNAP_DESTRUCTIVE : MAX_SNAP;
      if (best.d > limit) {
        return { ok: false, problem: 'too-far', message: `The nearest "${plain(action.name)}" is ${Math.round(best.d)} points from where you pointed. Use its reference instead.` };
      }
      const ties = ranked.filter((r) => r.d - best.d < TIE_MARGIN);
      if (ties.length > 1) {
        return { ok: false, problem: 'ambiguous', message: `There are ${ties.length} elements called "${plain(action.name)}" near that point.`, candidates: ties.map((t) => t.e) };
      }
      const b = best.e.bounds as Rect;
      return { ok: true, element: best.e, target: targetFor(snap, best.e), point: { x: b.x + b.width / 2, y: b.y + b.height / 2 }, snappedFrom: p };
    }
    // Nothing with that name. Click the point itself; the gate treats an unknown target with care.
    const under = snap.elements.filter((e) => e.bounds && contains(e.bounds, p)).sort((a, b) => area(a.bounds as Rect) - area(b.bounds as Rect))[0];
    if (under && !under.enabled && basic(under.name) === want) {
      return { ok: false, problem: 'no-match', message: `"${plain(action.name)}" is disabled right now.` };
    }
    if (seen && want) {
      // "No, skip" inside one large button that reads "Welcome! Start, No, skip": that spot, not the button's middle.
      const holds = snap.elements.filter((e) => e.bounds && e.enabled && !e.secure && INTERACTIVE.has(e.role) && contains(e.bounds, p) && basic(e.name).includes(want)).sort((a, b) => area(a.bounds as Rect) - area(b.bounds as Rect))[0];
      if (holds) return { ok: true, element: holds, target: null, point: p };
      if (seen.insists && under && !INTERACTIVE.has(under.role)) return { ok: true, element: null, target: null, point: p };
    }
    if (under && under.name && !under.unnamed) {
      return { ok: false, problem: 'no-match', message: `At that point is ${under.role} "${plain(under.name)}" (${under.ref}), not "${plain(action.name)}". If that is the one you mean, press it by its reference.` };
    }
    return { ok: true, element: null, target: null, point: p };
  }
  // Actions without a target, and ref-less typing (which goes to the focused element).
  if (action.do === 'type' || action.do === 'key') {
    const f = focus ?? snap.elements.find((e) => e.focused) ?? null;
    return { ok: true, element: f, target: f ? targetFor(snap, f) : null };
  }
  return { ok: true, element: null, target: null };
}

function area(r: Rect): number {
  return r.width * r.height;
}
