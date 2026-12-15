// ScriptedModel: a ModelProvider that replays canned turns, so the whole engine
// can run deterministically in tests on every OS.

import { ProviderError, type ModelAction, type ModelCapabilities, type ModelProvider, type ProviderInfo, type TurnEvent, type TurnRequest, type Usage } from '@bungee/core';
import { TextToEvents, sleep } from './shared/text-events';

export type ScriptedTurn =
  /** Replies with these actions, as the JSON the real adapters would receive. */
  | { actions: ModelAction[]; usage?: Usage; delayMs?: number; chunkSize?: number; chunkDelayMs?: number }
  /** Replies with this exact text, to exercise the parser with messy output. */
  | { text: string; usage?: Usage; delayMs?: number; chunkSize?: number; chunkDelayMs?: number; stop?: 'end' | 'length' }
  /** Fails the turn. */
  | { error: ProviderError; delayMs?: number }
  /** Never answers until aborted. */
  | { hang: true };

export type ScriptStep = ScriptedTurn | ((req: TurnRequest, turn: number) => ScriptedTurn);

export interface ScriptedModelOptions {
  turns: ScriptStep[];
  /** What to do once the script runs out. Defaults to failing loudly. */
  after?: 'error' | 'repeat-last';
  capabilities?: Partial<ModelCapabilities>;
  info?: Partial<ProviderInfo>;
}

export class ScriptedModel implements ModelProvider {
  readonly id = 'scripted';
  readonly requests: TurnRequest[] = [];
  /** Turns that were aborted part-way. */
  aborted = 0;
  private next = 0;

  constructor(private readonly o: ScriptedModelOptions) {}

  describe(): ProviderInfo {
    return {
      id: this.id,
      label: 'Scripted test model',
      model: 'scripted',
      where: 'this-computer',
      endpoint: 'in-memory',
      receives: { text: true, screenshots: this.o.capabilities?.vision === true, audio: false },
      ...this.o.info,
    };
  }

  async probe(_signal: AbortSignal): Promise<ModelCapabilities> {
    return {
      vision: false,
      tools: false,
      structuredOutput: 'json-schema',
      firstTokenMs: 1,
      tokensPerSecond: null,
      contextWindow: 32_000,
      probedAt: new Date(0).toISOString(),
      notes: [],
      ...this.o.capabilities,
    };
  }

  /** Turns used so far. */
  get turnsUsed(): number {
    return this.next;
  }

  async *stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent> {
    this.requests.push(req);
    const n = this.next++;
    let step = this.o.turns[n];
    if (step === undefined) {
      if (this.o.after === 'repeat-last' && this.o.turns.length) step = this.o.turns[this.o.turns.length - 1];
      else throw new ProviderError('server', `The scripted model has no turn ${n + 1}.`);
    }
    const turn = typeof step === 'function' ? step(req, n) : (step as ScriptedTurn);
    try {
      if ('hang' in turn) {
        await new Promise<never>((_r, reject) => {
          if (signal.aborted) reject(new ProviderError('aborted', 'Stopped.'));
          signal.addEventListener('abort', () => reject(new ProviderError('aborted', 'Stopped.')), { once: true });
        });
        return;
      }
      if (turn.delayMs) await sleep(turn.delayMs, signal);
      if ('error' in turn) throw turn.error;
      const text = 'actions' in turn ? JSON.stringify({ actions: turn.actions }) : turn.text;
      const size = turn.chunkSize ?? 24;
      const conv = new TextToEvents();
      for (let i = 0; i < text.length; i += size) {
        if (signal.aborted) throw new ProviderError('aborted', 'Stopped.');
        for (const e of conv.push(text.slice(i, i + size))) yield e;
        if (turn.chunkDelayMs) await sleep(turn.chunkDelayMs, signal);
      }
      if (turn.usage) yield { type: 'usage', usage: turn.usage };
      for (const e of conv.end('stop' in turn && turn.stop ? turn.stop : 'end')) yield e;
    } catch (e) {
      if (signal.aborted || (e as Error).name === 'AbortError') {
        this.aborted++;
        yield { type: 'done', stop: 'aborted', problem: null };
        return;
      }
      throw e;
    }
  }
}
