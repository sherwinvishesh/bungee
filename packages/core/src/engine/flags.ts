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

export const FLAGS = {} as const satisfies Record<string, FlagInfo>;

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
