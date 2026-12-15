// One place for every conversion between the three coordinate spaces Bungee
// meets:
//
//   desktop points  global logical coordinates, top-left origin, may be negative
//   physical pixels what the display hardware has (points × scale)
//   frame pixels    positions inside a (possibly shrunk) screenshot, which is
//                   what a vision model sees
//
// Models also answer in "normalised" spaces (0..1 or 0..1000 of the image).

import type { DisplayInfo, Point, Rect } from './types';

export interface FrameGeometry {
  /** What the frame shows, in desktop points. */
  region: Rect;
  /** Frame size in pixels. */
  width: number;
  height: number;
}

export type ModelCoordinateSpace = 'frame-pixels' | 'normalized-1' | 'normalized-1000';

export interface PhysicalPoint {
  displayId: string;
  /** Pixels relative to the display's own top-left corner. */
  x: number;
  y: number;
}

export function rectContains(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height;
}

export function rectCenter(r: Rect): Point {
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Distance from a point to the nearest edge of a rect (0 if inside). */
export function distanceToRect(p: Point, r: Rect): number {
  const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.width));
  const dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.height));
  return Math.hypot(dx, dy);
}

/** The display that contains the point, or the nearest one if none does. */
export function displayFor(p: Point, displays: readonly DisplayInfo[]): DisplayInfo {
  if (displays.length === 0) throw new Error('No displays');
  const inside = displays.find((d) => rectContains(d.bounds, p));
  if (inside) return inside;
  let best = displays[0]!;
  let bestDist = Infinity;
  for (const d of displays) {
    const dist = distanceToRect(p, d.bounds);
    if (dist < bestDist) {
      best = d;
      bestDist = dist;
    }
  }
  return best;
}

/** Moves a point onto the nearest display if it lies in the gaps between them. */
export function clampToDisplays(p: Point, displays: readonly DisplayInfo[]): Point {
  const d = displayFor(p, displays);
  if (rectContains(d.bounds, p)) return { ...p };
  return {
    x: Math.min(Math.max(p.x, d.bounds.x), d.bounds.x + d.bounds.width - 1),
    y: Math.min(Math.max(p.y, d.bounds.y), d.bounds.y + d.bounds.height - 1),
  };
}

/**
 * Desktop points to physical pixels on the display under the point.
 * Works per display, so mixed scale factors (a Retina laptop next to a
 * 1× monitor, or Windows per-monitor scaling) are handled.
 */
export function desktopToPhysical(p: Point, displays: readonly DisplayInfo[]): PhysicalPoint {
  const d = displayFor(p, displays);
  return {
    displayId: d.id,
    x: Math.round((p.x - d.bounds.x) * d.scale),
    y: Math.round((p.y - d.bounds.y) * d.scale),
  };
}

export function physicalToDesktop(pp: PhysicalPoint, displays: readonly DisplayInfo[]): Point {
  const d = displays.find((x) => x.id === pp.displayId);
  if (!d) throw new Error(`Unknown display ${pp.displayId}`);
  return { x: d.bounds.x + pp.x / d.scale, y: d.bounds.y + pp.y / d.scale };
}

/** A position in a frame (pixels) to desktop points. */
export function frameToDesktop(p: Point, f: FrameGeometry): Point {
  if (f.width <= 0 || f.height <= 0) throw new Error('Empty frame');
  return {
    x: f.region.x + (p.x * f.region.width) / f.width,
    y: f.region.y + (p.y * f.region.height) / f.height,
  };
}

export function desktopToFrame(p: Point, f: FrameGeometry): Point {
  if (f.region.width <= 0 || f.region.height <= 0) throw new Error('Empty region');
  return {
    x: ((p.x - f.region.x) * f.width) / f.region.width,
    y: ((p.y - f.region.y) * f.height) / f.region.height,
  };
}

/** Converts a model's answer, in whatever space it uses, to desktop points. */
export function modelToDesktop(p: Point, f: FrameGeometry, space: ModelCoordinateSpace): Point {
  switch (space) {
    case 'frame-pixels':
      return frameToDesktop(p, f);
    case 'normalized-1':
      return frameToDesktop({ x: p.x * f.width, y: p.y * f.height }, f);
    case 'normalized-1000':
      return frameToDesktop({ x: (p.x / 1000) * f.width, y: (p.y / 1000) * f.height }, f);
  }
}

/** Size a frame should be shrunk to so its longest edge is at most `maxEdge`. */
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const k = maxEdge / longest;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/** A rect grown by `pad` points on every side, intersected with `bounds`. */
export function padRect(r: Rect, pad: number, bounds?: Rect): Rect {
  let out: Rect = { x: r.x - pad, y: r.y - pad, width: r.width + 2 * pad, height: r.height + 2 * pad };
  if (bounds) out = intersectRects(out, bounds) ?? out;
  return out;
}

export function intersectRects(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.width, b.x + b.width);
  const bt = Math.min(a.y + a.height, b.y + b.height);
  if (r <= x || bt <= y) return null;
  return { x, y, width: r - x, height: bt - y };
}

/** Union of display bounds: the whole desktop. */
export function desktopBounds(displays: readonly DisplayInfo[]): Rect {
  if (displays.length === 0) throw new Error('No displays');
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const d of displays) {
    x0 = Math.min(x0, d.bounds.x);
    y0 = Math.min(y0, d.bounds.y);
    x1 = Math.max(x1, d.bounds.x + d.bounds.width);
    y1 = Math.max(y1, d.bounds.y + d.bounds.height);
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * macOS reports window frames with a bottom-left origin in Cocoa (NSScreen)
 * and top-left in Core Graphics / accessibility. Converts a Cocoa rect on the
 * primary display's coordinate system to top-left desktop points.
 */
export function cocoaToDesktop(r: Rect, primaryHeight: number): Rect {
  return { x: r.x, y: primaryHeight - (r.y + r.height), width: r.width, height: r.height };
}
