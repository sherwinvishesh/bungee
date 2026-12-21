// "Report a bad run", the maintainer's end. A saved report tells its story, and once somebody
// says which control was the right one on one of its screens, that screen joins the step bank:
// a test then checks for good that the control is in what the model is shown.
//
// A report is written by a stranger. Nothing in it is run, and nothing in it reaches the
// terminal as anything but plain words.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { describeScreen, readBadRun, type BadRun } from '@bungee/core';
import type { Role, Snapshot, SnapshotElement } from '@bungee/driver';
import { readBank, sightOf, type BankEntry } from './bank';

/** Committed, unlike the reports themselves, which stay in `sandbox/reports/`. */
export const REPORTED = resolve('packages', 'bench', 'gauntlet', 'reported');

/** What reports have taught so far. */
export const readReported = (dir = REPORTED): BankEntry[] => (existsSync(dir) ? readBank(dir) : []);

/** A stranger's text for a terminal: one line, no control characters, no hidden direction marks. */
const plain = (s: unknown): string => String(s ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim();

type Element = BadRun['screens'][number]['elements'][number];

function elementOf(e: Element): SnapshotElement {
  const is = new Set(Array.isArray(e.is) ? e.is : []);
  const checked = is.has('checked') ? true : is.has('unchecked') ? false : is.has('part checked') ? ('mixed' as const) : undefined;
  return {
    ref: plain(e.ref),
    role: plain(e.role) as Role,
    name: plain(e.name),
    ...(e.native ? { nativeRole: plain(e.native) } : {}),
    ...(e.value ? { value: plain(e.value) } : {}),
    ...(e.bounds ? { bounds: { x: Number(e.bounds.x) || 0, y: Number(e.bounds.y) || 0, width: Number(e.bounds.width) || 0, height: Number(e.bounds.height) || 0 } } : {}),
    ...(e.parent ? { parent: plain(e.parent) } : {}),
    depth: Number(e.depth) || 0,
    enabled: !is.has('off'),
    focused: is.has('focused'),
    secure: is.has('secret'),
    ...(checked === undefined ? {} : { checked }),
    ...(is.has('selected') ? { selected: true } : {}),
    ...(is.has('open') ? { expanded: true } : is.has('closed') ? { expanded: false } : {}),
    ...(is.has('in a dialog') ? { inDialog: true } : {}),
    ...(is.has('unnamed') ? { unnamed: true } : {}),
    actions: Array.isArray(e.actions) ? e.actions.map(plain) : [],
  };
}

/** One of a report's screens as Bungee saw it, but for the written text, which the report holds only the length of. */
export function screenOf(r: BadRun, n: number): Snapshot {
  const s = r.screens[n - 1];
  if (!s) throw new Error(r.screens.length === 0 ? 'This report holds no screens.' : `This report holds screens 1 to ${r.screens.length}.`);
  const elements = (Array.isArray(s.elements) ? s.elements : []).map(elementOf);
  return {
    id: `reported-${n}`,
    takenAt: 0,
    app: { appId: 'reported', name: plain(s.app), pid: 0, frontmost: true, isOwn: false },
    window: null,
    elements,
    truncated: false,
    ...(s.more ? { offscreen: true } : {}),
    secureFocus: elements.some((e) => e.secure && e.focused),
    elapsedMs: 0,
  };
}

/** The screen each step was decided on: the last one seen before it. 0 when that one was not kept. */
const seenBefore = (r: BadRun, at: number): number => r.screens.filter((s) => s.at <= at).length;

export function story(r: BadRun): string[] {
  const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
  return [
    `Asked:    ${plain(r.request)}`,
    ...(r.note ? [`Wrong:    ${plain(r.note)}`] : []),
    `Ended:    ${plain(r.status)}. ${plain(r.summary)}`,
    `Bungee ${plain(r.about.bungee)}, ${plain(r.about.system)}, ${plain(r.about.model)}`,
    '',
    ...r.steps.map((s) => {
      const on = s.control ? ` ${plain(s.control.role)} "${plain(s.control.name)}"` : '';
      const how = [s.with ? plain(s.with) : '', plain(s.result), s.saw ? `saw ${plain(s.saw)}` : '', s.reason ? plain(s.reason) : ''].filter(Boolean).join('; ');
      const n = seenBefore(r, s.at);
      return `${String(s.step).padStart(3)}  ${seconds(s.at).padStart(7)}  ${n ? `screen ${n}` : 'no screen'}  ${plain(s.verb)}${on}: ${how}`;
    }),
    '',
    `${r.screens.length} ${r.screens.length === 1 ? 'screen' : 'screens'} kept${r.left ? `, ${r.left} older ones left out` : ''}.`,
  ];
}

/** The control named as `e12` or as `button:Captions`. */
function controlOn(screen: Snapshot, which: string): SnapshotElement {
  const [, role, name] = /^([a-z]+):(.*)$/su.exec(which) ?? [];
  const found = screen.elements.filter((e) => (role === undefined ? e.ref === which : e.role === role && e.name === name));
  if (found.length === 1) return found[0]!;
  if (found.length > 1) throw new Error(`${found.length} controls on that screen are called that: ${found.map((e) => e.ref).join(', ')}. Say which by its number.`);
  throw new Error('That control is not on that screen, so Bungee never saw it. That is a gap in the driver, and needs a practice scene that shows it.');
}

const WRITTEN: ReadonlySet<string> = new Set(['textfield', 'textarea', 'searchfield', 'securefield', 'combobox']);

/** One screen with its right control, in the step bank's own form. */
export function lesson(r: BadRun, id: string, o: { screen: number; press: string; step?: string }): BankEntry {
  const screen = screenOf(r, o.screen);
  const target = controlOn(screen, o.press);
  return {
    task: `${id}-screen-${o.screen}`,
    seed: 0,
    world: 'reported',
    ok: true,
    words: plain(r.request),
    steps: [{ step: { intent: o.step ?? 'the next one towards that', do: WRITTEN.has(target.role) ? 'focus' : 'press', role: target.role, name: target.name }, screen, target }],
  };
}

export function fromReport(file: string, o: { screen?: number; press?: string; step?: string; dir?: string }, say: (s: string) => void): void {
  const r = readBadRun(readFileSync(file, 'utf8'));
  if (!o.screen) {
    for (const x of story(r)) say(x);
    if (r.screens.length) say('See what Bungee was shown with --screen <n>. Then name the control that was right there: --screen <n> --press "button:Its name".');
    return;
  }
  if (!o.press) {
    say(describeScreen(screenOf(r, o.screen)));
    return;
  }
  const id = basename(file).replace(/\.json$/, '').replace(/[^A-Za-z0-9-]+/g, '-');
  const entry = lesson(r, id, { screen: o.screen, press: o.press, ...(o.step ? { step: o.step } : {}) });
  const dir = o.dir ?? REPORTED;
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${entry.task}.json`);
  writeFileSync(path, `${JSON.stringify(entry, null, 1)}\n`);
  say(`Saved as ${path}`);
  const sight = sightOf(entry.steps[0]!);
  say(sight === 'shown' ? 'The model was shown that control, so the mistake was in choosing. The bank now asks for it.' : `The model was not shown that control (${sight}), so npm test now fails until it is.`);
}
