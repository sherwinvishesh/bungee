// One model turn, the same way for every adapter: open the stream (retrying
// only before anything has been handed on), turn text into actions as it
// arrives, report usage, and stop at once when asked.

import type { Agent } from 'undici';
import type { ProviderError, TurnEvent, Usage } from '@bungee/core';
import { DEFAULT_RETRY, classify, openWire, withRetries, type ErrorContext, type RetryPolicy, type Timeouts, type Wire } from './http';
import { TextToEvents } from './text-events';

/** What an adapter reads out of one streamed chunk. */
export interface Piece {
  text?: string;
  /** Replaces the fields it names; adapters report usage at different points. */
  usage?: Partial<Usage>;
  stop?: 'end' | 'length';
  warning?: string;
}

export interface TurnPlan<C> {
  agent: Agent;
  timeouts: Timeouts;
  context: ErrorContext;
  retry?: RetryPolicy;
  /** Sends the request through `wire.fetch` and resolves once the server has accepted it. */
  open(wire: Wire, signal: AbortSignal): Promise<AsyncIterable<C>>;
  read(chunk: C): Piece | null;
  /** Estimated cost in US dollars, when the price is known. */
  price?(u: Usage): number | undefined;
  /** Runs after the stream ends, e.g. to warn that the server cut the request short. */
  after?(u: Usage | null): string | undefined;
}

export async function* runTurn<C>(plan: TurnPlan<C>, signal: AbortSignal): AsyncGenerator<TurnEvent> {
  const conv = new TextToEvents();
  let wire: Wire | null = null;
  let usage: Usage | null = null;
  let stop: 'end' | 'length' = 'end';
  let warning: string | undefined;
  const toError = (e: unknown): ProviderError => classify(e, wire, plan.context, signal);
  const usageEvent = (): TurnEvent[] => {
    if (!usage) return [];
    const cost = plan.price?.(usage);
    return [{ type: 'usage', usage: cost === undefined ? usage : { ...usage, costUsd: cost } }];
  };

  try {
    const stream = await withRetries(
      async () => {
        wire?.close();
        wire = openWire(plan.agent, plan.timeouts, signal);
        return plan.open(wire, signal);
      },
      toError,
      signal,
      plan.retry ?? DEFAULT_RETRY,
    );
    for await (const chunk of stream) {
      const p = plan.read(chunk);
      if (!p) continue;
      if (p.usage) usage = { inputTokens: 0, outputTokens: 0, ...(usage ?? {}), ...p.usage };
      if (p.stop) stop = p.stop;
      if (p.warning) warning = p.warning;
      if (p.text) {
        for (const e of conv.push(p.text)) {
          yield e;
          if (signal.aborted) break;
        }
      }
      if (signal.aborted) break;
    }
  } catch (e) {
    if (!signal.aborted) throw toError(e);
  } finally {
    // Closes the connection whether the turn ended, failed, or the engine stopped reading.
    (wire as Wire | null)?.close();
  }

  // Tokens already used still count toward the task's cost, even when stopped.
  yield* usageEvent();
  if (signal.aborted) {
    yield { type: 'done', stop: 'aborted', problem: null };
    return;
  }
  warning = plan.after?.(usage) ?? warning;
  const end = conv.end(stop);
  const last = end.pop();
  yield* end;
  if (last?.type === 'done') yield warning ? { ...last, warning } : last;
}
