// When a picture of the screen goes to the model, and what it may show.
//
// The element list is the main way Bungee sees: it is small, fast and works with
// text-only models. A screenshot is added only when the model can see and the list
// is too thin to work from, unless the person chose otherwise. This module is the
// one place that decides; the driver paints over password fields before a frame
// leaves it, and Bungee's own windows are never captured.

import type { FrameGeometry, ModelCoordinateSpace, Rect, Snapshot, SnapshotElement } from '@bungee/driver';
import { INTERACTIVE, inMenuBar } from './prompt';

/** 'when-needed': only when the element list is too thin. 'every-turn' is for measuring. */
export type ScreenshotPolicy = 'when-needed' | 'every-turn' | 'never';

export interface SightOptions {
  policy: ScreenshotPolicy;
  /** Longest edge of the picture sent, in pixels. */
  maxEdge: number;
}

export const DEFAULT_SIGHT: SightOptions = { policy: 'when-needed', maxEdge: 1280 };

/** Fewer named controls than this and the list is too thin to work from. */
const MIN_NAMED_CONTROLS = 3;
/** A drawing surface covering this share of the window needs a picture. */
const SURFACE_SHARE = 0.25;
/** What can be a map, a game, a board or a drawing without saying so. */
const MAY_BE_DRAWN: ReadonlySet<string> = new Set(['canvas', 'image', 'group', 'webarea', 'unknown', 'other']);
/** With more than this listed inside it, a part of the window is a layout, and the list describes it. */
const FEW_INSIDE = 24;
/** The share of a surface that may be covered by what is listed inside it. */
const DESCRIBED_SHARE = 0.4;

function area(r: Rect): number {
  return Math.max(r.width, 0) * Math.max(r.height, 0);
}

/**
 * A large part of the window that the list says next to nothing about: a map, a game, a board or a
 * drawing. Many of them are announced as a plain group with a few buttons on top, so it is told by
 * how much of it is described and not by its kind.
 */
export function undescribed(snap: Snapshot): SnapshotElement | null {
  const win = snap.window?.bounds;
  if (!win || area(win) <= 0) return null;
  const up = new Map(snap.elements.map((e) => [e.ref, e.parent]));
  const within = (e: SnapshotElement, box: SnapshotElement): boolean => {
    for (let at = e.parent, i = 0; at && i < 60; at = up.get(at), i++) if (at === box.ref) return true;
    return false;
  };
  const inside = (a: Rect, b: Rect) => a.x + a.width / 2 >= b.x && a.x + a.width / 2 <= b.x + b.width && a.y + a.height / 2 >= b.y && a.y + a.height / 2 <= b.y + b.height;
  for (const box of snap.elements) {
    const b = box.bounds;
    if (!b || !box.name || !MAY_BE_DRAWN.has(box.role) || area(b) < SURFACE_SHARE * area(win)) continue;
    // What lies on top of it counts as well as what is part of it: a page puts its buttons over a map.
    const parts = snap.elements.filter((e) => e !== box && e.bounds && area(e.bounds) > 0 && area(e.bounds) < 0.9 * area(b) && (within(e, box) || (e.depth >= box.depth && inside(e.bounds, b))));
    if (parts.length > FEW_INSIDE) continue;
    const said = parts.filter((e) => e.name || e.value).reduce((n, e) => n + area(e.bounds!), 0);
    if (said < DESCRIBED_SHARE * area(b)) return box;
  }
  return null;
}

/**
 * Why the element list is too thin to work from, or null when it is enough.
 * Thin means: no elements, very few named controls, more unnamed controls than
 * named ones, or a large canvas or image that the list cannot describe.
 */
export function thinReason(snap: Snapshot, surfaces = false): string | null {
  const els = snap.elements;
  if (!els.length) return 'Bungee could not read any elements in this window';
  // An app's menus are always there and named; they say nothing about how well the window can be read.
  const controls = els.filter((e) => INTERACTIVE.has(e.role) && !inMenuBar(e));
  const named = controls.filter((e) => e.name && !e.unnamed);
  const unnamed = controls.length - named.length;
  if (named.length < MIN_NAMED_CONTROLS) return 'the window has few named controls';
  if (unnamed > named.length) return 'most controls in the window have no name';
  const win = snap.window?.bounds;
  if (win && area(win) > 0) {
    const surface = els.find((e) => (e.role === 'canvas' || e.role === 'image') && e.bounds && area(e.bounds) >= SURFACE_SHARE * area(win));
    if (surface) return `a large ${surface.role} fills part of the window`;
    if (surfaces && undescribed(snap)) return 'a large part of the window is not described';
  }
  return null;
}

export interface SightInput {
  snap: Snapshot;
  options: SightOptions;
  /** The model accepts pictures. */
  modelSees: boolean;
  /** The driver may capture the screen (permission granted, nothing failed this task). */
  canCapture: boolean;
  /** The app is Bungee's own, excluded by the person or by default, or the window is private. */
  hidden: boolean;
  /** Something has no name in the list, or a step left the list as it was. */
  wanted?: boolean;
  /** Look also at large parts of the window the list says nothing about, whatever they are called. */
  surfaces?: boolean;
}

/** Whether to send a picture this turn, and why, in words for logs and tests. */
export function decideFrame(i: SightInput): { send: boolean; why: string } {
  const { snap, options: o } = i;
  if (o.policy === 'never') return { send: false, why: 'screenshots are turned off' };
  if (!i.modelSees) return { send: false, why: 'the model reads text only' };
  if (!i.canCapture) return { send: false, why: 'Bungee may not capture the screen' };
  if (i.hidden) return { send: false, why: 'Bungee does not look inside this app or window' };
  if (snap.screenLocked) return { send: false, why: 'the screen is locked' };
  if (!snap.window) return { send: false, why: 'there is no window to capture' };
  if (snap.window.isSystemPrompt) return { send: false, why: 'the window is a system prompt' };
  // A password field has focus: the picture is held back even though fields are painted over.
  if (snap.secureFocus) return { send: false, why: 'a password field has focus' };
  // Fields are painted over from the element list. A list that was cut short may miss one.
  if (snap.truncated) return { send: false, why: 'the element list was cut short, so a password field might not be painted over' };
  if (o.policy === 'every-turn') return { send: true, why: 'screenshots are sent every turn' };
  if (i.wanted) return { send: true, why: 'the list alone is not enough for this step' };
  const thin = thinReason(snap, i.surfaces);
  return thin ? { send: true, why: thin } : { send: false, why: 'the element list is enough' };
}

/** Bungee's line to the model about the attached picture. Outside the screen block: it is ours. */
export function frameNote(f: FrameGeometry, points: ModelCoordinateSpace = 'frame-pixels', surface: string | null = null): string {
  // Pressing the reference of a map or a board presses its middle, which is hardly ever the spot that is meant.
  const spot = surface ? ` The list says next to nothing about what is in ${JSON.stringify(surface.slice(0, 60))}, so read it from the screenshot. To press a place in it, give x and y of that very place, not its reference: its reference is its middle.` : '';
  return `${attached(f, points)}${spot}`;
}

function attached(f: FrameGeometry, points: ModelCoordinateSpace): string {
  switch (points) {
    case 'normalized-1000':
      return 'A screenshot of this window is attached. Click an element of the list by its reference, even one shown as (no name): the list follows the order of the window itself, which in most apps runs top to bottom and left to right. Only for something missing from the list, give x and y from 0 to 1000 across the screenshot: 0,0 is the top left corner and 1000,1000 the bottom right.';
    case 'normalized-1':
      return 'A screenshot of this window is attached. Click an element of the list by its reference, even one shown as (no name): the list follows the order of the window itself, which in most apps runs top to bottom and left to right. Only for something missing from the list, give x and y from 0 to 1 across the screenshot: 0,0 is the top left corner and 1,1 the bottom right.';
    case 'frame-pixels':
      return `A screenshot of this window is attached, ${f.width}×${f.height} pixels. Click an element of the list by its reference, even one shown as (no name): the list follows the order of the window itself, which in most apps runs top to bottom and left to right. Only for something missing from the list, give x and y in pixels of that screenshot.`;
  }
}
