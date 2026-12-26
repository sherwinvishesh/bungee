// Checks for every message that arrives from a window. A window can only ask for
// what its own channels allow, and anything malformed is dropped.

import { AGENT_IDS, type AgentId } from '@bungee/agents';
import type { ApprovalLevel } from '@bungee/core';
import type { SnapBackHow } from '../shared/engine-protocol';
import { LIMITS, type BarLayout, type ModeName } from '../shared/ipc';
import { cleanKey, KINDS, parseChoice, type ModelChoice, type ModelKind, type ScreenshotSetting } from '../shared/models';

export type Check<T> = (v: unknown) => T | null;

export const text: Check<string> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const t = (v as { text?: unknown }).text;
  if (typeof t !== 'string') return null;
  const s = t.trim();
  return s.length > 0 && s.length <= LIMITS.textMax ? s : null;
};

/** What the person says went wrong, for a report. Nothing at all is fine. */
export const note: Check<string> = (v) => {
  const t = (v as { note?: unknown } | null | undefined)?.note ?? '';
  return typeof t === 'string' && t.length <= LIMITS.textMax ? t.trim() : null;
};

/** The bar's measured size and what it is showing. Main clamps the size; anything else malformed is dropped. */
export const layout: Check<BarLayout> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const { width, height, panel, resting } = o;
  if (typeof width !== 'number' || !Number.isFinite(width) || typeof height !== 'number' || !Number.isFinite(height)) return null;
  if (typeof panel !== 'boolean' || typeof resting !== 'boolean') return null;
  return { width, height, panel, resting };
};

export const mode: Check<ModeName> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const m = (v as { mode?: unknown }).mode;
  return m === 'preview' || m === 'background' || m === 'drive' ? m : null;
};

/** Snap back the whole task, the last step, or back to just after step N. */
export const snapBack: Check<SnapBackHow> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as { how?: unknown; step?: unknown };
  if (o.how === 'task' || o.how === 'step') return { how: o.how };
  if (o.how === 'to' && typeof o.step === 'number' && Number.isInteger(o.step) && o.step >= 0 && o.step < 100_000) return { how: 'to', step: o.step };
  return null;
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

export const level: Check<ApprovalLevel> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const l = (v as { level?: unknown }).level;
  return l === 'every-step' || l === 'smart' || l === 'free-run' ? l : null;
};

export const screenshots: Check<ScreenshotSetting> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const s = (v as { screenshots?: unknown }).screenshots;
  return s === 'when-needed' || s === 'never' ? s : null;
};

export const kind: Check<ModelKind> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const k = (v as { kind?: unknown }).kind;
  return KINDS.some((i) => i.kind === k) ? (k as ModelKind) : null;
};

/** Which coding agent to connect or disconnect. */
export const agent: Check<{ agent: AgentId; on: boolean }> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as { agent?: unknown; on?: unknown };
  const id = AGENT_IDS.find((a) => a === o.agent);
  return id && typeof o.on === 'boolean' ? { agent: id, on: o.on } : null;
};

/** A model choice from the Settings window; a choice that doesn't parse as sent is refused, not repaired. */
export const choice: Check<ModelChoice> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const raw = (v as { choice?: unknown }).choice;
  if (typeof raw !== 'object' || raw === null) return null;
  const c = parseChoice(raw);
  const r = raw as Record<string, unknown>;
  if (c.kind !== r.kind || c.model !== (typeof r.model === 'string' ? r.model.trim() : null)) return null;
  if (r.baseUrl !== undefined && r.baseUrl !== '' && !c.baseUrl) return null;
  return c;
};

export interface KeyMsg {
  kind: ModelKind;
  key: string;
  /** Keep in memory only, until Bungee quits. */
  session: boolean;
}

export const key: Check<KeyMsg> = (v) => {
  const k = kind(v);
  if (!k) return null;
  const o = v as { key?: unknown; session?: unknown };
  const clean = cleanKey(o.key);
  return clean ? { kind: k, key: clean, session: o.session === true } : null;
};

/** Push-to-talk audio: 16 kHz mono samples, at most twenty seconds. */
export const SPEECH_RATE = 16_000;
export const SPEECH_MAX_SECONDS = 20;

export interface AudioMsg {
  samples: Float32Array;
  sampleRate: number;
}

export const audio: Check<AudioMsg> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as { samples?: unknown; sampleRate?: unknown };
  if (!(o.samples instanceof Float32Array) || o.sampleRate !== SPEECH_RATE) return null;
  if (o.samples.length === 0 || o.samples.length > SPEECH_RATE * SPEECH_MAX_SECONDS) return null;
  return { samples: o.samples, sampleRate: SPEECH_RATE };
};

/** The Keychain lock, on or off; nothing else. */
export const keyLock: Check<{ on: boolean }> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  return Object.keys(o).length === 1 && typeof o.on === 'boolean' ? { on: o.on } : null;
};

export interface VoiceMsg {
  talk?: boolean;
  afterSpeaking?: 'run' | 'fill';
  spokenReplies?: boolean;
}

/** One or more of the voice settings; anything else in the message is a reason to drop it. */
export const voice: Check<VoiceMsg> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const out: VoiceMsg = {};
  for (const [k, x] of Object.entries(o)) {
    if ((k === 'talk' || k === 'spokenReplies') && typeof x === 'boolean') out[k] = x;
    else if (k === 'afterSpeaking' && (x === 'run' || x === 'fill')) out.afterSpeaking = x;
    else return null;
  }
  return Object.keys(out).length > 0 ? out : null;
};

/** A new bar shortcut (an accelerator string) or `null` for the default. Whether it can be used is decided later. */
export const shortcut: Check<{ keys: string | null }> = (v) => {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== 'keys')) return null;
  if (o.keys === null) return { keys: null };
  return typeof o.keys === 'string' && o.keys.length > 0 && o.keys.length <= 80 && /^[\w+\-=[\]\\;',./`]+$/.test(o.keys) ? { keys: o.keys } : null;
};
