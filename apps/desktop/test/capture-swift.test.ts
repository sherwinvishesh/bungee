// The picture of one window must be of that window alone (Capture.swift). ScreenCaptureKit
// otherwise adds its child windows and fits the larger picture into the size Bungee asked
// for, so every place a model reads off it is somewhere else on the desktop. What that does
// can only be measured on a real screen (test/e2e/capture.e2e.test.ts); this keeps the
// setting from being dropped unnoticed in between.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(join(__dirname, '..', 'native', 'macos', 'Sources', 'Capture.swift'), 'utf8');

describe('a picture of one window', () => {
  // From the filter for a single window to the capture that uses it.
  const from = source.indexOf('SCContentFilter(desktopIndependentWindow: w)');
  const single = source.slice(source.lastIndexOf('box.region = region'), source.lastIndexOf('SCScreenshotManager.captureImage'));

  it('is taken of that window by itself', () => {
    expect(from).toBeGreaterThan(0);
    expect(single).toContain('cfg.includeChildWindows = false');
  });

  it('is sized from the window’s own frame, which is also the region Bungee maps it onto', () => {
    expect(source.slice(from, source.indexOf('} else {', from))).toContain('region = w.frame');
    expect(single).toContain('cfg.width = max(1, Int((region.width * scale * shrink).rounded()))');
    expect(single).toContain('cfg.height = max(1, Int((region.height * scale * shrink).rounded()))');
  });
});
