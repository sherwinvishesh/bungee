// A picture of a window has to cover exactly the window Bungee says it covers: a model reads
// a place off the picture, and Bungee presses that place on the desktop. This photographs a
// window with coloured squares at known places and checks where they came out, once on its
// own and once with a second window attached above it, the way a full-screen browser keeps
// its toolbar. The second case was 179 points off before the helper left child windows out.
//
// Needs Screen Recording for Bungee Dev. A grey window shows for a few seconds; nothing is
// pressed or typed.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Desk, ENABLED, waitFor } from './harness';

const NAME = 'BungeeCal';
interface Rect { x: number; y: number; width: number; height: number }
interface Places { frame: Rect; marks: Record<string, Rect> }

const COLOUR: Record<string, (r: number, g: number, b: number) => boolean> = {
  red: (r, g, b) => r > 180 && g < 100 && b < 100,
  green: (r, g, b) => g > 180 && r < 120 && b < 120,
  blue: (r, g, b) => b > 180 && r < 100 && g < 100,
  magenta: (r, g, b) => r > 180 && b > 180 && g < 120,
  yellow: (r, g, b) => r > 180 && g > 180 && b < 120,
};

/** The middle of each colour's square in a PNG, in its pixels, read through sips as a bitmap. */
function middles(png: Buffer, dir: string): { width: number; height: number; at: Record<string, { x: number; y: number } | null> } {
  const from = join(dir, 'shot.png');
  const to = join(dir, 'shot.bmp');
  writeFileSync(from, png);
  execFileSync('sips', ['-s', 'format', 'bmp', from, '--out', to], { stdio: 'ignore' });
  const d = readFileSync(to);
  const start = d.readUInt32LE(10);
  const width = d.readInt32LE(18);
  const tall = d.readInt32LE(22);
  const bytes = d.readUInt16LE(28) / 8;
  const height = Math.abs(tall);
  const row = (width * bytes + 3) & ~3;
  const at: Record<string, { x: number; y: number } | null> = {};
  for (const [name, is] of Object.entries(COLOUR)) {
    let x0 = Infinity, x1 = -1, y0 = Infinity, y1 = -1;
    for (let y = 0; y < height; y++) {
      const line = start + (tall > 0 ? height - 1 - y : y) * row;
      for (let x = 0; x < width; x++) {
        const i = line + x * bytes;
        if (!is(d[i + 2]!, d[i + 1]!, d[i]!)) continue;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
    }
    at[name] = x1 < 0 ? null : { x: (x0 + x1 + 1) / 2, y: (y0 + y1 + 1) / 2 };
  }
  return { width, height, at };
}

describe.skipIf(!ENABLED)('a picture of a window covers exactly that window', () => {
  let desk: Desk;
  let dir = '';
  let appDir = '';

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'bungee-capture-'));
    appDir = join(dir, `${NAME}.app`);
    mkdirSync(join(appDir, 'Contents', 'MacOS'), { recursive: true });
    execFileSync('swiftc', ['-O', '-o', join(appDir, 'Contents', 'MacOS', NAME), join(__dirname, 'calibrate.swift')], { stdio: 'ignore', timeout: 180_000 });
    writeFileSync(
      join(appDir, 'Contents', 'Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>${NAME}</string><key>CFBundleIdentifier</key><string>dev.bungee.test.calibrate</string><key>CFBundleName</key><string>${NAME}</string><key>CFBundlePackageType</key><string>APPL</string><key>NSHighResolutionCapable</key><true/></dict></plist>\n`,
    );
    spawnSync('codesign', ['-s', '-', '--force', appDir], { stdio: 'ignore' });
    desk = await Desk.open();
    expect(await desk.screenLocked(), 'Unlock the screen first').toBe(false);
  }, 240_000);

  afterAll(async () => {
    spawnSync('pkill', ['-x', NAME]);
    await desk?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  /** How far off Bungee would be, in desktop points, for the square it is worst at. */
  async function worst(frame: Rect, child: boolean): Promise<number> {
    const out = join(dir, `${child ? 'child' : 'plain'}.json`);
    spawnSync('open', ['-g', '-n', appDir, '--args', String(frame.x), String(frame.y), String(frame.width), String(frame.height), '25', out, ...(child ? ['child'] : [])]);
    try {
      const places = await waitFor('the calibration window', () => (existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as Places) : null), 15_000);
      const shot = await waitFor('a picture of it', async () => {
        const p = await desk.client.call<{ png?: string; refused?: string }>('screenshot', { app: NAME }, 20_000);
        return p.png ? p : null;
      }, 10_000);
      const seen = middles(Buffer.from(shot.png!, 'base64'), dir);
      let far = 0;
      for (const [name, m] of Object.entries(places.marks)) {
        const at = seen.at[name];
        expect(at, `the ${name} square is in the picture`).not.toBeNull();
        // The same sum the engine does with a point a model read off the picture.
        const x = places.frame.x + (at!.x * places.frame.width) / seen.width;
        const y = places.frame.y + (at!.y * places.frame.height) / seen.height;
        far = Math.max(far, Math.abs(x - (m.x + m.width / 2)), Math.abs(y - (m.y + m.height / 2)));
      }
      return far;
    } finally {
      spawnSync('pkill', ['-x', NAME]);
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  it('on its own, every square is within 3 points of where Bungee would press', async () => {
    expect(await worst({ x: 0, y: 155, width: 1200, height: 640 }, false)).toBeLessThan(3);
  }, 60_000);

  it('with a second window attached above it, as a full-screen browser has, the same', async () => {
    expect(await worst({ x: 0, y: 155, width: 1200, height: 640 }, true)).toBeLessThan(3);
  }, 60_000);
});
