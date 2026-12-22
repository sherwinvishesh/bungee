// Every change to how Bungee behaves is a named flag while it is being measured. A sweep
// records which were on, so each one's worth can be read off the scoreboard. A flag that
// earns its place becomes plain code; one that does not is deleted with its code.

export interface FlagInfo {
  /** The general rule the change follows, in one sentence. */
  says: string;
  /** What a person's own Bungee uses. */
  on: boolean;
  /** The round of work it came from. */
  since: string;
}

export const FLAGS = {
  'full-tree': {
    says: 'If an app shows its page but not what can be done there, ask it for the rest and wait for the answer.',
    on: false, since: 'Round 1',
  },
  'true-press': {
    says: 'A method the control does not offer has not worked, whatever the answer was.',
    on: false, since: 'Round 1',
  },
  'pages-below': {
    says: 'What has no area is not on the screen, and what is cut off at an edge continues past it.',
    on: false, since: 'Round 1',
  },
  'find-again': {
    says: 'Find a target again by what it is, not by where it was, and only when there is no doubt.',
    on: false, since: 'Round 1',
  },
  'whole-text': {
    says: 'Show text as it is, and where it is cut, say so.',
    on: false, since: 'Round 1',
  },
  'open-list': {
    says: 'A list that is open is part of what is on the screen, whoever draws it.',
    on: false, since: 'Round 1',
  },
  'count-said': {
    says: 'Doubt a result only when something contradicts it.',
    on: false, since: 'Round 1',
  },
  'nothing-in-front': {
    says: 'When there is nothing to see, say why, not that seeing failed.',
    on: false, since: 'Round 1',
  },
  'made-up-names': {
    says: 'Teach with made-up examples, so that no real app or site is the expected one.',
    on: false, since: 'Round 1',
  },
} as const satisfies Record<string, FlagInfo>;

export type Flags = Readonly<Record<string, boolean>>;

/** Every flag with its value: the defaults, changed by `asked` ("name" turns one on, "no-name" off). */
export function resolveFlags(asked: readonly string[] = [], registry: Readonly<Record<string, FlagInfo>> = FLAGS): Flags {
  const out: Record<string, boolean> = Object.fromEntries(Object.entries(registry).map(([k, f]) => [k, f.on]));
  for (const a of asked) {
    const off = !Object.hasOwn(registry, a) && a.startsWith('no-');
    const name = off ? a.slice(3) : a;
    if (!Object.hasOwn(registry, name)) throw new Error(`There is no flag called "${name}". Flags: ${Object.keys(registry).join(', ') || 'none yet'}.`);
    out[name] = !off;
  }
  return out;
}

/** The flags that are on, for a driver call. Nothing at all when none is, so the call is the everyday one. */
export function tryOut(flags: Flags): { tryOut?: string[] } {
  const on = Object.keys(flags).filter((k) => flags[k]);
  return on.length > 0 ? { tryOut: on } : {};
}
