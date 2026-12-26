// An agent in the model's place.
//
// The engine asks its model for the next actions, turn after turn. When a coding agent leads a
// task, each of those turns goes to the agent instead: it is shown what the model would have been
// shown, and what it answers is read as the model's reply. The gate, the approvals, the journal and
// every check on a reply stay as they are, and the whole job is one task: one stop, one snap back.
//
// The engine pulls, the agent pushes, and either may be the slower one. So a turn waits here until
// the agent answers it, and an answer to a turn that has been overtaken (the person said something,
// or touched the mouse) is not carried out: the agent is shown the newest turn instead.

import { ActionStreamParser, type ParsedItem } from '../actions/stream-parser';
import { ProviderError, type ProviderInfo, type TaskMind, type TurnEvent, type TurnRequest } from '../model/types';
import type { TaskResult } from './engine';

/** What an agent is shown: the screen to decide on, or how the task ended. */
export type Shown = { say: string; image: { png: Uint8Array; width: number; height: number } | null; over: null } | { say: string; image: null; over: Pick<TaskResult, 'status' | 'summary' | 'question'> };

export const OVERTAKEN = 'Your last actions were not done: the screen or the request changed while you were deciding. Go by what follows.';

interface Turn {
  n: number;
  say: string;
  image: Extract<Shown, { over: null }>['image'];
  answer(reply: string): void;
}

const event = (i: ParsedItem): TurnEvent => (i.ok ? { type: 'action', action: i.action, index: i.index, repaired: i.repaired } : { type: 'bad-action', error: i.error, raw: i.raw, index: i.index });

export class LedMind implements TaskMind {
  readonly id = 'agent';
  /** The turn the engine is waiting on, until it is answered or overtaken. */
  private turn: Turn | null = null;
  private turns = 0;
  /** The newest turn the agent has been shown, and since when it has been thinking about it. */
  private shown = 0;
  private shownAt = 0;
  private ended: Extract<Shown, { image: null }> | null = null;
  private gone: ProviderError | null = null;
  private goneNow: (() => void) | null = null;
  private readonly watchers = new Set<() => void>();
  private finish!: () => void;
  /** Settles when the task has ended. */
  readonly finished = new Promise<void>((r) => (this.finish = r));

  constructor(
    /** The agent's name, for the journal and the person. */
    readonly who: string,
    private readonly now: () => number = Date.now,
  ) {}

  describe(): ProviderInfo {
    return { id: this.id, label: this.who, model: '', where: 'cloud', endpoint: this.who, receives: { text: true, screenshots: true, audio: false }, points: 'frame-pixels' };
  }

  probe(): Promise<never> {
    return Promise.reject(new ProviderError('bad-request', 'An agent that leads one task has nothing to test.'));
  }

  // ---- The engine's side ----

  stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent> {
    return this.ask(req, signal);
  }

  private async *ask(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent> {
    const n = ++this.turns;
    // The agent remembers what it was shown before, so from the second turn on only the newest message is new.
    const parts = n === 1 ? [{ type: 'text' as const, text: req.system }, ...req.messages.flatMap((m) => m.content)] : (req.messages.at(-1)?.content ?? []);
    const image = parts.findLast((p) => p.type === 'image');
    const reply = await new Promise<string | null>((done) => {
      const end = (r: string | null) => {
        signal.removeEventListener('abort', aborted);
        this.goneNow = null;
        this.turn = null;
        done(r);
      };
      const aborted = () => end(null);
      if (signal.aborted || this.gone) return done(null);
      signal.addEventListener('abort', aborted, { once: true });
      this.goneNow = () => end(null);
      this.turn = { n, say: parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n\n'), image: image ? { png: image.png, width: image.width, height: image.height } : null, answer: end };
      this.tell();
    });
    if (reply === null) {
      if (this.gone && !signal.aborted) throw this.gone;
      yield { type: 'done', stop: 'aborted', problem: null };
      return;
    }
    const parser = new ActionStreamParser();
    yield { type: 'text', delta: reply };
    yield* parser.push(reply).map(event);
    const last = parser.end();
    yield* last.items.map(event);
    yield { type: 'done', stop: 'end', problem: last.problem };
  }

  over(r: TaskResult): void {
    this.end(r);
  }

  /** The task ended, or never started, and why. */
  end(r: Pick<TaskResult, 'status' | 'summary' | 'question'>): void {
    this.finish();
    this.ended ??= { say: r.question ?? r.summary, image: null, over: { status: r.status, summary: r.summary, ...(r.question ? { question: r.question } : {}) } };
    this.tell();
  }

  // ---- The agent's side ----

  /** The screen to decide on, once the engine has one. The same one again when it has not been answered. */
  async look(): Promise<Shown> {
    for (;;) {
      if (this.ended) return this.ended;
      if (this.turn) {
        this.shown = this.turn.n;
        this.shownAt = this.now();
        return { say: this.turn.say, image: this.turn.image, over: null };
      }
      await new Promise<void>((r) => this.watchers.add(r));
    }
  }

  /** Hands in the agent's reply, and gives what came of it: the next screen, or the end of the task. */
  async reply(json: string): Promise<Shown> {
    const turn = this.turn;
    if (turn && turn.n === this.shown) {
      this.shownAt = 0;
      turn.answer(json);
      return this.look();
    }
    const next = await this.look();
    return next.over ? next : { ...next, say: `${OVERTAKEN}\n\n${next.say}` };
  }

  get isOver(): boolean {
    return this.ended !== null;
  }

  /** How long the agent has been silent about the screen it was shown. Zero while Bungee is the one working. */
  silentMs(): number {
    return this.shownAt && this.turn ? this.now() - this.shownAt : 0;
  }

  /** The agent will not answer any more. A task that is still going ends with `why`. */
  leave(why: ProviderError): void {
    this.gone ??= why;
    this.goneNow?.();
  }

  private tell(): void {
    const all = [...this.watchers];
    this.watchers.clear();
    for (const w of all) w();
  }
}
