// What the engine does with a request from the bar, the CLI or a connected agent: a short
// command, a model task, a change of course for the task already running, a snap back,
// or a refusal that says why.

import { matchInstant, type Engine, type InstantStep, type TaskMind, type TaskOptions } from '@bungee/core';
import type { Snapshot } from '@bungee/driver';
import type { SnapBackHow, SubmitOptions, SubmitOutcome } from '../shared/engine-protocol';
import { Turnstile } from './turnstile';

export interface RequestDeps {
  engine: Pick<Engine, 'busy' | 'stop' | 'steer' | 'resume' | 'whenIdle' | 'instantFits' | 'runInstant' | 'run' | 'snapBack'>;
  model: { readonly usable: boolean; status(): { problem: string | null } };
  /** A quick look at the front window, only to learn whether the screen is locked. */
  front(): Promise<Pick<Snapshot, 'screenLocked'> | null>;
  os: Parameters<typeof matchInstant>[1]['os'];
  taskOptions(o: SubmitOptions): Partial<TaskOptions> & { homeDir: string };
  /** Ends a task whose agent seems to have gone home, so that the person never waits for it. Whether it did. */
  letGo?(): boolean;
}

/** What to do with a request: an answer now, or work that has started and answers when it ends. */
type Decision = { now: SubmitOutcome } | { started: Promise<SubmitOutcome> };

type Control = Extract<InstantStep, { kind: 'control' }>;

function outcome(d: Decision): Promise<SubmitOutcome> {
  return 'now' in d ? Promise.resolve(d.now) : d.started;
}

/**
 * Requests are decided one at a time: until the first has started its task (and so made
 * the engine busy), a second one waits, then steers that task instead of failing with
 * "a task is already running". A double Enter, or speaking and typing at once, used to.
 * "stop" never waits its turn.
 */
export class Requests {
  private readonly deciding = new Turnstile();

  constructor(private readonly d: RequestDeps) {}

  /** A whole job that a coding agent leads. Never a short command: the agent is the one who decides. */
  lead(text: string, o: SubmitOptions, mind: TaskMind): Promise<SubmitOutcome> {
    return this.deciding
      .pass(async (): Promise<Decision> => {
        const e = this.d.engine;
        if (e.busy) return { now: { kind: 'refused', message: 'Bungee is working on a task. Wait for it to finish, or stop it.' } };
        return { started: e.run(text, this.d.taskOptions(o), mind).then((result): SubmitOutcome => ({ kind: 'model', result })) };
      })
      .then(outcome);
  }

  async submit(text: string, o: SubmitOptions): Promise<SubmitOutcome> {
    const m = matchInstant(text, { os: this.d.os });
    const c = m?.steps.length === 1 && m.steps[0]!.kind === 'control' ? m.steps[0]! : null;
    if (c?.what === 'stop' && !o.instantOnly) {
      await this.d.engine.stop('person');
      return { kind: 'stopped' };
    }
    return outcome(await this.deciding.pass(() => this.decide(text, o, m, c)));
  }

  /** Snap back: refused while a task runs, and never while the screen is locked. */
  snapBack(h: SnapBackHow): Promise<SubmitOutcome> {
    return this.deciding.pass(() => this.startSnapBack(h)).then(outcome);
  }

  private async decide(text: string, o: SubmitOptions, m: ReturnType<typeof matchInstant>, c: Control | null): Promise<Decision> {
    const e = this.d.engine;
    if (o.instantOnly) {
      if (!m || c || m.steps.some((s) => s.kind === 'control')) return { now: { kind: 'refused', message: 'That is not one of Bungee’s short commands.' } };
      if (e.busy) return { now: { kind: 'refused', message: 'Bungee is working on a task. Wait for it to finish, or stop it.' } };
    }
    if (o.alone && e.busy) return { now: { kind: 'refused', message: 'Bungee is working on a task. Wait for it to finish, or stop it.' } };
    if (c?.what === 'continue') {
      if (e.busy) {
        e.resume();
        return { now: { kind: 'carried-on' } };
      }
      m = null; // nothing to carry on with here: the model knows what the last request was
      c = null;
    }
    if (c?.what === 'help') return { now: { kind: 'refused', message: 'Type what you want done, or a short command like "scroll down" or "open TextEdit".' } };
    if (c) return this.startSnapBack(c.what === 'undo-step' ? { how: 'step' } : c.what === 'snap-back-to' ? { how: 'to', step: c.step } : { how: 'task' });
    if (m?.command.id === 'snap-back-to') return { now: { kind: 'refused', message: 'Say which step, for example "snap back to step 3".' } };
    // Words for a task in progress go to that task. A short command, a snap back or a task on
    // its last breath can't take them, so they wait the moment it needs and then start afresh.
    if (o.source === 'person' && e.busy && this.d.letGo?.()) await e.whenIdle();
    while (e.busy) {
      if (e.steer(text, o.source)) return { now: { kind: 'steered' } };
      await e.whenIdle();
    }
    const opts = this.d.taskOptions(o);
    // A short command whose app or control is not there ("open new chrome tab", "go to youtube")
    // is a request for the model, when there is one, rather than a failure.
    // run() and runInstant() mark the engine busy before they return their promise.
    // A site's name is what speech gets wrong most ("fandingo dot com"), so the model reads it first.
    if (m && !o.instantOnly && o.spoken && this.d.model.usable && m.steps.some((s) => s.kind === 'openUrl')) m = null;
    // Another way than the last one: a short command has only the one, so the model takes it.
    if (o.retry === 'another' && this.d.model.usable) m = null;
    if (m && (o.instantOnly || !this.d.model.usable || (await e.instantFits(m.steps, opts)))) {
      return { started: e.runInstant(text, m.steps, { ...opts, orModel: !o.instantOnly && this.d.model.usable }).then((result): SubmitOutcome => ({ kind: 'instant', result })) };
    }
    if (!this.d.model.usable) {
      return { now: { kind: 'refused', message: `${this.d.model.status().problem ?? 'No model is set up.'} Until then Bungee can run short commands such as "scroll down" or "open TextEdit".` } };
    }
    return { started: e.run(text, opts).then((result): SubmitOutcome => ({ kind: 'model', result })) };
  }

  /** Only from inside the turnstile. snapBack() marks the engine busy before it returns its promise. */
  private async startSnapBack(h: SnapBackHow): Promise<Decision> {
    const e = this.d.engine;
    if (e.busy) return { now: { kind: 'refused', message: 'Bungee is working. Stop it first, then snap back.' } };
    const front = await this.d.front().catch(() => null);
    if (front?.screenLocked) return { now: { kind: 'refused', message: 'The screen is locked. Unlock it, then snap back.' } };
    const run = e.snapBack(h.how === 'step' ? { lastStepOnly: true } : h.how === 'to' ? { toStep: h.step } : {});
    return {
      started: run.then(
        (result): SubmitOutcome => ({ kind: 'snap-back', result }),
        (err: unknown): SubmitOutcome => ({ kind: 'refused', message: err instanceof Error ? err.message : String(err) }),
      ),
    };
  }
}
