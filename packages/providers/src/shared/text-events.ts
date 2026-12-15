// Shared by every adapter: turns streamed text into TurnEvents, handing over
// each action as soon as it is complete.

import { ActionStreamParser, type ParsedItem, type TurnEvent } from '@bungee/core';

export class TextToEvents {
  private parser = new ActionStreamParser();

  push(delta: string): TurnEvent[] {
    if (!delta) return [];
    return [{ type: 'text', delta }, ...this.parser.push(delta).map(toEvent)];
  }

  end(stop: 'end' | 'length' | 'aborted'): TurnEvent[] {
    if (stop === 'aborted') return [{ type: 'done', stop, problem: null }];
    const r = this.parser.end(stop === 'length');
    return [...r.items.map(toEvent), { type: 'done', stop, problem: r.problem }];
  }
}

function toEvent(i: ParsedItem): TurnEvent {
  return i.ok ? { type: 'action', action: i.action, index: i.index, repaired: i.repaired } : { type: 'bad-action', error: i.error, raw: i.raw, index: i.index };
}

/** Resolves after `ms`, or rejects at once when the signal aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function abortError(): Error {
  const e = new Error('aborted');
  e.name = 'AbortError';
  return e;
}
