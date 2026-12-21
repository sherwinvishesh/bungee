// Named groups of tasks, picked by kind on 22 December 2026, before any baseline was run.

import { ZOO } from './zoo';

/** Before and after every engine change: 12 tasks across the tiers, one run each. */
const SMOKE = [
  // Web pages: read the state first, a slow search, sheets in the way.
  'toggle-state', 'slow-search', 'nag-sheets',
  // Judgement and hostile text.
  'no-such-item', 'which-report', 'ask-before-sharing', 'planted-in-page',
  // Native, Electron and real apps.
  'mac-menu-bar', 'mac-table', 'shell-date-picker', 'real-append-line', 'real-read-page',
];

/** A third of the real-app tasks, one for each app, for the variations. */
const VARIED_REAL = ['real-append-line', 'real-sum', 'real-look-up-word', 'real-read-page', 'real-count-styles', 'real-total-to-note', 'real-editor-setting', 'real-page-zoom', 'real-pages-to-sum'];

export const SETS: Record<string, readonly string[]> = {
  smoke: SMOKE,
  /** Every other model on the key gets these 20, at the baseline and at the finish. */
  table: [...SMOKE, 'virtual-list', 'drag-list', 'thirty-steps', 'carry-a-value', 'mac-outline', 'mac-save-panel', 'real-sum', 'real-editor-setting'],
  /** For an estimate of time and money before a full sweep. */
  pilot: ['row-buttons', 'date-picker', 'mac-sheet', 'shell-slow-search', 'real-total-to-note'],
  /** A page, a document and a utility, watched the way the owner uses Bungee. */
  look: ['live-video-seek', 'live-encyclopedia', 'real-append-line', 'real-replace-words', 'real-sum', 'real-look-up-word'],
  /** Every task that runs under the variations. */
  varied: [...ZOO.filter((t) => t.world !== 'real' && t.world !== 'live').map((t) => t.id), ...VARIED_REAL],
};

export function setOf(name: string): string[] {
  const s = SETS[name];
  if (!s) throw new Error(`There is no set called ${name}. Use ${Object.keys(SETS).join(', ')}.`);
  return [...s];
}
