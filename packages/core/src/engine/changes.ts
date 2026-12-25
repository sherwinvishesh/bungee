// What a step changed, in a few lines, worked out by comparing the screen before it with the
// screen after it. The model reads a whole screen each turn and is poor at spotting the one
// line that differs, so Bungee points at it: what appeared, what went away, what changed its
// value or state, and where the focus went. Names come from the screen, so the lines belong
// inside the screen block, never among the instructions.

import type { Snapshot, SnapshotElement } from '@bungee/driver';

/** The most lines one screen gets. */
const MAX_LINES = 8;
/** The most names listed for things that appeared or went away. */
const MAX_NAMED = 4;

const clip = (s: string, n = 60): string => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
};

const say = (e: SnapshotElement): string => `${e.role}${e.name ? ` "${clip(e.name)}"` : ''}`;

/** The same thing on two screens: its kind, its name and which of several it is. */
function keyed(elements: readonly SnapshotElement[]): Map<string, SnapshotElement> {
  const out = new Map<string, SnapshotElement>();
  const seen = new Map<string, number>();
  for (const e of elements) {
    const k = `${e.role}\u0000${e.name}`;
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    out.set(`${k}\u0000${n}`, e);
  }
  return out;
}

/** How one element differs from what it was, or nothing. A password field's contents are never compared. */
function differs(was: SnapshotElement, now: SnapshotElement): string | null {
  const parts: string[] = [];
  if (!now.secure && (was.value ?? '') !== (now.value ?? '')) parts.push(now.value ? `now reads "${clip(now.value)}"` : 'is now empty');
  if (was.checked !== now.checked && now.checked !== undefined) parts.push(now.checked === 'mixed' ? 'is now mixed' : now.checked ? 'is now on' : 'is now off');
  if (!!was.selected !== !!now.selected) parts.push(now.selected ? 'is now selected' : 'is no longer selected');
  if (was.expanded !== now.expanded && now.expanded !== undefined && was.expanded !== undefined) parts.push(now.expanded ? 'is now open' : 'is now closed');
  if (was.enabled !== now.enabled) parts.push(now.enabled ? 'can be used now' : 'is now disabled');
  return parts.length ? parts.join(', ') : null;
}

/**
 * The lines for the model, or none when the two screens show the same things. `before` is the
 * screen the last steps were chosen on, `after` the one that follows them.
 */
export function whatChanged(before: Snapshot, after: Snapshot): string[] {
  const lines: string[] = [];
  const sameWindow = (before.window?.id ?? null) === (after.window?.id ?? null);
  if ((before.app?.appId ?? null) !== (after.app?.appId ?? null)) {
    return [after.app ? `${clip(after.app.name)} is in front now${before.app ? `, not ${clip(before.app.name)}` : ''}.` : 'No app is in front now.'];
  }
  if (!sameWindow) return [after.window ? `Another window is in front now: "${clip(after.window.title, 80)}".` : 'The window is gone.'];
  if ((before.window?.title ?? '') !== (after.window?.title ?? '')) lines.push(`The window is now called "${clip(after.window?.title ?? '', 80)}".`);

  const was = keyed(before.elements);
  const now = keyed(after.elements);
  const edited: string[] = [];
  const came: SnapshotElement[] = [];
  const went: SnapshotElement[] = [];
  for (const [k, e] of now) {
    const old = was.get(k);
    if (!old) came.push(e);
    else {
      const d = differs(old, e);
      if (d) edited.push(`${e.ref} ${say(e)} ${d}.`);
    }
  }
  for (const [k, e] of was) if (!now.has(k)) went.push(e);

  const dialogBefore = before.elements.some((e) => e.inDialog);
  const dialogAfter = after.elements.some((e) => e.inDialog);
  if (dialogAfter && !dialogBefore) lines.push('A dialog opened.');
  if (dialogBefore && !dialogAfter) lines.push('The dialog closed.');

  lines.push(...edited.slice(0, MAX_LINES - 3));
  if (edited.length > MAX_LINES - 3) lines.push(`${edited.length - (MAX_LINES - 3)} more things changed their value or state.`);

  const list = (all: SnapshotElement[], withRef: boolean): string => {
    // Things with a name say more than bare containers.
    const named = [...all.filter((e) => e.name), ...all.filter((e) => !e.name)].slice(0, MAX_NAMED);
    const rest = all.length - named.length;
    return `${named.map((e) => (withRef ? `${e.ref} ${say(e)}` : say(e))).join(', ')}${rest > 0 ? `, and ${rest} more` : ''}`;
  };
  if (came.length) lines.push(`New on the screen: ${list(came, true)}.`);
  // With a list open in front, the page behind it is hidden, not gone.
  if (went.length && !after.openList) lines.push(`No longer on the screen: ${list(went, false)}.`);

  const focusWas = before.elements.find((e) => e.focused);
  const focusNow = after.elements.find((e) => e.focused);
  if (focusNow && (!focusWas || focusWas.role !== focusNow.role || focusWas.name !== focusNow.name)) lines.push(`The focus is now in ${focusNow.ref} ${say(focusNow)}.`);
  // The same things in other places: a scroll, a sort or a move. Saying "nothing changed" would be false.
  if (!lines.length && moved(before, after)) lines.push('The same things are on the screen, but not in the same places: it scrolled, or the order changed.');
  return lines.slice(0, MAX_LINES + 2);
}

/** Whether the things both screens share come in another order, or sit somewhere else. */
function moved(before: Snapshot, after: Snapshot): boolean {
  const order = (s: Snapshot): string => s.elements.map((e) => `${e.role}\u0000${e.name}`).join('\u0001');
  if (order(before) !== order(after)) return true;
  return before.elements.some((e, i) => {
    const a = e.bounds;
    const b = after.elements[i]?.bounds;
    return !!a && !!b && (Math.abs(a.x - b.x) > 1 || Math.abs(a.y - b.y) > 1);
  });
}
