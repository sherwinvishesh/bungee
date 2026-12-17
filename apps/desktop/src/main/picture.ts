// The approval prompt's picture of the target. Taken by the engine, shown only to
// the person, never sent to a model.

import type { TargetPicture } from '@bungee/core';
import type { ApprovalPicture } from '../shared/ipc';

/** Pictures larger than this are not shown (a sane bound on what crosses to the window). */
export const MAX_PICTURE_BYTES = 4 * 1024 * 1024;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Turns the engine's picture into what the prompt shows: a PNG data URL and the target's place in percent. */
export function pictureView(id: string, p: TargetPicture | null): ApprovalPicture {
  const none: ApprovalPicture = { id, src: null, ratio: 1, mark: null };
  if (!p || !(p.png instanceof Uint8Array) || !(p.width > 0) || !(p.height > 0)) return none;
  if (p.png.length > MAX_PICTURE_BYTES || !PNG_SIGNATURE.every((b, i) => p.png[i] === b)) return none;
  const pct = (v: number, of: number) => Math.round(Math.min(100, Math.max(0, (v / of) * 100)) * 10) / 10;
  const m = p.mark;
  let mark: ApprovalPicture['mark'] = null;
  if (m && m.width > 0 && m.height > 0) {
    const left = pct(m.x, p.width);
    const top = pct(m.y, p.height);
    mark = { left, top, width: Math.min(pct(m.width, p.width), 100 - left), height: Math.min(pct(m.height, p.height), 100 - top) };
  }
  return { id, src: `data:image/png;base64,${Buffer.from(p.png).toString('base64')}`, ratio: p.width / p.height, mark };
}
