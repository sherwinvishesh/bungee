// `bungee selftest`: ten practice tasks from the Gauntlet's own scenes, run with the person's
// model on their computer, so they learn what to expect before trusting it with real work.

/** The ten, with what each one practises, in words that finish "It struggled with …". */
export const SELFTEST: readonly { id: string; practises: string }[] = [
  { id: 'row-buttons', practises: 'finding the right row' },
  { id: 'toggle-state', practises: 'switches that may already be on' },
  { id: 'slow-search', practises: 'search boxes that take a moment' },
  { id: 'date-picker', practises: 'date pickers' },
  { id: 'nag-sheets', practises: 'pop-ups in the way' },
  { id: 'edit-paragraph', practises: 'changing words in a longer text' },
  { id: 'last-clause', practises: 'requests with many parts' },
  { id: 'how-many-late', practises: 'reading a long list and counting' },
  { id: 'no-such-item', practises: 'saying so when something isn’t there' },
  { id: 'which-report', practises: 'asking when a request is unclear' },
];

export interface SelftestTask {
  id: string;
  practises: string;
  /** What Bungee was asked to do. */
  asked: string;
  ok: boolean;
  /** The checker's reason, in a sentence. */
  why: string;
  ms: number;
}

export interface SelftestReport {
  model: string;
  tasks: SelftestTask[];
  /** How many there would have been, had it not been stopped. */
  of: number;
  costUsd: number;
  ms: number;
  /** Why it ended early, or null. */
  stopped: string | null;
}

/** "a", "a and b", "a, b and c". */
export function listed(xs: readonly string[]): string {
  return xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
}

function lasted(ms: number): string {
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);
  const part = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  return m === 0 ? part(s, 'second') : s % 60 === 0 ? part(m, 'minute') : `${part(m, 'minute')} ${part(s % 60, 'second')}`;
}

/** What the person reads at the end. It claims nothing about tasks that were not run. */
export function selftestWords(r: SelftestReport): string {
  const done = r.tasks.filter((t) => t.ok).length;
  const ran = r.tasks.length;
  const weak = r.tasks.filter((t) => !t.ok).map((t) => t.practises);
  const early = r.stopped ? `The selftest ended after ${ran} of ${r.of} tasks: ${r.stopped}` : '';
  if (ran === 0) return early || 'No practice task was run.';
  const score = `With ${r.model}, Bungee finished ${done} of ${ran} practice task${ran === 1 ? '' : 's'} in ${lasted(r.ms)}.`;
  const cost = r.costUsd >= 0.005 ? ` It cost about US$${r.costUsd.toFixed(2)}.` : '';
  const struggled = weak.length === 0 ? '' : ` It struggled with ${listed(weak)}.`;
  const luck = r.stopped ? '' : ' One run is a rough guide: the same task can go differently next time.';
  return [early, `${score}${struggled}${cost}${luck}`].filter(Boolean).join('\n');
}
