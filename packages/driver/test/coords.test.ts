import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  clampToDisplays,
  cocoaToDesktop,
  desktopBounds,
  desktopToFrame,
  desktopToPhysical,
  displayFor,
  fitWithin,
  frameToDesktop,
  modelToDesktop,
  physicalToDesktop,
  type DisplayInfo,
} from '../src';

const retina: DisplayInfo = { id: 'built-in', bounds: { x: 0, y: 0, width: 1512, height: 982 }, scale: 2, primary: true };
// An external 1× monitor to the left and above, so its coordinates are negative.
const leftMonitor: DisplayInfo = { id: 'left', bounds: { x: -1920, y: -200, width: 1920, height: 1080 }, scale: 1, primary: false };
// A Windows-style 150% display to the right.
const scaled: DisplayInfo = { id: 'right', bounds: { x: 1512, y: 0, width: 1707, height: 960 }, scale: 1.5, primary: false };
const layout = [retina, leftMonitor, scaled];

describe('display lookup', () => {
  it('finds the display under a point, including negative coordinates', () => {
    expect(displayFor({ x: 10, y: 10 }, layout).id).toBe('built-in');
    expect(displayFor({ x: -100, y: -150 }, layout).id).toBe('left');
    expect(displayFor({ x: 2000, y: 500 }, layout).id).toBe('right');
  });

  it('falls back to the nearest display for points in the gaps', () => {
    expect(displayFor({ x: -500, y: 1000 }, layout).id).toBe('left');
    expect(clampToDisplays({ x: 100, y: 5000 }, layout)).toEqual({ x: 100, y: 981 });
  });

  it('computes the whole desktop rectangle', () => {
    expect(desktopBounds(layout)).toEqual({ x: -1920, y: -200, width: 1920 + 1512 + 1707, height: 1182 });
  });
});

describe('physical pixels', () => {
  it('uses the scale of the display under the point', () => {
    expect(desktopToPhysical({ x: 100, y: 50 }, layout)).toEqual({ displayId: 'built-in', x: 200, y: 100 });
    expect(desktopToPhysical({ x: -1820, y: -100 }, layout)).toEqual({ displayId: 'left', x: 100, y: 100 });
    expect(desktopToPhysical({ x: 1612, y: 100 }, layout)).toEqual({ displayId: 'right', x: 150, y: 150 });
  });

  it('round-trips points on every display', () => {
    fc.assert(
      fc.property(fc.constantFrom(...layout), fc.double({ min: 0, max: 0.999, noNaN: true }), fc.double({ min: 0, max: 0.999, noNaN: true }), (d, fx, fy) => {
        const p = { x: d.bounds.x + fx * d.bounds.width, y: d.bounds.y + fy * d.bounds.height };
        const back = physicalToDesktop(desktopToPhysical(p, layout), layout);
        expect(Math.abs(back.x - p.x)).toBeLessThanOrEqual(1 / d.scale);
        expect(Math.abs(back.y - p.y)).toBeLessThanOrEqual(1 / d.scale);
      }),
    );
  });
});

describe('frames and model answers', () => {
  // A window at (200, 100), 800×600 points, captured on Retina then shrunk to 1024 wide.
  const frame = { region: { x: 200, y: 100, width: 800, height: 600 }, width: 1024, height: 768 };

  it('maps frame pixels to desktop points and back', () => {
    expect(frameToDesktop({ x: 0, y: 0 }, frame)).toEqual({ x: 200, y: 100 });
    expect(frameToDesktop({ x: 512, y: 384 }, frame)).toEqual({ x: 600, y: 400 });
    expect(desktopToFrame({ x: 600, y: 400 }, frame)).toEqual({ x: 512, y: 384 });
  });

  it('understands normalised model coordinates', () => {
    expect(modelToDesktop({ x: 500, y: 500 }, frame, 'normalized-1000')).toEqual({ x: 600, y: 400 });
    expect(modelToDesktop({ x: 0.25, y: 0.5 }, frame, 'normalized-1')).toEqual({ x: 400, y: 400 });
    expect(modelToDesktop({ x: 1024, y: 768 }, frame, 'frame-pixels')).toEqual({ x: 1000, y: 700 });
  });

  it('works for frames of a display with negative origin', () => {
    const f = { region: leftMonitor.bounds, width: 960, height: 540 };
    expect(frameToDesktop({ x: 480, y: 270 }, f)).toEqual({ x: -960, y: 340 });
  });

  it('shrinks frames to a maximum edge, keeping the aspect ratio', () => {
    expect(fitWithin(3024, 1964, 1280)).toEqual({ width: 1280, height: 831 });
    expect(fitWithin(800, 600, 1280)).toEqual({ width: 800, height: 600 });
  });

  it('converts Cocoa bottom-left rects to top-left', () => {
    expect(cocoaToDesktop({ x: 10, y: 0, width: 100, height: 50 }, 982)).toEqual({ x: 10, y: 932, width: 100, height: 50 });
  });
});
