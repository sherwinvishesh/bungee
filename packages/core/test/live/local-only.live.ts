// Acceptance 20: with a local provider, nothing leaves this computer during a task.
// The network guard is installed before the provider exists, a real task runs on the
// local model, and the guard must have refused nothing while letting the model's
// traffic through. The guard is then shown to work by refusing an outside address,
// which it does before any connection is made.

import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeDesktop, scenes } from '@bungee/driver';
import { OllamaProvider } from '../../../providers/src/ollama';
import { Engine } from '../../src/engine/engine';
import { Journal, MemoryJournalStore } from '../../src/engine/journal';
import { installNetworkGuard, NetworkRefused, type NetworkGuard } from '../../src/privacy/network-guard';

const model = process.env.BUNGEE_OLLAMA_MODEL ?? 'qwen3-vl:2b-instruct';
const up = await fetch('http://127.0.0.1:11434/api/version', { signal: AbortSignal.timeout(1000) }).then(
  (r) => r.ok,
  () => false,
);

describe.skipIf(!up)(`local only, with Ollama ${model}`, () => {
  let guard: NetworkGuard | null = null;
  afterEach(() => {
    guard?.restore();
    guard = null;
  });

  it('runs a whole task with zero connections beyond this computer', async () => {
    guard = installNetworkGuard();
    const desk = new FakeDesktop({ apps: [scenes.signUpApp()] });
    const engine = new Engine({
      driver: desk,
      model: new OllamaProvider({ model, contextTokens: 8192 }),
      journal: new Journal(new MemoryJournalStore()),
      approver: { request: async () => 'no' },
      os: 'mac',
    });
    const res = await engine.run('Fill in the sign-up form with the name Ada Lovelace and the email ada@example.com.', { quiet: { minMs: 0, maxMs: 10 }, maxSteps: 6 });
    console.log(`${model}: ${res.status}, ${res.usage.inputTokens} input tokens, allowed ${guard.allowed.length} (${[...new Set(guard.allowed)].join(', ')}), refused ${guard.refused.length}`);

    expect(res.usage.inputTokens).toBeGreaterThan(0);
    expect(guard.allowed.length).toBeGreaterThan(0);
    expect(guard.refused).toEqual([]);

    // The guard is live: an outside address is refused before anything is sent.
    await expect(fetch('https://api.openai.com/v1/models')).rejects.toBeInstanceOf(NetworkRefused);
    expect(() => net.connect(443, '93.184.215.14')).toThrow(NetworkRefused);
    expect(guard.refused).toEqual(['https://api.openai.com', '93.184.215.14:443']);
  }, 300_000);
});
