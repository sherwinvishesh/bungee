// What a connected agent is told when Bungee goes away in the middle of a step.

import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { ControlError } from '@bungee/core';
import { serveMcp, type Control } from '../src/index';

async function ask(name: string, args: object, controls: (Control | null)[]) {
  const input = new PassThrough();
  const output = new PassThrough();
  const line = new Promise<string>((r) => output.once('data', (d: Buffer) => r(d.toString())));
  const served = serveMcp({ input, output, version: 'test', connect: async () => controls.shift() ?? null });
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })}\n`);
  const answer = JSON.parse(await line) as { result: { isError?: boolean; content: { text: string }[] } };
  input.end();
  await served;
  return { error: answer.result.isError === true, text: answer.result.content[0]!.text };
}

const control = (calls: string[], answer: () => unknown): Control => ({
  call: async <T,>(m: string) => {
    calls.push(m);
    return answer() as T;
  },
  close: () => undefined,
});
const lost = (unsent = false) => () => {
  throw new ControlError('closed', 'Bungee closed the connection.', unsent);
};

describe('Bungee closing during a step', () => {
  it('never sends the step twice, and never says that nothing was done', async () => {
    const first: string[] = [];
    const second: string[] = [];
    const r = await ask('do_task', { task: 'Save it' }, [control(first, lost()), control(second, () => ({ kind: 'model', result: { status: 'done', summary: 'Saved.' } }))]);
    expect(first.filter((c) => c === 'run')).toHaveLength(1);
    expect(second.filter((c) => c === 'run')).toHaveLength(0);
    expect(r).toMatchObject({ error: true });
    expect(r.text).toMatch(/may or may not have happened/);
    expect((await ask('do_task', { task: 'Save it' }, [control([], lost()), null])).text).not.toMatch(/Nothing was done/);
  });

  it('sends a step again when the first one never left, because Bungee was restarted in between', async () => {
    const second: string[] = [];
    const r = await ask('do_task', { task: 'Save it' }, [control([], lost(true)), control(second, () => ({ kind: 'model', result: { status: 'done', summary: 'Saved.' } }))]);
    expect(second.filter((c) => c === 'run')).toHaveLength(1);
    expect(r.error).toBe(false);
  });
});
