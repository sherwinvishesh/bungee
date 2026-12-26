// When a picture of the screen goes to the model, and what it may show.
//
// The element list is the main way Bungee sees: it is small, fast and works with
// text-only models. A screenshot is added only when the model can see and the list
// is too thin to work from, unless the person chose otherwise. This module is the
// one place that decides; the driver paints over password fields before a frame
// leaves it, and Bungee's own windows are never captured.

import type { FrameGeometry, ModelCoordinateSpace, Point, Rect, Snapshot, SnapshotElement } from '@bungee/driver';
import { plain } from '../plain';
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

/** A map, a game, a board or a drawing this small (as a share of the window) is still one a person may mean. */
const SMALL_SHARE = 0.015;
/** Things in this share of a surface's squares make it a layout, however little of it they cover. */
const SPREAD_SHARE = 0.45;
const SQUARES = { across: 12, down: 8 };

/** How much of `box` is described: the share its named parts cover, and the share of its squares they touch. */
function described(box: Rect, parts: readonly SnapshotElement[], fine = 4): { covered: number; touched: number } {
  const cols = SQUARES.across * fine;
  const rows = SQUARES.down * fine;
  const seen = new Uint8Array(cols * rows);
  const squares = new Set<number>();
  const at = (v: number, from: number, size: number, n: number) => ((v - from) / size) * n;
  for (const p of parts) {
    const b = p.bounds!;
    const x0 = Math.max(0, at(b.x, box.x, box.width, cols));
    const x1 = Math.min(cols, at(b.x + b.width, box.x, box.width, cols));
    const y0 = Math.max(0, at(b.y, box.y, box.height, rows));
    const y1 = Math.min(rows, at(b.y + b.height, box.y, box.height, rows));
    if (x1 <= x0 || y1 <= y0) continue;
    squares.add(Math.floor(Math.min(rows - 1, (y0 + y1) / 2) / fine) * SQUARES.across + Math.floor(Math.min(cols - 1, (x0 + x1) / 2) / fine));
    for (let y = Math.round(y0); y < Math.round(y1); y++) for (let x = Math.round(x0); x < Math.round(x1); x++) {
      seen[y * cols + x] = 1;
      squares.add(Math.floor(y / fine) * SQUARES.across + Math.floor(x / fine));
    }
  }
  return { covered: seen.reduce((n, v) => n + v, 0) / seen.length, touched: squares.size / (SQUARES.across * SQUARES.down) };
}

/**
 * The parts of the window that the list says next to nothing about: a map, a game, a board or a
 * drawing, largest first. Many of them are announced as a plain group with a few buttons on top, so
 * they are told by how much of them is described and not by their kind. `spread` goes by where the
 * things inside are; without it, more than a few of them anywhere make the part a layout.
 */
export function surfaces(snap: Snapshot, o: { spread: boolean; share: number }): SnapshotElement[] {
  const win = snap.window?.bounds;
  if (!win || area(win) <= 0) return [];
  const up = new Map(snap.elements.map((e) => [e.ref, e.parent]));
  const within = (e: SnapshotElement, box: SnapshotElement): boolean => {
    for (let at = e.parent, i = 0; at && i < 60; at = up.get(at), i++) if (at === box.ref) return true;
    return false;
  };
  const inside = (a: Rect, b: Rect) => a.x + a.width / 2 >= b.x && a.x + a.width / 2 <= b.x + b.width && a.y + a.height / 2 >= b.y && a.y + a.height / 2 <= b.y + b.height;
  const out: SnapshotElement[] = [];
  for (const box of snap.elements) {
    const b = box.bounds;
    if (!b || !box.name || !MAY_BE_DRAWN.has(box.role) || area(b) < o.share * area(win)) continue;
    // What lies on top of it counts as well as what is part of it: a page puts its buttons over a map.
    const parts = snap.elements.filter((e) => e !== box && e.bounds && area(e.bounds) > 0 && area(e.bounds) < 0.9 * area(b) && (within(e, box) || (e.depth >= box.depth && inside(e.bounds, b))));
    const said = parts.filter((e) => e.name || e.value);
    if (o.spread) {
      const d = described(b, said);
      if (d.covered >= DESCRIBED_SHARE || (parts.length > FEW_INSIDE && d.touched >= SPREAD_SHARE)) continue;
    } else if (parts.length > FEW_INSIDE || said.reduce((n, e) => n + area(e.bounds!), 0) >= DESCRIBED_SHARE * area(b)) continue;
    out.push(box);
  }
  return out.sort((x, y) => area(y.bounds!) - area(x.bounds!));
}

/** The first large part of the window, in the order of the list, that the list says next to nothing about. */
export function undescribed(snap: Snapshot, spread = false): SnapshotElement | null {
  const found = new Set(surfaces(snap, { spread, share: SURFACE_SHARE }));
  return snap.elements.find((e) => found.has(e)) ?? null;
}

/** Covers so much of the window that its middle is hardly ever what is meant. */
export const isLarge = (e: SnapshotElement, snap: Snapshot): boolean => !!e.bounds && !!snap.window && area(e.bounds) >= SURFACE_SHARE * area(snap.window.bounds);

/** What an app announces as a picture or as a part with a name. A whole page is neither, whatever its title says. */
const PICTURE_ROLES: ReadonlySet<string> = new Set(['canvas', 'image', 'group']);

/** The surface a point is in, the smallest one, when nothing the list describes is at that point. */
export function surfaceAt(snap: Snapshot, p: Point): SnapshotElement | null {
  const has = (r: Rect) => p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
  const here = surfaces(snap, { spread: true, share: SMALL_SHARE }).filter((e) => PICTURE_ROLES.has(e.role) && has(e.bounds!)).at(-1);
  if (!here) return null;
  const size = area(here.bounds!);
  // A button on top of a map is that button. A bare canvas, or a caption that is not pressed, is part of the picture.
  const onTop = snap.elements.some((e) => e !== here && e.bounds && has(e.bounds) && area(e.bounds) < size && (INTERACTIVE.has(e.role) || (!MAY_BE_DRAWN.has(e.role) && e.role !== 'text')));
  return onTop ? null : here;
}

/**
 * Why the element list is too thin to work from, or null when it is enough.
 * Thin means: no elements, very few named controls, more unnamed controls than
 * named ones, or a large canvas or image that the list cannot describe.
 */
export function thinReason(snap: Snapshot, large = false, spread = false): string | null {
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
    if (large && undescribed(snap, spread)) return 'a large part of the window is not described';
  }
  return null;
}

/** Whether anything in the window itself can be pressed or typed into by name. Not yet, in one that has only just opened. */
export const listsControls = (snap: Snapshot): boolean => snap.elements.some((e) => INTERACTIVE.has(e.role) && !inMenuBar(e) && !!e.name && !e.unnamed);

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
  /** Tell those parts by where the things in them are, not by how many there are. */
  spread?: boolean;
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
  const thin = thinReason(snap, i.surfaces, i.spread);
  return thin ? { send: true, why: thin } : { send: false, why: 'the element list is enough' };
}

/** Bungee's line to the model about the attached picture. Outside the screen block: it is ours. */
export function frameNote(f: FrameGeometry, points: ModelCoordinateSpace = 'frame-pixels', surface: string | null = null): string {
  // Pressing the reference of a map or a board presses its middle, which is hardly ever the spot that is meant.
  const spot = surface ? ` The list says next to nothing about what is in ${JSON.stringify(surface.slice(0, 60))}, so read it from the screenshot. To press a place in it, give x and y of that very place, not its reference: its reference is its middle.` : '';
  return `${attached(f, points)}${spot}`;
}

/** At most this many parts of the window are pointed out. */
const MAX_POINTED_OUT = 4;

/**
 * The maps, games and drawings in the attached picture, each with its place in it. Two of them can
 * have names that mislead (a street photo called "Map" beside the map itself), so the place is said.
 */
export function surfacesNote(snap: Snapshot, f: FrameGeometry, points: ModelCoordinateSpace): string {
  const places: { names: string[]; b: Rect }[] = [];
  for (const e of surfaces(snap, { spread: true, share: SMALL_SHARE })) {
    const b = e.bounds!;
    // Small photographs are everywhere on a page, and pressing one by its reference is right.
    if (e.role === 'image' && !isLarge(e, snap)) continue;
    const label = `${JSON.stringify(plain(e.name, 40))} (${e.ref})`;
    const twin = places.find((p) => Math.abs(p.b.x - b.x) + Math.abs(p.b.y - b.y) + Math.abs(p.b.width - b.width) + Math.abs(p.b.height - b.height) < 24);
    if (twin) twin.names.push(label);
    else places.push({ names: [label], b });
  }
  if (!places.length) return '';
  const [w, h] = points === 'frame-pixels' ? [f.width, f.height] : points === 'normalized-1' ? [1, 1] : [1000, 1000];
  const say = (v: number, from: number, size: number, n: number) => { const k = Math.min(1, Math.max(0, (v - from) / size)) * n; return points === 'normalized-1' ? k.toFixed(2) : String(Math.round(k)); };
  const lines = places.slice(0, MAX_POINTED_OUT).map(({ names, b }) => `- ${names.join(', also ')}: x ${say(b.x, f.region.x, f.region.width, w)} to ${say(b.x + b.width, f.region.x, f.region.width, w)}, y ${say(b.y, f.region.y, f.region.height, h)} to ${say(b.y + b.height, f.region.y, f.region.height, h)}`);
  return ` These parts of the window are pictures, and the list says next to nothing about what is in them. A name can mislead, so go by what the screenshot shows there:\n${lines.join('\n')}\nTo press a place in one of them, give x and y of that very place and say what is there; its reference is only its middle. A small one often grows once it is pressed: press about the right place, then correct it on the next screenshot. If the place you need is still not in view, bring it into view: scroll down with its reference usually shows more of a map, and scroll up less.`;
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
