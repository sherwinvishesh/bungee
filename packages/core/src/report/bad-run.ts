// "Report a bad run": one finished task, written so that a stranger can see what went wrong and
// not what the person was working on. The journal gives the steps. The screens, when there are
// any, are the ones Bungee held in memory. The person reads this exact text before it is saved.
//
// The rule throughout: what a control is called is kept, because a run can't be followed without
// it. What people wrote, and anything that isn't plainly a control, becomes its length.

import type { Snapshot, SnapshotElement } from '@bungee/driver';
import type { ModelAction } from '../actions/types';
import { siteOf } from '../actions/web';
import type { JournalRecord, StepStatus, StepView, TaskView, TimingRecord } from '../engine/journal';

export interface ReportedControl {
  role: string;
  name: string;
}

export interface ReportedStep {
  step: number;
  /** Milliseconds since the task began. */
  at: number;
  verb: string;
  app?: string;
  control?: ReportedControl;
  /** What the step was given, with written text shown as its length. */
  with?: string;
  result: StepStatus;
  /** For a step that ran: whether the screen showed that it worked. */
  saw?: 'the change' | 'no change';
  approved?: true;
  reason?: string;
}

export interface ReportedElement extends ReportedControl {
  ref: string;
  parent?: string;
  depth: number;
  native?: string;
  value?: string;
  bounds?: SnapshotElement['bounds'];
  actions?: string[];
  /** Only the states that are out of the ordinary: "off", "focused", "secret", "checked", "unchecked" and so on. */
  is?: string[];
}

export interface ReportedScreen {
  at: number;
  app: string;
  /** There was more on the screen than is listed here. */
  more: boolean;
  elements: ReportedElement[];
}

export interface BadRun {
  report: 1;
  about: { bungee: string; system: string; model: string };
  note?: string;
  request: string;
  words: { from: 'person' | 'agent'; text: string }[];
  status: string;
  summary: string;
  steps: ReportedStep[];
  /** Milliseconds spent looking, thinking and paused. */
  time: Partial<Record<TimingRecord['what'], number>>;
  screens: ReportedScreen[];
  /** Older screens that were left out. */
  left: number;
}

/** How many of a task's screens a report holds: the newest. */
export const REPORT_SCREENS = 30;
const ELEMENTS = 400;

/** Controls whose name is a label somebody designed. Rows, cells and list items hold what people wrote. */
const LABELLED: ReadonlySet<string> = new Set(['button', 'link', 'textfield', 'textarea', 'securefield', 'searchfield', 'checkbox', 'switch', 'radio', 'combobox', 'popup', 'menuitem', 'tab', 'slider', 'stepper', 'toolbar', 'webarea']);
/** A label this long is a headline or a message that happens to be clickable. */
const LONGEST_LABEL = 60;

const sized = (s: string): string => (s === '' ? '' : `[${s.length} characters]`);

const HOME = String.raw`(?:\/Users\/|\/home\/|\/Volumes\/|~\/|[A-Za-z]:\\Users\\)`;
const PATH = new RegExp(String.raw`${HOME}(?:[^\n"'\x60]*[\/\\])?(?:[^\n"'\x60\/\\]{0,100}?\.[A-Za-z0-9]{1,8}\b|[^\s"'\x60,;)]*)`, 'gu');

/** Takes addresses, keys, long numbers, file paths and the inside of links out of ordinary words. */
export function hideSecrets(text: string): string {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"')\]]+/giu, (u) => {
      const end = /[.,;:!?]+$/.exec(u)?.[0] ?? '';
      const site = siteOf(u.slice(0, u.length - end.length));
      return `${site.includes('/') || site === '' ? '[link]' : site}${end}`;
    })
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu, '[email]')
    .replace(/\b((?:[\p{L}\p{N}-]+\.)+\p{L}{2,})\/[^\s<>"')\]]+/gu, '$1')
    .replace(PATH, '~/[path]')
    .replace(/\b(?:sk|pk|rk|gh[a-z]|xox[a-z]|github_pat|AKIA|AIza|eyJ)[-_A-Za-z0-9.]{12,}/g, '[key]')
    .replace(/(?<![\w-])(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{24,}(?![\w-])/g, '[key]')
    .replace(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g, '[number]')
    .replace(/\+?\(?\p{Nd}(?:[\p{Nd} ().-]*\p{Nd})?/gu, (n) => {
      const digits = n.match(/\p{Nd}/gu)!.length;
      if (/^\d{4}-\d{2}-\d{2}$/.test(n)) return n;
      return digits >= 7 || /^\p{Nd}{6}$/u.test(n) ? '[number]' : n;
    });
}

const label = (role: string, name: string): string => (LABELLED.has(role) && name.length <= LONGEST_LABEL ? hideSecrets(name) : sized(name));

const base = (path: string): string => path.split(/[/\\]/).filter(Boolean).at(-1) ?? '';
const fileMark = (name: string): string => `[file]${/\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0] ?? ''}`;

/** Every file name the task's own steps used. */
const fileNames = (steps: readonly StepView[]): string[] => steps.flatMap(({ action: a }) => ('path' in a ? [base(a.path), ...('to' in a ? [base(a.to)] : [])] : []));

/** What the task's steps typed, and what the fields held before and after. */
const written = (steps: readonly StepView[]): string[] => steps.flatMap(({ action: a, before, after }) => ['text' in a ? a.text : '', before?.value ?? '', after?.value ?? '']);

/** Takes the given strings out, longest first, so that no part of a longer one is left behind. */
function without(text: string, strings: readonly string[], mark: (s: string) => string): string {
  return [...new Set(strings)].filter((s) => s.trim().length >= 4).sort((a, b) => b.length - a.length).reduce((t, s) => t.replaceAll(s, () => mark(s)), text);
}

function given(a: ModelAction, told: (s: string) => string): string | undefined {
  switch (a.do) {
    case 'click':
      return [a.double ? 'double' : '', a.right ? 'right' : '', 'x' in a ? 'by place' : ''].filter(Boolean).join(', ') || undefined;
    case 'fill':
    case 'type':
      return sized(a.text);
    case 'check':
      return a.on ? 'on' : 'off';
    case 'drag':
      return a.edge ? `to the ${a.edge} edge` : undefined;
    case 'select':
      return label('menuitem', a.option);
    case 'set':
      return String(a.value);
    case 'key':
      // A key on its own can be a letter of something being written.
      return /^\S$/u.test(a.keys) ? sized(a.keys) : a.keys;
    case 'scroll':
      return a.direction;
    case 'open':
    case 'switch':
      return hideSecrets(a.app);
    case 'go':
      return hideSecrets(siteOf(a.url));
    case 'wait':
      return `${a.ms} ms`;
    case 'look':
      return '';
    case 'ask':
      return told(a.question);
    case 'done':
      return told(a.summary);
    case 'fail':
      return told(a.reason);
    case 'list':
    case 'bin':
      return fileMark(base(a.path));
    case 'rename':
    case 'move':
    case 'copy':
      return `${fileMark(base(a.path))} to ${fileMark(base(a.to))}`;
  }
}

function stepOf(s: StepView, began: number, told: (s: string) => string): ReportedStep {
  const point = !s.target && s.action.do === 'click' && s.action.name ? { role: 'unknown', name: s.action.name } : null;
  const control = s.target ?? point;
  const what = given(s.action, told);
  return {
    step: s.step,
    at: s.at - began,
    verb: s.action.do,
    ...(s.app ? { app: s.app.name } : {}),
    ...(control ? { control: { role: control.role, name: label(control.role, control.name) } } : {}),
    ...(what ? { with: what } : {}),
    result: s.status,
    ...(s.status === 'done' ? { saw: s.confirmed ? 'the change' as const : 'no change' as const } : {}),
    ...(s.approved ? { approved: true as const } : {}),
    ...(s.reason ? { reason: told(s.reason) } : {}),
  };
}

function elementOf(e: SnapshotElement): ReportedElement {
  const secret = e.secure || e.role === 'securefield';
  // A slider's number is a position, not something anybody wrote.
  const value = secret || !e.value ? '' : (e.role === 'slider' || e.role === 'stepper') && e.value.length <= 12 ? hideSecrets(e.value) : sized(e.value);
  const is = [
    e.enabled ? '' : 'off', e.focused ? 'focused' : '', secret ? 'secret' : '', e.inDialog ? 'in a dialog' : '', e.unnamed ? 'unnamed' : '',
    e.checked === undefined ? '' : e.checked === true ? 'checked' : e.checked === false ? 'unchecked' : 'part checked',
    e.selected ? 'selected' : '', e.expanded === undefined ? '' : e.expanded ? 'open' : 'closed',
  ].filter(Boolean);
  return {
    ref: e.ref,
    role: e.role,
    name: label(e.role, e.name),
    ...(e.parent ? { parent: e.parent } : {}),
    depth: e.depth,
    ...(e.nativeRole ? { native: e.nativeRole } : {}),
    ...(value ? { value } : {}),
    ...(e.bounds ? { bounds: e.bounds } : {}),
    ...(e.actions.length ? { actions: [...e.actions] } : {}),
    ...(is.length ? { is } : {}),
  };
}

export function badRun(from: {
  task: TaskView;
  records: readonly JournalRecord[];
  about: Omit<BadRun['about'], 'model'>;
  screens?: readonly { at: number; snap: Snapshot }[];
  /** Older screens that were not kept at all. */
  lost?: number;
}): BadRun {
  const { task } = from;
  const files = fileNames(task.steps);
  const texts = written(task.steps);
  // The person's own words stay, or nobody could tell what was wanted. What Bungee said may quote a field.
  const asked = (s: string): string => hideSecrets(without(s, files, fileMark));
  const told = (s: string): string => asked(without(s, texts, sized));
  const own = from.records.filter((r) => 'task' in r && r.task === task.task);
  const time: BadRun['time'] = {};
  for (const r of own) if (r.type === 'timing') time[r.what] = (time[r.what] ?? 0) + r.ms;
  const all = from.screens ?? [];
  const kept = all.slice(-REPORT_SCREENS);
  return {
    report: 1,
    about: { ...from.about, model: task.provider },
    request: asked(task.request),
    words: own.flatMap((r) => (r.type === 'words' ? [{ from: r.from, text: asked(r.text) }] : [])),
    status: task.status ?? 'unfinished',
    summary: told(task.summary ?? ''),
    steps: task.steps.map((s) => stepOf(s, task.at, told)),
    time,
    screens: kept.map(({ at, snap }) => ({
      at: at - task.at,
      app: snap.app?.name ?? 'none',
      more: snap.truncated || snap.offscreen === true || snap.elements.length > ELEMENTS,
      elements: snap.elements.slice(0, ELEMENTS).map(elementOf),
    })),
    left: all.length - kept.length + (from.lost ?? 0),
  };
}

/** The same report with what the person says went wrong, or without it when they say nothing. */
export function withNote(r: BadRun, note: string): BadRun {
  const { report, about, note: _before, ...rest } = r;
  const said = hideSecrets(note.trim());
  return { report, about, ...(said ? { note: said } : {}), ...rest };
}

/** The report exactly as the person sees it and as it is saved. */
export const badRunText = (r: BadRun): string => `${JSON.stringify(r, null, 1)}\n`;

/** Reads a report somebody else may have written, so nothing about its shape is taken on trust. */
export function readBadRun(text: string): BadRun {
  const no = (): never => {
    throw new Error('This is not a Bungee report.');
  };
  let r: Partial<BadRun> | null = null;
  try {
    r = JSON.parse(text) as Partial<BadRun> | null;
  } catch {
    no();
  }
  const good = r && r.report === 1 && typeof r.request === 'string' && typeof r.status === 'string' && [r.steps, r.screens, r.words].every(Array.isArray) && typeof r.about === 'object' && r.about !== null;
  return good ? (r as BadRun) : no();
}
