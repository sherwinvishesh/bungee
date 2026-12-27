// Snap back: put a task's changes back, newest first.
//
// Every reversal is checked by reading the state back. Something the person
// changed after Bungee did is left alone. A step that can't be undone is said
// plainly. The first step that can't be put back stops the run, and the steps
// before it are reported as not tried. Snap back is journaled like a task, so
// a second run picks up where the first stopped.

import type { DesktopDriver, ElementState, Snapshot, Target } from '@bungee/driver';
import type { OsFamily } from '../instant/commands';
import { describeAction, type ModelAction } from '../actions/types';
import { siteOf } from '../actions/web';
import { placeOf, samePlace, SETTLED, type Journal, type ReversalResult, type Reversibility, type StepView, type Undo } from './journal';
import type { FileUndo } from '../files/tools';
import { plain } from '../plain';

/** What snap back needs from the file tools. */
export interface FileReverser {
  reverse(u: FileUndo): Promise<{ result: ReversalResult; reason: string }>;
}

export interface SnapBackOptions {
  /** The task to snap back. Default: the newest task that was work, not a snap back. */
  task?: string;
  /** Keep the steps up to and including this one, and reverse the rest ("snap back to step 3"). */
  toStep?: number;
  /** Only the newest step that changed something ("undo that"). */
  lastStepOnly?: boolean;
  os: OsFamily;
  /** How long to wait for a window to close or an app to quit. */
  waitMs?: number;
  signal?: AbortSignal;
  /** Each step as it is tried, for the timeline. The first call names the task. */
  onStep?: (task: string, s: StepResult) => void;
  /** For steps made with the file tools. */
  files?: FileReverser | null;
  /** The behaviours the task's own looks were made with. A look made another way can name or count things differently. */
  tryOut?: string[];
}

export interface StepResult {
  step: number;
  described: string;
  result: ReversalResult | 'not-reached';
  /** In words for the person. */
  reason: string;
}

export interface SnapBackResult {
  task: string | null;
  /** Nothing failed and nothing was left untried. Steps that can't be undone or were left on purpose don't count against it. */
  ok: boolean;
  /** Newest first, in the order they were tried. */
  steps: StepResult[];
  summary: string;
}

/** One row of the timeline the person sees: what Bungee did, whether it can be put back, and what happened when it was. */
export interface TimelineStep {
  step: number;
  label: string;
  mark: Reversibility;
  why: string | null;
  /** The latest snap back of this step. */
  back: { result: ReversalResult; reason: string | null } | null;
}

export interface Timeline {
  task: string;
  request: string;
  at: number;
  status: string | null;
  steps: TimelineStep[];
  /** Something in it is not yet back as it was. */
  canSnapBack: boolean;
}

/** The last task (or a named one) as the person sees it, read from the journal so it survives a restart. */
export function timeline(journal: Journal, taskId?: string): Timeline | null {
  const t = taskId ? journal.task(taskId) : journal.lastWorkTask();
  if (!t || t.snapBackOf) return null;
  const shown = t.steps.filter((s) => s.status !== 'failed' && (s.undo.length > 0 || s.reversibility !== 'can' || s.action.do !== 'wait'));
  return {
    task: t.task,
    request: t.request,
    at: t.at,
    status: t.status,
    steps: shown.map((s) => ({
      step: s.step,
      // A step the app never confirmed is not listed in the words of one that was.
      label: s.status === 'uncertain' ? `May have ${lowerFirst(say(s))}` : say(s),
      mark: s.reversibility,
      why: s.why ?? (s.status === 'uncertain' ? UNSURE : null),
      back: s.reversal ? { result: s.reversal.result, reason: s.reversal.reason ?? null } : null,
    })),
    canSnapBack: shown.some((s) => !(s.reversal && SETTLED.has(s.reversal.result))),
  };
}

type Outcome = { result: ReversalResult; reason: string };

const lowerFirst = (t: string): string => t.charAt(0).toLowerCase() + t.slice(1);
/** Said of a step with no answer from the app: it timed out, or Bungee was cut off in the middle of it. */
const UNSURE = 'The app did not answer in time, so Bungee does not know whether this happened.';

/** What a step would have left in the control it acted on, where its own words say so. A click or typed keys do not. */
function meantToLeave(a: ModelAction): Wanted | null {
  if (a.do === 'fill') return { key: 'value', value: a.text };
  if (a.do === 'check') return { key: 'checked', value: a.on };
  if (a.do === 'select') return { key: 'selectedOption', value: a.option };
  return null;
}

/** What to say when there is no step left to try. "Everything is back" is said only when it is. */
function nothingToDo(steps: StepView[], o: SnapBackOptions): string {
  // Going back to the last step, or past it, asks for nothing to be undone.
  if (o.toStep !== undefined && !steps.some((s) => s.step > o.toStep!)) {
    if (!steps.length) return 'That task changed nothing, so there was nothing to put back.';
    const last = Math.max(...steps.map((s) => s.step));
    if (o.toStep > last) return `That task has ${last === 1 ? 'one step' : `${last} steps`}, so there is no step ${o.toStep} to go back to. Nothing was put back.`;
    return `Step ${o.toStep} is where that task ended, so there was nothing after it to put back.`;
  }
  const kept = steps.filter((s) => (o.toStep === undefined || s.step > o.toStep) && s.reversal?.result === 'cannot');
  if (kept.length) return `Nothing more can be put back. ${kept.map((s) => `${say(s)}: this can't be undone.`).join(' ')}`;
  return o.toStep === undefined ? 'Everything in that task is already back as it was.' : `Everything after step ${o.toStep} is already back as it was.`;
}

/** Worst first: the step's result is the worst of its parts. */
const RANK: ReversalResult[] = ['failed', 'conflict', 'left', 'may-not', 'cannot', 'reversed', 'already', 'nothing'];

const POLL_MS = 100;

export async function snapBack(driver: DesktopDriver, journal: Journal, o: SnapBackOptions): Promise<SnapBackResult> {
  const task = o.task ? journal.task(o.task) : journal.lastWorkTask();
  if (!task) return { task: null, ok: false, steps: [], summary: 'There is nothing to snap back.' };
  if (task.snapBackOf) return { task: task.task, ok: false, steps: [], summary: 'That was itself a snap back. Redo is not part of this version.' };

  let todo = task.steps.filter((s) => !(s.reversal && SETTLED.has(s.reversal.result)));
  if (o.toStep !== undefined) todo = todo.filter((s) => s.step > o.toStep!);
  todo.sort((a, b) => b.step - a.step);
  if (o.lastStepOnly) todo = todo.filter((s) => s.status !== 'failed' && (s.undo.length > 0 || s.reversibility !== 'can')).slice(0, 1);
  if (todo.length === 0) return { task: task.task, ok: true, steps: [], summary: nothingToDo(task.steps, o) };

  const snapId = `${task.task}~snap~${Date.now().toString(36)}`;
  journal.startTask(snapId, { request: `Snap back: ${task.request}`, provider: 'none', level: 'none', mode: 'background', snapBackOf: task.task });
  const ctx: Ctx = { driver, os: o.os, waitMs: o.waitMs ?? 3000, snaps: new Map(), ourClipboardStamp: null, files: o.files ?? null, ...(o.tryOut ? { tryOut: o.tryOut } : {}) };
  const steps: StepResult[] = [];
  let stoppedAt: StepResult | null = null;
  for (const s of todo) {
    if (stoppedAt || o.signal?.aborted) {
      const res: StepResult = { step: s.step, described: say(s), result: 'not-reached', reason: stoppedAt ? `Not tried: step ${stoppedAt.step} could not be put back first.` : 'Not tried: snap back was stopped.' };
      steps.push(res);
      o.onStep?.(task.task, res);
      continue;
    }
    const of = { task: task.task, step: s.step };
    journal.reversal(snapId, of, 'start');
    const r = await reverseStep(ctx, s).catch((e: unknown): Outcome => ({ result: 'failed', reason: `Something went wrong: ${e instanceof Error ? e.message : String(e)}` }));
    journal.reversal(snapId, of, 'end', r.result, r.reason);
    const res: StepResult = { step: s.step, described: say(s), ...r };
    steps.push(res);
    o.onStep?.(task.task, res);
    if (r.result === 'failed') stoppedAt = res;
  }
  const ok = steps.every((s) => s.result !== 'failed' && s.result !== 'not-reached');
  const summary = summarize(steps);
  journal.endTask(snapId, ok ? 'done' : 'failed', summary);
  return { task: task.task, ok, steps, summary };
}

interface Ctx {
  driver: DesktopDriver;
  os: OsFamily;
  waitMs: number;
  /** One fresh snapshot per window or app, for finding targets again. */
  snaps: Map<string, Snapshot | null>;
  /** The clipboard stamp after snap back itself last set it, so an older step's restore is not mistaken for the person's copy. */
  ourClipboardStamp: string | null;
  files: FileReverser | null;
  tryOut?: string[];
}

const READ_BACK_TRIES = 8;
const READ_BACK_MS = 100;

async function reverseStep(ctx: Ctx, s: StepView): Promise<Outcome> {
  if (s.status === 'failed') return { result: 'nothing', reason: 'It did not happen, so there is nothing to put back.' };
  if (s.reversibility === 'cannot') return { result: 'cannot', reason: s.why && s.why !== "This can't be undone." ? `This can't be undone. ${s.why}` : "This can't be undone." };
  if (s.undo.length === 0) {
    if (s.reversibility === 'can') return { result: 'nothing', reason: 'Nothing to put back.' };
    return { result: 'may-not', reason: s.why ?? 'Bungee cannot tell what this changed, so it could not put it back.' };
  }
  const parts: Outcome[] = [];
  for (const u of s.undo) {
    const r = await applyUndo(ctx, s, u);
    // Bringing the earlier app back to the front is best effort and never decides the result.
    if (u.kind !== 'activate-app') parts.push(r);
    if (r.result === 'failed') break;
  }
  // Opening an app or a page is undone from what the app answered: the window it made, the app it started.
  // With no answer there is nothing to close, and "put back" would be said of an app that may still be open.
  if (parts.length === 0 && s.status === 'uncertain') return { result: 'may-not', reason: `${UNSURE} If it did, Bungee has no record of what to close: look for yourself.` };
  if (parts.length === 0) return { result: 'reversed', reason: 'Put back.' };
  const worst = parts.reduce((a, b) => (RANK.indexOf(b.result) < RANK.indexOf(a.result) ? b : a));
  // Reversed beats "already" when the parts are mixed: something was put back.
  if (worst.result === 'already' && parts.some((p) => p.result === 'reversed')) return parts.find((p) => p.result === 'reversed')!;
  return worst;
}

async function applyUndo(ctx: Ctx, s: StepView, u: Undo): Promise<Outcome> {
  const d = ctx.driver;
  switch (u.kind) {
    case 'set-value':
    case 'set-checked':
    case 'select': {
      if (u.kind === 'set-checked' && u.checked === 'mixed') return { result: 'may-not', reason: 'It was partly on before, and Bungee cannot set it back to that.' };
      const t = await locate(ctx, s, u.target);
      const now = t ? await d.readState(t).catch(() => null) : null;
      if (!t || !now) return { result: 'failed', reason: 'It is not on the screen any more, so Bungee could not put it back.' };
      const want = wanted(u);
      if (same(now, want)) return { result: 'already', reason: 'It was already as before.' };
      // Bungee's change is no longer there: the person changed it since. Leave their work alone.
      // The check is on the element Bungee acted on, which for a radio is not the one being set back.
      const acted = isOther(s, t) ? await locate(ctx, s, null) : t;
      const actedNow = acted === t ? now : acted ? await d.readState(acted).catch(() => null) : null;
      if (s.after && actedNow && s.after[want.key] !== undefined && !same(actedNow, { key: want.key, value: s.after[want.key] })) {
        return { result: 'conflict', reason: 'You changed this after Bungee did, so it was left as you have it.' };
      }
      // Never confirmed, so nothing was read after it: the step may not have happened at all, and what is
      // there now may be the person's own. Only a control that reads exactly as the step would have left
      // it is Bungee's to take back.
      if (s.status === 'uncertain' && !s.after) {
        const meant = meantToLeave(s.action);
        if (!meant) return { result: 'may-not', reason: `${UNSURE} It is not as it was before, and Bungee cannot tell whose change that is, so it was left as it is.` };
        if (!actedNow || !same(actedNow, meant)) return { result: 'conflict', reason: `${UNSURE} It is not as Bungee would have left it, so it was left as you have it.` };
      }
      const state: ElementState = u.kind === 'set-value' ? { value: u.value, ...(u.selection ? { selection: u.selection } : {}) } : u.kind === 'set-checked' ? { checked: u.checked } : { selectedOption: u.option };
      const rc = await d.setState(t, state);
      if (!rc.ok) return { result: 'failed', reason: `Bungee could not put it back${rc.detail ? `: ${rc.detail}` : rc.reason === 'secure-field' ? ': it is a password field' : ''}.` };
      // An app can take a moment to say what it was just given, so one early answer is not the last word.
      let back = await d.readState(t).catch(() => null);
      for (let i = 0; i < READ_BACK_TRIES && !(back && same(back, want)); i++) {
        await new Promise((r) => setTimeout(r, READ_BACK_MS));
        back = await d.readState(t).catch(() => null);
      }
      return back && same(back, want) ? { result: 'reversed', reason: 'Put back, and it reads as before.' } : { result: 'failed', reason: 'Bungee set it back, but it does not read as before.' };
    }

    case 'restore-clipboard': {
      const now = await d.readClipboard();
      if (s.clipboardStamp === undefined) return { result: 'may-not', reason: 'Bungee could not tell whether something else was copied since, so it left the clipboard as it is.' };
      // Still Bungee's: what this step copied, or what a newer step of the same task copied or put back.
      if (now.stamp !== s.clipboardStamp && now.stamp !== ctx.ourClipboardStamp) {
        return { result: 'conflict', reason: 'Something else was copied after Bungee did, so the clipboard was left as it is.' };
      }
      if (now.text === u.text && now.otherTypes.length === 0) {
        ctx.ourClipboardStamp = now.stamp;
        return { result: 'already', reason: 'The clipboard already held what it had before.' };
      }
      const rc = await d.act({ kind: 'setClipboard', text: u.text }, { mode: 'background', timeoutMs: 2000 });
      const back = rc.ok ? await d.readClipboard() : null;
      if (!back || back.text !== u.text) return { result: 'failed', reason: 'Bungee could not put the clipboard back.' };
      ctx.ourClipboardStamp = back.stamp;
      return { result: 'reversed', reason: 'The clipboard holds what it had before.' };
    }

    case 'activate-app': {
      const apps = await d.apps().catch(() => []);
      const app = apps.find((a) => a.appId === u.appId);
      if (!app || app.frontmost || app.isOwn) return { result: 'already', reason: '' };
      await d.act({ kind: 'activateApp', appId: u.appId }, { mode: 'background', timeoutMs: 2000 }).catch(() => null);
      return { result: 'reversed', reason: '' };
    }

    case 'close-window': {
      const w = (await d.windows()).find((x) => x.id === u.window);
      if (!w) return { result: 'already', reason: 'The window Bungee opened is already closed.' };
      if (w.app.isOwn) return { result: 'nothing', reason: '' };
      if (w.documentEdited === true) return { result: 'left', reason: `"${clip(w.title) || 'The window'}" has unsaved changes, so Bungee left it open. Close it yourself if you don't need it.` };
      const rc = await d.act({ kind: 'closeWindow', window: u.window }, { mode: 'background', timeoutMs: 3000 });
      if (!rc.ok && rc.reason !== 'target-gone') return { result: 'failed', reason: `Bungee could not close the window it opened${rc.detail ? `: ${rc.detail}` : ''}.` };
      const gone = await until(ctx, async () => !(await d.windows()).some((x) => x.id === u.window));
      // Still there: the app asked about saving. That question is the person's to answer.
      return gone ? { result: 'reversed', reason: 'Closed the window Bungee opened.' } : { result: 'left', reason: 'The app asked about unsaved changes, so Bungee left the window open for you.' };
    }

    case 'quit-app': {
      const app = (await d.apps()).find((a) => a.appId === u.appId);
      if (!app) return { result: 'already', reason: 'The app Bungee opened is already closed.' };
      if (app.isOwn) return { result: 'nothing', reason: '' };
      const wins = (await d.windows()).filter((w) => w.app.appId === u.appId);
      if (wins.some((w) => w.documentEdited === true)) return { result: 'left', reason: `${app.name} has unsaved changes, so Bungee left it open. Quit it yourself if you don't need it.` };
      const rc = await d.act({ kind: 'quitApp', appId: u.appId }, { mode: 'background', timeoutMs: 3000 });
      if (!rc.ok && rc.reason !== 'target-gone') return { result: 'failed', reason: `Bungee could not quit ${app.name}${rc.detail ? `: ${rc.detail}` : ''}.` };
      const gone = await until(ctx, async () => !(await d.apps()).some((a) => a.appId === u.appId));
      return gone ? { result: 'reversed', reason: `Quit ${app.name}, which Bungee had opened.` } : { result: 'left', reason: `${app.name} asked about unsaved changes, so Bungee left it open for you.` };
    }

    case 'window-frame': {
      const find = async () => (await d.windows()).find((x) => x.id === u.window) ?? null;
      let w: Awaited<ReturnType<typeof find>>;
      try {
        w = await find();
      } catch {
        // Not knowing is not the same as the window being gone: this one is tried again at the next snap back.
        return { result: 'failed', reason: 'Bungee could not look at the windows just now, so it could not put this one back.' };
      }
      if (!w) return { result: 'nothing', reason: 'The window is closed now, so there was nothing to put back.' };
      if (w.app.isOwn) return { result: 'nothing', reason: '' };
      const now = placeOf(w);
      if (samePlace(now, u.was)) return { result: 'already', reason: 'The window is already where it was.' };
      if (u.after && !samePlace(now, u.after)) return { result: 'conflict', reason: 'The window was moved after Bungee changed it, so Bungee left it where you put it.' };
      const rc = await d.act({ kind: 'restoreWindow', window: u.window, bounds: u.was.bounds, minimized: u.was.minimized, fullScreen: u.was.fullScreen }, { mode: 'background', timeoutMs: 5000 });
      if (!rc.ok) return { result: 'may-not', reason: `The app did not let Bungee put the window back${rc.detail ? `: ${rc.detail}` : ''}.` };
      const back = await until(ctx, async () => {
        const x = await find();
        return x !== null && samePlace(placeOf(x), u.was);
      });
      return back ? { result: 'reversed', reason: 'Put the window back as it was.' } : { result: 'may-not', reason: 'Bungee tried to put the window back, but it is not quite as it was.' };
    }

    case 'app-undo': {
      // The app's own undo can undo the person's later work too, so it is used only when
      // Bungee's change is still exactly what is there.
      const t = await locate(ctx, s, null);
      const now = t ? await d.readState(t).catch(() => null) : null;
      if (!t || !now || s.after?.value === undefined || now.value !== s.after.value) {
        return { result: 'may-not', reason: "Bungee couldn't read this before changing it, and can't be sure the app's own undo would only undo its change, so it left it." };
      }
      const combo = ctx.os === 'mac' ? 'cmd+z' : 'ctrl+z';
      for (let i = 0; i < u.count; i++) {
        const rc = await d.act({ kind: 'key', combo, appId: u.appId }, { mode: 'background', timeoutMs: 2000 });
        if (!rc.ok) return { result: 'may-not', reason: "The app's own undo did not go through." };
      }
      const back = await d.readState(t).catch(() => null);
      return back && back.value !== s.after.value
        ? { result: 'may-not', reason: "Used the app's own undo. It changed back, but Bungee had no copy of the earlier text to check it against." }
        : { result: 'may-not', reason: "The app's own undo did not change it back." };
    }

    case 'file-move':
    case 'file-bin':
    case 'file-unbin':
    case 'file-vault':
      return ctx.files ? ctx.files.reverse(u) : { result: 'failed', reason: "Bungee's file tools are not available, so this could not be put back." };
  }
}

type Wanted = { key: 'value' | 'checked' | 'selectedOption'; value: unknown; near?: number };

function wanted(u: Extract<Undo, { kind: 'set-value' | 'set-checked' | 'select' }>): Wanted {
  if (u.kind === 'set-value') return { key: 'value', value: u.value, ...(u.near !== undefined ? { near: u.near } : {}) };
  return u.kind === 'set-checked' ? { key: 'checked', value: u.checked } : { key: 'selectedOption', value: u.option };
}

const norm = (v: unknown) => (typeof v === 'string' ? v.replace(/\n$/, '') : v);

function same(s: ElementState, w: Wanted): boolean {
  if (w.near !== undefined) {
    const a = Number(s[w.key]);
    const b = Number(w.value);
    if (Number.isFinite(a) && Number.isFinite(b)) return Math.abs(a - b) <= w.near;
  }
  return norm(s[w.key]) === norm(w.value);
}

/**
 * The element a step acted on, now. The original reference first; if its
 * snapshot is gone (a restart, or a long task), a fresh look at the same window
 * or app, matching role and name, then its place among same-named elements, then
 * nearness to where it was.
 */
async function locate(ctx: Ctx, s: StepView, t: Target | null): Promise<Target | null> {
  if (t && (await ctx.driver.readState(t).catch(() => null))) return t;
  // The undo can be for another element than the one acted on (the radio that was on before).
  const want = t && isOther(s, t) ? { ...t.expect!, window: s.target?.window } : s.target;
  if (!want || !s.app) return null;
  const snap = (want.window ? await look(ctx, { window: want.window }, s.app.appId) : null) ?? (await look(ctx, { appId: s.app.appId }, s.app.appId));
  if (!snap) return null;
  // Never a password field, even one that has taken the old field's name.
  const matches = snap.elements.filter((e) => !e.secure && e.role === want.role && e.name === want.name);
  const nth = 'nth' in want ? want.nth : undefined;
  const bounds = 'bounds' in want ? want.bounds : undefined;
  let pick = matches.length === 1 ? matches[0] : nth !== undefined ? matches[nth] : undefined;
  if (!pick && matches.length > 1 && bounds) {
    const b = bounds;
    const dist = (e: (typeof matches)[number]) => (e.bounds ? Math.hypot(e.bounds.x - b.x, e.bounds.y - b.y) : Number.POSITIVE_INFINITY);
    pick = [...matches].sort((x, y) => dist(x) - dist(y))[0];
  }
  return pick ? { snapshotId: snap.id, ref: pick.ref, expect: { role: pick.role, name: pick.name } } : null;
}

/** The undo sets back another element than the one the step acted on. */
function isOther(s: StepView, t: Target): boolean {
  return !!t.expect && !!s.target && (t.expect.role !== s.target.role || t.expect.name !== s.target.name);
}

async function look(ctx: Ctx, where: { window: string } | { appId: string }, appId: string): Promise<Snapshot | null> {
  const key = 'window' in where ? `w:${where.window}` : `a:${where.appId}`;
  if (!ctx.snaps.has(key)) {
    const snap = await ctx.driver.snapshot({ ...where, maxElements: 3000, timeoutMs: 1500, ...(ctx.tryOut ? { tryOut: ctx.tryOut } : {}) }).catch(() => null);
    // A window id can be reused by another app. Only the same app counts.
    ctx.snaps.set(key, snap && snap.app?.appId === appId ? snap : null);
  }
  return ctx.snaps.get(key) ?? null;
}

async function until(ctx: Ctx, test: () => Promise<boolean>): Promise<boolean> {
  const end = Date.now() + ctx.waitMs;
  for (;;) {
    if (await test().catch(() => false)) return true;
    if (Date.now() >= end) return false;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

/** A step in plain words for the person, with the name of what it touched. */
export function say(s: StepView): string {
  return sayAction(s.action, s.target?.name || null) ?? s.described;
}

/**
 * A step as a question to the person: 'Click "Send"'. The name is the one on the screen, never the model's word for it,
 * and never a reference such as e8, which means nothing to a person.
 */
export function sayAsked(a: ModelAction, targetName: string | null, ontoName: string | null = null): string {
  const it = targetName ? `"${clip(targetName)}"` : 'something with no name';
  switch (a.do) {
    case 'click':
      if (!targetName && !('ref' in a)) return `Click the spot Bungee takes for "${clip(a.name)}"`;
      return `${a.right ? 'Right-click' : a.double ? 'Double-click' : 'Click'} ${it}`;
    case 'fill':
      return `Fill in ${it} with ${a.text.length} characters`;
    case 'type':
      return `Type ${a.text.length} characters${targetName ? ` into ${it}` : ''}`;
    case 'check':
      return `Turn ${a.on ? 'on' : 'off'} ${it}`;
    case 'select':
      return `Choose "${clip(a.option)}" in ${it}`;
    case 'set':
      return `Set ${it} to ${a.value}`;
    case 'drag':
      return `Drag ${it} ${a.edge ? `to the ${a.edge} edge of` : 'onto'} ${ontoName ? `"${clip(ontoName)}"` : 'something with no name'}`;
    default:
      return describeAction(a);
  }
}

/** What Bungee is doing now, for the bar: 'Clicking "Search"'. Never an order, which reads as one for the person ("Press enter"). */
export function sayDoing(a: ModelAction, targetName: string | null, ontoName: string | null = null): string {
  const name = targetName ? `"${clip(targetName)}"` : null;
  switch (a.do) {
    case 'fill':
      return name ? `Filling in ${name}` : 'Filling in a field';
    case 'type':
      return name ? `Typing in ${name}` : 'Typing';
    case 'check':
      return `Turning ${a.on ? 'on' : 'off'} ${name ?? 'a setting'}`;
    case 'select':
      return `Choosing "${clip(a.option)}"${name ? ` in ${name}` : ''}`;
    case 'set':
      return `Setting ${name ?? 'a slider'} to ${a.value}`;
    case 'drag':
      return `${name ? `Dragging ${name}` : 'Dragging something'}${ontoName ? ` onto "${clip(ontoName)}"` : ''}`;
    case 'click':
      return name ? `Clicking ${name}` : 'name' in a && a.name ? `Clicking "${clip(a.name)}"` : 'Clicking';
    case 'key':
      return `Pressing ${a.keys}`;
    case 'open':
      return `Opening ${clip(a.app.includes('/') ? leaf(a.app) : a.app)}`;
    case 'go':
      return `Going to ${clip(siteOf(a.url))}`;
    case 'switch':
      return `Switching to ${clip(a.app)}`;
    case 'scroll':
      return `Scrolling ${a.direction}`;
    case 'rename':
      return `Renaming "${clip(leaf(a.path))}"`;
    case 'move':
      return `Moving "${clip(leaf(a.path))}" to ${clip(leaf(a.to))}`;
    case 'copy':
      return `Copying "${clip(leaf(a.path))}" to ${clip(leaf(a.to))}`;
    case 'bin':
      return `Moving "${clip(leaf(a.path))}" to the bin`;
    case 'list':
      return `Looking in ${clip(leaf(a.path))}`;
    case 'wait':
      return 'Waiting for the app';
    case 'look':
      return 'Looking at the window';
    default:
      return 'Working';
  }
}

/** An action in plain words, past tense, for the timeline: 'Filled in "Email"'. */
export function sayAction(a: ModelAction, targetName: string | null, ontoName: string | null = null): string | null {
  const name = targetName ? `"${clip(targetName)}"` : null;
  switch (a.do) {
    case 'fill':
      return name ? `Filled in ${name}` : 'Filled in a field';
    case 'type':
      return name ? `Typed in ${name}` : 'Typed some text';
    case 'check':
      return `Turned ${a.on ? 'on' : 'off'} ${name ?? 'a setting'}`;
    case 'select':
      return `Chose "${clip(a.option)}"${name ? ` in ${name}` : ''}`;
    case 'set':
      return `Set ${name ?? 'a slider'} to ${a.value}`;
    case 'drag':
      return `${name ? `Dragged ${name}` : 'Dragged something'}${ontoName ? ` onto "${clip(ontoName)}"` : ''}`;
    case 'click':
      return name ? `Clicked ${name}` : 'name' in a && a.name ? `Clicked "${clip(a.name)}"` : 'Clicked';
    case 'key':
      return `Pressed ${a.keys}`;
    case 'open':
      return a.app.includes('/') ? `Opened the folder ${plain(a.app, 200)}` : `Opened ${plain(a.app)}`;
    case 'go':
      return `Opened ${clip(siteOf(a.url))}`;
    case 'switch':
      return `Switched to ${plain(a.app)}`;
    case 'scroll':
      return `Scrolled ${a.direction}`;
    case 'rename':
      return `Renamed "${clip(leaf(a.path))}" to "${clip(a.to)}"`;
    case 'move':
      return `Moved "${clip(leaf(a.path))}" to ${clip(leaf(a.to))}${a.replace ? ', replacing the one there' : ''}`;
    case 'copy':
      return `Copied "${clip(leaf(a.path))}" to ${clip(leaf(a.to))}${a.replace ? ', replacing the one there' : ''}`;
    case 'bin':
      return `Moved "${clip(leaf(a.path))}" to the bin`;
    case 'list':
      return `Looked in ${clip(leaf(a.path))}`;
    default:
      return null;
  }
}

/** A name from the screen or from the model, for Bungee's own words: one line, and short. */
const clip = (s: string) => plain(s, 60);
/** The last part of a path, for the timeline. */
const leaf = (p: string) => p.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || p;

function summarize(steps: StepResult[]): string {
  const count = (...r: StepResult['result'][]) => steps.filter((s) => r.includes(s.result));
  const back = count('reversed', 'already');
  const parts: string[] = [];
  // "Nothing needed putting back" is only true when every step turned out to have changed nothing.
  parts.push(back.length ? `Snapped back ${back.length} ${back.length === 1 ? 'step' : 'steps'}.` : steps.every((s) => s.result === 'nothing') ? 'Nothing needed putting back.' : 'Nothing was put back.');
  for (const s of count('cannot')) parts.push(`${s.described}: this can't be undone.`);
  const conflict = count('conflict');
  if (conflict.length) parts.push(`${conflict.length} left as you changed ${conflict.length === 1 ? 'it' : 'them'} afterwards.`);
  for (const s of count('left')) parts.push(s.reason);
  const mayNot = count('may-not');
  if (mayNot.length) parts.push(`${mayNot.length} may not have snapped back: ${mayNot.map((s) => s.described).join('; ')}.`);
  const failed = count('failed')[0];
  if (failed) {
    const rest = count('not-reached').length;
    parts.push(`Could not put back '${failed.described}': ${failed.reason}${rest ? ` ${rest} earlier ${rest === 1 ? 'step was' : 'steps were'} not tried. Snap back again to continue.` : ''}`);
  } else if (count('not-reached').length) {
    const rest = count('not-reached').length;
    // Stopped by the person: what was not tried is still changed.
    if (!back.length) parts[0] = 'Nothing was put back.';
    parts.push(`Stopped before ${rest} ${rest === 1 ? 'step was' : 'steps were'} put back. Snap back again to continue.`);
  }
  return parts.join(' ');
}
