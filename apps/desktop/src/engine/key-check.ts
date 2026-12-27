// One tiny request with the model in use, right after a key is saved, so a wrong key,
// an account with no credit or a model the key can't use shows at once, not on the
// first task.

import { ProviderError, type ModelProvider } from '@bungee/core';
import type { KeyCheck } from '../shared/models';

/** Codes that are the key's (or the account's) fault: pasting it again or topping up is the fix. */
const KEY_PROBLEMS = new Set(['auth', 'quota', 'model-missing']);

export async function checkKey(model: Pick<ModelProvider, 'stream'>, signal: AbortSignal): Promise<KeyCheck> {
  const req = {
    system: 'Answer with one word.',
    messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Say ok.' }] }],
    maxOutputTokens: 16,
    temperature: 0,
    thinking: 'off' as const,
  };
  try {
    let stop: string | undefined;
    for await (const ev of model.stream(req, signal)) {
      if (ev.type !== 'done') continue;
      stop = ev.stop;
      break;
    }
    // Running out of time ends the turn too, and proves nothing about the key.
    if (signal.aborted || stop === 'aborted') return { ok: true, checked: false, message: 'The check did not finish in time.' };
    return { ok: true, checked: true, message: '' };
  } catch (e) {
    if (e instanceof ProviderError && KEY_PROBLEMS.has(e.code)) return { ok: false, checked: true, message: e.message, ...(e.code === 'auth' ? { paste: true } : {}) };
    // Offline, a firewall, the provider's servers down, or a timeout: not the key's fault,
    // and not proof that it works either.
    return { ok: true, checked: false, message: e instanceof ProviderError ? e.message : 'The check did not finish.' };
  }
}
