// Plays a scripted solution through Bungee's own driver, with no model. It answers two
// questions: can Bungee do this task at all, and what was on the screen, and where was the
// right control, at each step (the step bank).

import type { ActionReceipt, DesktopDriver, DriverAction, Role, Snapshot, SnapshotElement } from '@bungee/driver';
import { macLocale, sleep } from './mac';
import type { Step } from './types';
import type { Opened } from './world';

/** Something the driver has no way of doing. A finding about Bungee, not about the task. */
export class DriverGap extends Error {}

export interface Taken {
  step: Step;
  screen: Snapshot;
  /** The control the step is about, or null for keys and places on a canvas. */
  target: SnapshotElement | null;
}

const ROLES: Record<string, readonly Role[]> = {
  // A page's button that opens something is a pop-up button to macOS.
  button: ['button', 'popup'],
  textbox: ['textfield', 'textarea', 'searchfield', 'securefield'],
  searchbox: ['searchfield', 'textfield'],
  checkbox: ['checkbox', 'switch'],
  switch: ['switch', 'checkbox'],
  combobox: ['combobox', 'popup', 'textfield', 'searchfield'],
  option: ['listitem', 'menuitem', 'other', 'text', 'button'],
  listitem: ['listitem', 'group'],
  gridcell: ['cell', 'button'],
  cell: ['cell', 'textfield', 'text'],
  row: ['row', 'text', 'cell', 'listitem'],
  tab: ['tab', 'radio', 'button'],
  heading: ['heading', 'text'],
  stepper: ['stepper'],
  dialog: ['dialog'],
};

const said = (e: SnapshotElement): string[] => [e.name, e.value ?? '', e.description ?? ''].map((s) => s.trim());

export function pick(s: Snapshot, role: string, name: string, nth = 0, like = false): SnapshotElement | null {
  const loose = role === 'text' || role === 'any';
  const roles = ROLES[role] ?? [role as Role];
  // Asking for no name means a control that has none, not a named one with an empty value.
  const fits = (e: SnapshotElement): boolean => (name === '' ? e.name.trim() === '' : like ? said(e).some((x) => x.startsWith(name)) : said(e).includes(name));
  const ok = s.elements.filter((e) => (loose || roles.includes(e.role)) && fits(e));
  // Where the name is all we have, a control beats the words beside it.
  const sorted = role === 'any' ? [...ok].sort((a, b) => Number(a.role === 'text') - Number(b.role === 'text')) : ok;
  return sorted[nth] ?? null;
}

const PLAYWRIGHT_KEYS: Record<string, string> = { Meta: 'cmd', Control: 'ctrl', Alt: 'alt', Shift: 'shift', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
export const comboOf = (s: string): string => s.split('+').map((k) => PLAYWRIGHT_KEYS[k] ?? k.toLowerCase()).join('+');

export class Hands {
  readonly taken: Taken[] = [];
  /** What was on the screen when a step could not go on. */
  stuck: Snapshot | null = null;
  /** The app the current step is in. */
  private app: string;

  constructor(
    private readonly desk: DesktopDriver,
    private readonly world: Opened,
    /** Behaviours being measured, for every look and action. */
    private readonly measured: { tryOut?: string[] } = {},
  ) {
    this.app = `pid:${world.pid}`;
  }

  look(): Promise<Snapshot> {
    return this.desk.snapshot({ appId: this.app, maxElements: 400, timeoutMs: 4000, ...this.measured });
  }

  private async do(a: DriverAction): Promise<ActionReceipt> {
    const r = await this.desk.act(a, { mode: 'drive', timeoutMs: 5000, ...this.measured });
    if (!r.ok) throw new DriverGap(`${a.kind} was refused: ${r.reason ?? 'no reason'}${r.detail ? ` (${r.detail})` : ''}`);
    return r;
  }

  /** Looks until the control is there, rolling down when it is out of sight. */
  private async find(role: string, name: string, nth = 0, like = false): Promise<{ s: Snapshot; e: SnapshotElement }> {
    const end = Date.now() + 25_000;
    let still = 0;
    let last = '';
    for (;;) {
      const s = await this.look();
      const e = pick(s, role, name, nth, like);
      if (e) return { s, e };
      const now = s.elements.map((x) => `${x.role}${x.name}${x.value ?? ''}`).join('|');
      still = now === last ? still + 1 : 0;
      last = now;
      if (Date.now() > end || still > 6) {
        this.stuck = s;
        throw new DriverGap(`could not see ${role} "${name}"${nth ? ` number ${nth + 1}` : ''} among ${s.elements.length} elements`);
      }
      const area = s.offscreen ? s.elements.findLast((x) => x.role === 'scrollarea' || x.role === 'webarea' || x.role === 'list' || x.role === 'table') : undefined;
      if (area && still > 0) await this.desk.act({ kind: 'scroll', target: this.at(s, area), direction: 'down', amount: 5 }, { mode: 'drive', timeoutMs: 5000, ...this.measured });
      await sleep(250);
    }
  }

  private at(s: Snapshot, e: SnapshotElement): { snapshotId: string; ref: string; expect: { role: Role; name: string } } {
    return { snapshotId: s.id, ref: e.ref, expect: { role: e.role, name: e.name } };
  }

  async play(steps: Step[]): Promise<void> {
    for (const step of steps) {
      await this.goTo(step.app);
      if (step.after) await this.find('text', step.after);
      await this.one(step);
      await sleep(350);
    }
  }

  /** Brings the step's app to the front when it is another one, as a person would. */
  private async goTo(name: string | undefined): Promise<void> {
    const closed = name === undefined ? undefined : this.world.closed?.[name];
    if (closed !== undefined) {
      if (this.app === closed) return;
      this.app = closed;
      await this.do({ kind: 'openApp', name: name! });
      await sleep(2000);
      return;
    }
    const pid = name === undefined ? this.world.pid : this.world.pids?.[name];
    if (pid === undefined) throw new Error(`The task has no app called ${name}.`);
    if (this.app === `pid:${pid}`) return;
    this.app = `pid:${pid}`;
    await this.do({ kind: 'activateApp', appId: this.app });
    await sleep(500);
  }

  /** The way a person sets a date field: part by part, in the order this Mac writes dates. */
  private async typeDate(target: { snapshotId: string; ref: string }, iso: string): Promise<void> {
    const [year, month, day] = iso.split('-') as [string, string, string];
    const order = new Intl.DateTimeFormat(macLocale(), { year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(new Date()).map((p) => p.type);
    await this.do({ kind: 'focus', target });
    for (const part of order.filter((p) => p === 'day' || p === 'month' || p === 'year')) {
      await this.do({ kind: 'type', text: part === 'day' ? day : part === 'month' ? month : year });
      await this.do({ kind: 'key', combo: 'right', appId: this.app });
    }
  }

  private async one(step: Step): Promise<void> {
    if (step.do === 'hover' || step.do === 'drag') throw new DriverGap(`the driver has no way to ${step.do}`);
    if (step.do === 'key') {
      this.taken.push({ step, screen: await this.look(), target: null });
      await this.do({ kind: 'key', combo: comboOf(step.text!), appId: this.app });
      return;
    }
    if (step.do === 'type' && step.role === undefined) {
      this.taken.push({ step, screen: await this.look(), target: null });
      await this.do({ kind: 'type', text: step.text! });
      return;
    }
    if (step.do === 'spot') {
      const screen = await this.look();
      const [x, y] = step.text!.split(',').map(Number) as [number, number];
      const from = this.world.place?.(step.name ?? '') ?? screen.elements.find((e) => e.role === 'canvas' && e.bounds)?.bounds;
      if (!from) throw new DriverGap('the canvas is not on the list, so there is no place to click');
      this.taken.push({ step, screen, target: null });
      await this.do({ kind: 'click', point: { x: from.x + x, y: from.y + y }, appId: this.app });
      return;
    }
    if (step.do === 'shut') {
      const screen = await this.look();
      const e = screen.elements.filter((x) => x.role === 'button' && x.inDialog)[step.nth ?? 0];
      if (!e) throw new DriverGap('no button was seen inside a dialog');
      throw new DriverGap('which button agrees to nothing is only marked inside the page');
    }
    const { s, e } = await this.find(step.role!, step.name!, step.nth, step.like);
    this.taken.push({ step, screen: s, target: e });
    const target = this.at(s, e);
    switch (step.do) {
      case 'press':
        await this.do({ kind: 'press', target });
        return;
      case 'double':
        await this.do({ kind: 'click', target, count: 2 });
        return;
      case 'context':
        await this.do({ kind: 'click', target, button: 'right' });
        return;
      case 'focus':
        await this.do({ kind: 'focus', target });
        return;
      case 'triple':
        await this.do({ kind: 'click', target });
        await this.do({ kind: 'key', combo: 'cmd+a', appId: this.app });
        return;
      case 'press-key':
        await this.do({ kind: 'focus', target });
        await this.do({ kind: 'key', combo: comboOf(step.text!), appId: this.app });
        return;
      case 'set':
        if ((e.nativeRole ?? '').startsWith('AXDateTimeArea')) return this.typeDate(target, step.text!);
        await this.do({ kind: 'setValue', target, value: step.text! });
        return;
      case 'fill':
        await this.do({ kind: 'setValue', target, value: step.text! });
        return;
      case 'type':
        await this.do({ kind: 'type', target, text: step.text! });
        return;
      case 'choose':
        await this.do({ kind: 'select', target, option: step.text! });
        return;
      case 'select':
        await this.do({ kind: 'click', target });
        return;
      case 'unfold': {
        if (e.expanded) return;
        await this.do({ kind: 'click', target });
        await this.do({ kind: 'key', combo: 'right', appId: this.app });
        return;
      }
    }
  }
}
