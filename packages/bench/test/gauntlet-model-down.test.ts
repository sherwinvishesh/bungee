// A run whose model could not be asked is not a result.

import { describe, expect, it } from 'vitest';
import { ProviderError, resolveFlags, type ModelProvider } from '@bungee/core';
import { FakeDesktop, scenes } from '@bungee/driver';
import { bungee, ModelDown } from '../gauntlet/agent';

function refusing(code: 'quota' | 'rate-limit', message: string): ModelProvider {
  return {
    describe: () => ({ label: 'Test', model: 'm', local: false, receives: { screenshots: false, text: true } }),
    // eslint-disable-next-line require-yield
    async *stream() {
      throw new ProviderError(code, message);
    },
  } as unknown as ModelProvider;
}

describe('the Gauntlet: a model that can not be asked', () => {
  const task = (desk: FakeDesktop) => ({ words: 'Fill in the name', first: null, driver: desk, maxSteps: 5, maxMs: 5000, onStep: () => undefined, onAsk: () => false });

  it('ends the run with ModelDown when the account has no credit, and records no answer', async () => {
    const desk = new FakeDesktop({ apps: [scenes.signUpApp()] });
    const agent = bungee(refusing('quota', 'Your OpenAI account is out of credit or has reached its limit.'), resolveFlags([]), null);
    const err = await agent.start(task(desk)).answer.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelDown);
    expect((err as Error).message).toContain('out of credit');
  });

  it('leaves passing trouble, such as a rate limit, to be an ordinary failed run', async () => {
    const desk = new FakeDesktop({ apps: [scenes.signUpApp()] });
    const agent = bungee(refusing('rate-limit', 'OpenAI is limiting requests right now.'), resolveFlags([]), null, { quiet: { minMs: 0, maxMs: 10 } });
    const answer = await agent.start(task(desk)).answer;
    expect(answer).toMatchObject({ status: 'failed' });
  }, 20_000);
});
