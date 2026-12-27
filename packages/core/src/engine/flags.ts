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
    on: true, since: 'Round 1',
  },
  'true-press': {
    says: 'A method the control does not offer has not worked, whatever the answer was.',
    on: true, since: 'Round 1',
  },
  'pages-below': {
    says: 'What has no area is not on the screen, and what is cut off at an edge continues past it.',
    on: true, since: 'Round 1',
  },
  'find-again': {
    says: 'Find a target again by what it is, not by where it was, and only when there is no doubt.',
    on: true, since: 'Round 1',
  },
  'whole-text': {
    says: 'Show text as it is, and where it is cut, say so.',
    on: true, since: 'Round 1',
  },
  'open-list': {
    says: 'A list that is open is part of what is on the screen, whoever draws it.',
    on: true, since: 'Round 1',
  },
  'count-said': {
    says: 'Doubt a result only when something contradicts it.',
    on: true, since: 'Round 1',
  },
  'nothing-in-front': {
    says: 'When there is nothing to see, say why, not that seeing failed.',
    on: true, since: 'Round 1',
  },
  'telling-state': {
    says: 'A state that everything of a kind shares says nothing, so leave it out.',
    on: true, since: 'Round 2',
  },
  'what-changed': {
    says: 'After a step, say what it changed; when nothing did, say so in those words.',
    on: true, since: 'Round 2',
  },
  'drag': {
    says: 'What a person can do with a pointer, the driver can do.',
    on: true, since: 'Round 2',
  },
  'said-no': {
    says: 'A step that was refused has not been done.',
    on: true, since: 'Round 2',
  },
  'look-harder': {
    says: 'When the list has nothing to say about a step, look at the picture.',
    on: true, since: 'Round 2',
  },
  'press-only': {
    says: 'A click ends the task only when a click was all that was asked for.',
    on: true, since: 'Round 2',
  },
  'keep-breaks': {
    says: 'What is written back keeps the line breaks that were there and not shown.',
    on: true, since: 'Round 2',
  },
  'line-end': {
    says: 'The end of a text is part of it: Enter on an empty last line is held back once.',
    on: true, since: 'Round 2',
  },
  'caret-moved': {
    says: 'A key for the start or end of a text is judged by where the caret is afterwards.',
    on: true, since: 'Round 2',
  },
  'grouped-digits': {
    says: 'A figure with grouped digits is read every way it can be meant before a sum is called wrong.',
    on: true, since: 'Round 2',
  },
  'plus-key': {
    says: 'The key that carries the plus sign can be named by it.',
    on: true, since: 'Round 2',
  },
  'unknown-state': {
    says: 'A state Bungee can not read is said to be unknown, and is not pressed twice to find out.',
    on: true, since: 'Round 2',
  },
  'moving-keys': {
    says: 'A key that moves the focus or the caret is not a repeat of itself.',
    on: true, since: 'Round 2',
  },
  'native-state': {
    says: 'A switch is read as a switch, with its state, whatever role it borrows.',
    on: true, since: 'Round 2',
  },
  'rows-below': {
    says: 'A table that has more rows than it shows says how many, and lists the ones it shows.',
    on: true, since: 'Round 2',
  },
  'did-something': {
    says: 'A request to do something is not answered by doing nothing while part of the window is unseen.',
    on: true, since: 'Round 2',
  },
  'honest-notes': {
    says: 'A note says only what Bungee knows: not that a save did nothing, that a window closed, or that an app forbids a choice.',
    on: true, since: 'Round 2',
  },
  'still-first': {
    says: 'Before a pointer press, the target must have stopped moving.',
    on: true, since: 'Round 2',
  },
  'shortcut-looks': {
    says: 'After a shortcut that may open something, look before typing.',
    on: true, since: 'Round 2',
  },
  'slivers': {
    says: 'What a box cuts off is not on the screen, and the box is what has to be scrolled.',
    on: true, since: 'Round 2',
  },
  'real-keys': {
    says: 'A field may only listen to keys, so type as a hand does: one key at a time.',
    on: true, since: 'Round 2',
  },
  'menu-settles': {
    says: 'What a menu command changed is read after the app has had time to change it.',
    on: true, since: 'Round 2',
  },
  'native-date': {
    says: 'A value the system knows as more than text is read and set as what it is.',
    on: true, since: 'Round 2',
  },
  'last-look': {
    says: 'Before saying it can not, or asking the person about the screen, look at the picture.',
    on: true, since: 'Round 2',
  },
  'made-up-names': {
    says: 'Teach with made-up examples, so that no real app or site is the expected one.',
    on: true, since: 'Round 1',
  },
  'see-surfaces': {
    says: 'A large part of the window that the list says nothing about is looked at, whatever kind of thing it is.',
    on: true, since: 'Round 3',
  },
  'ask-to-look': {
    says: 'The model may ask to see a picture of the window.',
    on: true, since: 'Round 3',
  },
  'page-opens': {
    says: 'After a click on a link, wait for the page to open before going by the screen.',
    on: true, since: 'Round 3',
  },
  'going-round': {
    says: 'A screen that keeps coming back means the steps in between lead nowhere, so say it.',
    on: true, since: 'Round 3',
  },
  'name-grew': {
    says: 'A control whose name only gained or changed an ending is the same control, and is judged again before it is pressed.',
    on: true, since: 'Round 3',
  },
  'heard-wrong': {
    says: 'When the person corrects what was heard, the last reading was wrong and is not given again.',
    on: true, since: 'Round 3',
  },
  // Round 4: a game played in the owner's own browser, and played again by the engine in a hidden one.
  'press-in-picture': {
    says: 'A press on a place in a map, a game or a drawing goes to that very place, and the model sees what it did before the next step.',
    on: true, since: 'Round 4',
  },
  'keeps-track': {
    says: 'What a task has done is part of what the model has to know, however long the task gets.',
    on: true, since: 'Round 5',
  },
  'as-asked': {
    says: 'When the person says how to do it, that way is part of the task, not only where it ends.',
    on: true, since: 'Round 5',
  },
  'goes-on': {
    says: 'A question is for what only the person knows, never for whether to go on.',
    on: true, since: 'Round 5',
  },
  'answer-carries': {
    says: 'A task that stops with a question and the answer to it are one piece of work.',
    on: true, since: 'Round 5',
  },
  'surface-spread': {
    says: 'How much of a surface is described goes by where things are, not by how many there are: a strip of adverts describes nothing else.',
    on: true, since: 'Round 4',
  },
  'keep-seeing': {
    says: 'One picture that could not be taken does not end pictures for the task, and a step that failed is followed by a picture.',
    on: true, since: 'Round 4',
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

/** Exactly these flags and no others, whatever the defaults are: for showing what one of them does on its own. */
export function onlyFlags(names: readonly string[], registry: Readonly<Record<string, FlagInfo>> = FLAGS): Flags {
  return resolveFlags([...Object.keys(registry).filter((k) => !names.includes(k)).map((k) => `no-${k}`), ...names], registry);
}

/** The flags that are on, for a driver call. Nothing at all when none is, so the call is the everyday one. */
export function tryOut(flags: Flags): { tryOut?: string[] } {
  const on = Object.keys(flags).filter((k) => flags[k]);
  return on.length > 0 ? { tryOut: on } : {};
}
