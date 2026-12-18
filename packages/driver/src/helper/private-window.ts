/**
 * Private and incognito browser windows, recognised from what the window shows.
 *
 * macOS has no system flag for a private window, so the helper cannot report one. Browsers do
 * mark them where a person can see it: Firefox and others add "Private Browsing" or "Incognito"
 * to the window title, and Chromium browsers (Chrome, Edge, Brave, Arc and others) show an
 * "Incognito", "InPrivate" or "Private" badge in the toolbar. Either is taken as private.
 * A false alarm only hides a window from Bungee; a miss would let a private page out, so the
 * checks lean towards hiding. Safari's private windows carry neither mark and are not caught.
 */

import type { Rect, SnapshotElement, WindowInfo } from '../types';

/** A title that ends in a browser's private-window mark: "… — Private Browsing", "… - Incognito", "… (InPrivate)". */
const PRIVATE_TITLE = /(?:^|[\s\-–—|(:])(?:private browsing|incognito|inprivate|private window)\)?\s*$/i;

/** The badge Chromium browsers put in the toolbar of a private window. */
const PRIVATE_BADGE = /^(?:incognito|inprivate|private|private window|tor window)$/i;

/** How far below the top of the window a toolbar badge can sit, in points. */
const TOOLBAR_DEPTH = 130;

export function privateTitle(title: string | null | undefined): boolean {
  return !!title && PRIVATE_TITLE.test(title.trim());
}

function inToolbar(b: Rect | undefined, win: Rect | undefined): boolean {
  if (!b || !win) return false;
  return b.y >= win.y - 2 && b.y + b.height <= win.y + TOOLBAR_DEPTH;
}

/** Whether a window looks private, from its title and, when a snapshot has them, its toolbar buttons. */
export function looksPrivate(win: Pick<WindowInfo, 'title' | 'bounds'> | null | undefined, elements: readonly SnapshotElement[] = []): boolean {
  if (!win) return false;
  if (privateTitle(win.title)) return true;
  const byRef = new Map(elements.map((e) => [e.ref, e]));
  // A page can have its own "Private" button near the top; only the browser's own toolbar counts.
  const inPage = (e: SnapshotElement): boolean => {
    for (let p = e.parent ? byRef.get(e.parent) : undefined, hops = 0; p && hops < 64; p = p.parent ? byRef.get(p.parent) : undefined, hops++) if (p.role === 'webarea') return true;
    return false;
  };
  return elements.some((e) => (e.role === 'button' || e.role === 'popup') && PRIVATE_BADGE.test(e.name.trim()) && inToolbar(e.bounds, win.bounds) && !inPage(e));
}
