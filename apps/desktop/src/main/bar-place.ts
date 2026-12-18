// Where the bar's window goes. The pill sits at the bottom centre of a display,
// just above the Dock, and every state grows from that point: up and out to
// both sides, so nothing jumps around as it changes.

import { LIMITS } from '../shared/ipc';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The point the window grows from: the middle of its bottom edge, in screen points. */
export interface Anchor {
  display: number;
  x: number;
  bottom: number;
}

/** How far above the bottom of the work area (the top of the Dock, when it shows) the pill sits. */
export const BAR_GAP = 14;

export function anchorIn(display: number, workArea: Rect): Anchor {
  return { display, x: workArea.x + workArea.width / 2, bottom: workArea.y + workArea.height - BAR_GAP };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The window's bounds for content of this size: the page's own measurement, kept
 * within Bungee's limits and the work area, centred on the anchor and standing on it.
 */
export function barBounds(a: Anchor, size: { width: number; height: number }, workArea: Rect): Rect {
  const width = Math.round(clamp(size.width, LIMITS.widthMin, Math.min(LIMITS.widthMax, workArea.width)));
  const height = Math.round(clamp(size.height, LIMITS.heightMin, Math.min(LIMITS.heightMax, workArea.height - BAR_GAP)));
  // Kept on the display even when the anchor is close to an edge.
  const x = Math.round(clamp(a.x - width / 2, workArea.x, workArea.x + workArea.width - width));
  const y = Math.round(clamp(a.bottom - height, workArea.y, workArea.y + workArea.height - height));
  return { x, y, width, height };
}
