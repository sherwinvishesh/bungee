// Checks for every message that arrives from a window. A window can only ask for
// what its own channels allow, and anything malformed is dropped.

import { LIMITS, type ModeName } from '../shared/ipc';

export type Check<T> = (v: unknown) => T | null;

export const text: Check<string> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const t = (v as { text?: unknown }).text;
  if (typeof t !== 'string') return null;
  const s = t.trim();
  return s.length > 0 && s.length <= LIMITS.textMax ? s : null;
};

export const height: Check<number> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const h = (v as { height?: unknown }).height;
  return typeof h === 'number' && Number.isFinite(h) ? h : null;
};

export const mode: Check<ModeName> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const m = (v as { mode?: unknown }).mode;
  return m === 'preview' || m === 'background' || m === 'drive' ? m : null;
};

export const pane: Check<'accessibility' | 'screenRecording'> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const p = (v as { pane?: unknown }).pane;
  return p === 'accessibility' || p === 'screenRecording' ? p : null;
};

export interface AnswerMsg {
  id: string;
  answer: 'yes' | 'no';
  /** The DOM said the click or key came from the person, not from a script. */
  trusted: boolean;
}

export const answer: Check<AnswerMsg> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== 'string' || !/^a\d{1,9}$/.test(o.id)) return null;
  if (o.answer !== 'yes' && o.answer !== 'no') return null;
  if (typeof o.trusted !== 'boolean') return null;
  return { id: o.id, answer: o.answer, trusted: o.trusted };
};

/**
 * Whether a yes from the approval window counts. It must come from that very
 * window, from a trusted DOM event, after the arming delay, while the window has
 * focus. A no always counts.
 */
export function yesCounts(o: { fromWindow: boolean; trusted: boolean; sinceShownMs: number; armMs: number; focused: boolean }): boolean {
  return o.fromWindow && o.trusted && o.sinceShownMs >= o.armMs && o.focused;
}
