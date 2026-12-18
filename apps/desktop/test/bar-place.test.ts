import { describe, expect, it } from 'vitest';
import { anchorIn, barBounds, BAR_GAP } from '../src/main/bar-place';
import { LIMITS } from '../src/shared/ipc';

// A 1512 x 982 display with the menu bar (25) at the top and the Dock (70) at the bottom.
const work = { x: 0, y: 25, width: 1512, height: 887 };

describe('where the pill sits', () => {
  it('stands at the bottom centre of the work area, just above the Dock', () => {
    const a = anchorIn(1, work);
    expect(a).toEqual({ display: 1, x: 756, bottom: 25 + 887 - BAR_GAP });
    const r = barBounds(a, { width: 60, height: 52 }, work);
    expect(r).toEqual({ x: 726, y: a.bottom - 52, width: 60, height: 52 });
  });

  it('grows up and out from the same point, so nothing jumps', () => {
    const a = anchorIn(1, work);
    const pill = barBounds(a, { width: 60, height: 52 }, work);
    const panel = barBounds(a, { width: 620, height: 420 }, work);
    expect(pill.y + pill.height).toBe(panel.y + panel.height);
    expect(pill.x + pill.width / 2).toBe(panel.x + panel.width / 2);
  });

  it('keeps to Bungee’s limits and the display, wherever the anchor is', () => {
    const a = anchorIn(1, work);
    const huge = barBounds(a, { width: 5000, height: 5000 }, work);
    expect(huge.width).toBe(LIMITS.widthMax);
    expect(huge.height).toBe(LIMITS.heightMax);
    const tiny = barBounds(a, { width: 1, height: 1 }, work);
    expect(tiny.width).toBe(LIMITS.widthMin);
    expect(tiny.height).toBe(LIMITS.heightMin);
    // A second display to the left, smaller than the panel.
    const small = { x: -800, y: 0, width: 500, height: 400 };
    const r = barBounds(anchorIn(2, small), { width: 620, height: 600 }, small);
    expect(r.x).toBeGreaterThanOrEqual(small.x);
    expect(r.x + r.width).toBeLessThanOrEqual(small.x + small.width);
    expect(r.y).toBeGreaterThanOrEqual(small.y);
  });
});
