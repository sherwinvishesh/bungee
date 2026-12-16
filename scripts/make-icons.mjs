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

const circle = (cx, cy, r) => (x, y) => Math.hypot(x - cx, y - cy) - r;
const ring = (cx, cy, r, w) => (x, y) => Math.abs(Math.hypot(x - cx, y - cy) - r) - w / 2;
const segment = (ax, ay, bx, by, w) => (x, y) => {
  const px = x - ax, py = y - ay, dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - dx * t, py - dy * t) - w / 2;
};
const roundedSquare = (x0, y0, x1, y1, r) => (x, y) => {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, hx = (x1 - x0) / 2 - r, hy = (y1 - y0) / 2 - r;
  const qx = Math.abs(x - cx) - hx, qy = Math.abs(y - cy) - hy;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const union = (...fs) => (x, y) => Math.min(...fs.map((f) => f(x, y)));

/** The mark, fitted to the box [x0, x0+s] × [y0, y0+s]. */
function mark(x0, y0, s, weight = 1) {
  const m = (f) => (x, y) => f((x - x0) / s, (y - y0) / s) * s;
  return {
    ring: m(ring(0.5, 0.33, 0.21, 0.085 * weight)),
    line: m(segment(0.5, 0.54, 0.5, 0.66, 0.05 * weight)),
    dot: m(circle(0.5, 0.77, 0.13)),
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

const INK = [30, 28, 37, 255];
const PAPER = [255, 252, 247, 255];
const CORAL = [240, 83, 45, 255];
const BLACK = [0, 0, 0, 255];

// Menu-bar icon: a macOS template image, black with transparency; the system tints it.
for (const [size, name] of [[16, 'trayTemplate.png'], [32, 'trayTemplate@2x.png']]) {
  const t = mark(0.06, 0.04, 0.88, 1.35);
  writeFileSync(join(out, name), png(size, render(size, [[union(t.ring, t.line, t.dot), BLACK]])));
}

// Windows and Linux tray icon, in colour.
for (const [size, name] of [[16, 'tray.png'], [32, 'tray@2x.png']]) {
  const t = mark(0.06, 0.04, 0.88, 1.35);
  writeFileSync(join(out, name), png(size, render(size, [[t.ring, INK], [t.line, INK], [t.dot, CORAL]])));
}

// App icon: the mark on a warm tile, inside the standard 1024 grid with room for the shadow.
{
  const size = 1024;
  const tile = roundedSquare(100 / 1024, 100 / 1024, 924 / 1024, 924 / 1024, 185 / 1024);
  const t = mark(0.24, 0.22, 0.52);
  writeFileSync(join(out, 'icon.png'), png(size, render(size, [[tile, PAPER], [t.ring, INK], [t.line, INK], [t.dot, CORAL]])));
}

console.log(`Wrote icons to ${out}`);
