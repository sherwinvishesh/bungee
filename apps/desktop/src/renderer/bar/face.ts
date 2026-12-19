// What the pill shows, in a few words. The pill is the bar at rest: Bungee's mark,
// the three bars while it listens, the words it heard, the step it is on, or the
// result. Kept apart from the page so the choices can be tested on their own.

import type { BarView, ModeName } from '../../shared/ipc';

/** What the voice part of the bar is showing. */
export type VoiceShow = 'none' | 'starting' | 'listening' | 'hearing' | 'heard' | 'problem';

export type Face = 'rest' | 'listen' | 'hear' | 'heard' | 'note' | 'work' | 'result' | 'attention';

export interface FaceInput {
  view: BarView | null;
  voice: VoiceShow;
  /** A finished task's result is still on show: its few seconds have not run out, or the pointer is on it. */
  result: boolean;
}

export function pillFace(s: FaceInput): Face {
  if (s.voice === 'starting' || s.voice === 'listening') return 'listen';
  if (s.voice === 'hearing') return 'hear';
  if (s.voice === 'heard') return 'heard';
  if (s.voice === 'problem') return 'note';
  const v = s.view;
  if (!v) return 'rest';
  if (v.busy) return 'work';
  const told = Boolean(v.message) || v.status !== 'Ready';
  // A result with a way to try again waits to be seen.
  if (told && (s.result || v.offer)) return 'result';
  if (attention(v)) return 'attention';
  return 'rest';
}

/** Something the person has to do before Bungee can carry on, in a few words, or null. */
export function attention(v: BarView): string | null {
  if (v.asking) return 'Bungee has a question for you';
  if (v.permissions?.accessibility === 'denied') return 'Bungee needs Accessibility to use other apps';
  if (v.model.problem) return v.model.problem;
  if (v.shortcutProblem) return 'The shortcut to open Bungee isn’t working';
  return null;
}

/** Longer statuses ("Finished, but I could not confirm it") are written as words, not a label. */
const STATUS_MAX = 16;

export const MODE_WORDS: Record<ModeName, string> = { background: 'Background', drive: 'Drive', preview: 'Preview' };

export interface PillWords {
  /** Small capitals before the text, in the tone's colour: "Done". */
  status: string;
  text: string;
  /** The pill's name for a screen reader, and what it does when clicked. */
  label: string;
  /** Read out when it changes, while the panel is closed. */
  live: string;
}

/** Ends with one full stop, unless it already ends a sentence ("Which one?"). */
function sentence(s: string): string {
  const t = s.trim();
  return !t || /[.!?…]["”’)]*$/.test(t) ? t : `${t}.`;
}

/** The talk key as the person sees it on their keyboard. */
export function talkKeyName(mac: boolean): string {
  return mac ? '⌥' : 'Alt';
}

export function hintWords(v: BarView | null, mac: boolean): string {
  if (!v || v.voice.on) return `Hold ${talkKeyName(mac)} to talk · Click to type`;
  return `Click to type · ${v.shortcut}`;
}

export function pillWords(face: Face, v: BarView | null, o: { mac: boolean; heard: string; note: string }): PillWords {
  const hint = hintWords(v, o.mac);
  switch (face) {
    case 'listen':
      return { status: '', text: '', label: 'Listening. Let go of the key when you’re done.', live: 'Listening' };
    case 'hear':
      return { status: '', text: '', label: 'Turning your words into text, on this computer', live: 'Turning your words into text' };
    case 'heard':
      return { status: '', text: `“${o.heard}”`, label: `Heard: ${o.heard}`, live: `Heard: ${o.heard}` };
    case 'note':
      return { status: '', text: o.note, label: `${sentence(o.note)} Click to open Bungee.`, live: o.note };
    case 'work': {
      if (v?.paused) return { status: 'Paused', text: o.mac ? 'While you use the Mac' : 'While you use the computer', label: 'Paused while you use the mouse or keyboard. Bungee carries on when you stop. Click for the steps.', live: 'Paused. Bungee carries on when you stop.' };
      const doing = v?.step || v?.status || 'Working';
      return { status: '', text: doing, label: `Working: ${sentence(doing)} Click for the steps.`, live: v?.status ?? 'Working' };
    }
    case 'result': {
      const said = [v?.status ?? '', v?.message ?? ''].filter(Boolean).map((s, i, all) => (i < all.length - 1 ? sentence(s) : s)).join(' ');
      // A short status reads as a label before the result; a long one is the result.
      const short = (v?.status.length ?? 0) <= STATUS_MAX;
      const status = short ? (v?.status ?? '') : '';
      const text = short ? (v?.message ?? '') : said;
      return { status, text, label: `${sentence(said)} Click to open Bungee.`, live: said };
    }
    case 'attention': {
      const a = (v && attention(v)) ?? '';
      return { status: '', text: a, label: `${sentence(a)} Click to open Bungee.`, live: a };
    }
    case 'rest': {
      const label = !v || v.voice.on ? `Bungee. Hold ${talkKeyName(o.mac)} to talk, or click to type.` : `Bungee. Click to type, or press ${v.shortcut}.`;
      return { status: '', text: hint, label, live: '' };
    }
  }
}
