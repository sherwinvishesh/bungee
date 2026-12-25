#!/usr/bin/env node
// Draws Bungee's mark (a ring with a weight hanging below it) as PNG files, from
// signed distance functions, with no image libraries. Run it after changing the
// mark; the results are committed under apps/desktop/assets.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const out = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'apps', 'desktop', 'assets');
mkdirSync(out, { recursive: true });

// --- PNG writing -------------------------------------------------------------

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// --- Shapes, in a unit square --------------------------------------------------

const ring = (cx, cy, r, w) => (x, y) => Math.abs(Math.hypot(x - cx, y - cy) - r) - w / 2;
const roundedSquare = (x0, y0, x1, y1, r) => (x, y) => {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, hx = (x1 - x0) / 2 - r, hy = (y1 - y0) / 2 - r;
  const qx = Math.abs(x - cx) - hx, qy = Math.abs(y - cy) - hy;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
/** Signed distance to a closed polygon (negative inside), by the winding of its edges. */
const polygon = (pts) => (x, y) => {
  let d = (x - pts[0][0]) ** 2 + (y - pts[0][1]) ** 2;
  let sign = 1;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i++) {
    const ex = pts[j][0] - pts[i][0], ey = pts[j][1] - pts[i][1];
    const wx = x - pts[i][0], wy = y - pts[i][1];
    const t = Math.max(0, Math.min(1, (wx * ex + wy * ey) / (ex * ex + ey * ey)));
    d = Math.min(d, (wx - ex * t) ** 2 + (wy - ey * t) ** 2);
    const a = y >= pts[i][1], b = y < pts[j][1], c = ex * wy > ey * wx;
    if ((a && b && c) || (!a && !b && !c)) sign = -sign;
  }
  return sign * Math.sqrt(d);
};
const union = (...fs) => (x, y) => Math.min(...fs.map((f) => f(x, y)));
const minus = (f, g) => (x, y) => Math.max(f(x, y), -g(x, y));
const grow = (f, by) => (x, y) => f(x, y) - by;

/**
 * The mark: a ring, with a pointer whose tip sits at the ring's centre, cut where they cross.
 * The same geometry as the inline SVG in the window pages (viewBox 0 0 100 100).
 */
export const POINTER = [[50, 45], [50, 81.1], [59.2, 73.2], [65.8, 87.2], [71.6, 84.6], [65, 70.5], [77.3, 70.5]];

/** The mark, fitted to the box [x0, x0+s] × [y0, y0+s]. `weight` thickens the ring for tiny sizes. */
function mark(x0, y0, s, weight = 1) {
  const m = (f) => (x, y) => f((x - x0) / s, (y - y0) / s) * s;
  const arrow = grow(polygon(POINTER.map(([px, py]) => [px / 100, py / 100])), 0.006);
  const gap = 0.05 * Math.min(weight, 1.25);
  return {
    ring: m(minus(ring(0.5, 0.45, 0.28, 0.08 * weight), grow(arrow, gap))),
    arrow: m(arrow),
    halo: m(grow(arrow, gap * 0.55)),
  };
}

// --- Drawing ----------------------------------------------------------------------

function render(size, layers) {
  const buf = Buffer.alloc(size * size * 4);
  const SS = 4; // supersampling per axis
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = (px + (sx + 0.5) / SS) / size;
          const y = (py + (sy + 0.5) / SS) / size;
          // Paint layers back to front with "over" compositing.
          let cr = 0, cg = 0, cb = 0, ca = 0;
          for (const [shape, [lr, lg, lb, la]] of layers) {
            if (shape(x, y) > 0) continue;
            const al = la / 255;
            cr = lr * al + cr * (1 - al);
            cg = lg * al + cg * (1 - al);
            cb = lb * al + cb * (1 - al);
            ca = al + ca * (1 - al);
          }
          r += cr; g += cg; b += cb; a += ca;
        }
      }
      const n = SS * SS;
      const alpha = a / n;
      const i = (py * size + px) * 4;
      buf[i] = alpha ? Math.round(r / n / alpha) : 0;
      buf[i + 1] = alpha ? Math.round(g / n / alpha) : 0;
      buf[i + 2] = alpha ? Math.round(b / n / alpha) : 0;
      buf[i + 3] = Math.round(alpha * 255);
    }
  }
  return buf;
}

const INK = [232, 237, 242, 255];
const GREY = [139, 151, 164, 255];
const GROUND = [9, 12, 16, 255];
const SIGNAL = [200, 245, 60, 255];
const BLACK = [0, 0, 0, 255];

// Menu-bar icon: a macOS template image, black with transparency; the system tints it.
for (const [size, name] of [[16, 'trayTemplate.png'], [32, 'trayTemplate@2x.png']]) {
  const t = mark(0.02, 0.02, 0.96, 1.5);
  writeFileSync(join(out, name), png(size, render(size, [[union(t.ring, t.arrow), BLACK]])));
}

// Windows and Linux tray icon, in colour: it must read on light and dark task bars.
for (const [size, name] of [[16, 'tray.png'], [32, 'tray@2x.png']]) {
  const t = mark(0.02, 0.02, 0.96, 1.5);
  writeFileSync(join(out, name), png(size, render(size, [[t.ring, GREY], [t.halo, GROUND], [t.arrow, SIGNAL]])));
}

// App icon: the mark on a graphite tile with a faint measuring grid, inside the standard 1024 grid.
{
  const size = 1024;
  const t0 = 100 / 1024, t1 = 924 / 1024;
  const tile = roundedSquare(t0, t0, t1, t1, 185 / 1024);
  const rim = (x, y) => Math.abs(tile(x, y) + 3 / 1024) - 1.5 / 1024;
  const step = (t1 - t0) / 16;
  const grid = (x, y) => {
    if (tile(x, y) > -12 / 1024) return 1;
    const gx = Math.abs(((x - t0) / step) % 1 - 0) * step, gy = Math.abs(((y - t0) / step) % 1 - 0) * step;
    return Math.min(gx, step - gx, gy, step - gy) - 0.8 / 1024;
  };
  const t = mark(0.22, 0.22, 0.56);
  const layers = [
    [tile, GROUND],
    [grid, [150, 172, 196, 22]],
    [rim, [150, 172, 196, 70]],
    [t.ring, INK],
    [t.arrow, SIGNAL],
  ];
  writeFileSync(join(out, 'icon.png'), png(size, render(size, layers)));

  // Windows keeps every size in one file, a short table in front of the pictures. Its icons have no
  // margin around them, and at small sizes the measuring grid is only noise.
  const whole = (shape) => (x, y) => shape(t0 + x * (t1 - t0), t0 + y * (t1 - t0));
  const pictures = [16, 20, 24, 32, 40, 48, 64, 128, 256].map((s) => {
    const shown = s < 64 ? layers.filter(([shape]) => shape !== grid && shape !== rim) : layers;
    return [s, png(s, render(s, shown.map(([shape, colour]) => [whole(shape), colour])))];
  });
  const head = Buffer.alloc(6 + pictures.length * 16);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pictures.length, 4);
  let from = head.length;
  pictures.forEach(([s, body], i) => {
    const at = 6 + i * 16;
    head[at] = s % 256; // 256 is written as 0
    head[at + 1] = s % 256;
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(body.length, at + 8);
    head.writeUInt32LE(from, at + 12);
    from += body.length;
  });
  writeFileSync(join(out, 'icon.ico'), Buffer.concat([head, ...pictures.map(([, body]) => body)]));
}

// The mark as SVG, for the README and documents.
{
  const pts = POINTER.map(([x, y]) => `${x} ${y}`).join(' L');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">
  <defs><mask id="cut"><rect width="100" height="100" fill="#fff"/><path d="M${pts} Z" fill="#000" stroke="#000" stroke-width="10" stroke-linejoin="round"/></mask></defs>
  <circle cx="50" cy="45" r="28" fill="none" stroke="#e8edf2" stroke-width="8" mask="url(#cut)"/>
  <path d="M${pts} Z" fill="#c8f53c" stroke="#c8f53c" stroke-width="1.2" stroke-linejoin="round"/>
</svg>
`;
  writeFileSync(join(out, 'mark.svg'), svg);
}

console.log(`Wrote icons to ${out}`);
