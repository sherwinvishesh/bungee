// Some agents give up on a tool call after a minute or a few. A job, or a step that waits for the
// person's yes, can take longer, so the server answers in time and lets the agent ask how it ended.
// The job itself is only ever sent once.

import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { describe, expect, it } from 'vitest';
import { serveMcp, type Control } from '../src/index';

interface Answer {
  error: boolean;
  text: string;
}

function session(control: Control, answerWithinMs: number) {
  const input = new PassThrough();
  const output = new PassThrough();
  const waiting = new Map<number, (a: Answer) => void>();
  createInterface({ input: output }).on('line', (l) => {
    const m = JSON.parse(l) as { id: number; result: { isError?: boolean; content: { text: string }[] } };
    waiting.get(m.id)?.({ error: m.result.isError === true, text: m.result.content[0]!.text });
  });
  const served = serveMcp({ input, output, version: 'test', connect: async () => control, answerWithinMs });
  let id = 0;
  return {
    call: (name: string, args: object = {}) =>
      new Promise<Answer>((r) => {
        waiting.set(++id, r);
        input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })}\n`);
      }),
    end: async () => {
      input.end();
      await served;
    },
  };
}

/** An app whose step ends only when the test says so, as when an approval is on screen. */
function slowApp() {
  const calls: string[] = [];
  let finish: (v: unknown) => void = () => undefined;
  const control: Control = {
    call: <T,>(m: string) => {
      calls.push(m);
      if (m !== 'run') return Promise.resolve({ text: 'a window' } as T);
      return new Promise<T>((r) => {
        finish = r as (v: unknown) => void;
      });
    },
    close: () => undefined,
  };
  return { calls, control, finish: (v: unknown) => finish(v) };
}

const DONE = { kind: 'model', result: { status: 'done', summary: 'Saved.' } };
const runs = (calls: string[]) => calls.filter((c) => c === 'run').length;

describe('a job that takes longer than an agent waits', () => {
  it('answers in time, then says how it ended, and sends it once', async () => {
    const app = slowApp();
    const s = session(app.control, 30);
    const first = await s.call('do_task', { task: 'Save it' });
    expect(first.error).toBe(false);
    expect(first.text).toMatch(/not finished yet.*Do not send it again/s);
    expect((await s.call('result')).text).toMatch(/not finished yet/);
    app.finish(DONE);
    expect(await s.call('result')).toEqual({ error: false, text: 'Saved. (done)' });
    expect(runs(app.calls)).toBe(1);
    await s.end();
  });

  it('reports a no that came late as a refusal', async () => {
    const app = slowApp();
    const s = session(app.control, 30);
    await s.call('do_task', { task: 'Send it' });
    app.finish({ kind: 'model', result: { status: 'failed', summary: 'You said no.' } });
    expect(await s.call('result')).toMatchObject({ error: true, text: 'You said no. (failed)' });
    await s.end();
  });

  it('begins nothing new while one is unfinished, but can still look, stop, and change its course', async () => {
    const app = slowApp();
    const s = session(app.control, 30);
    await s.call('do_task', { task: 'Save it' });
    const other = await s.call('begin', { job: 'Another' });
    expect(other).toMatchObject({ error: true });
    expect(other.text).toMatch(/was not sent/);
    expect((await s.call('look')).text).toMatch(/a window/);
    const steer = s.call('do_task', { task: 'As a PDF' });
    await new Promise((r) => setTimeout(r, 5));
    expect(runs(app.calls)).toBe(2);
    app.finish({ kind: 'steered' });
    expect((await steer).text).toMatch(/change of course/);
    expect((await s.call('stop')).text).toBe('Stopped.');
    await s.end();
  });

  it('answers a quick one at once, and has nothing to report when nothing is going', async () => {
    const quick: Control = { call: async <T,>() => DONE as T, close: () => undefined };
    const s = session(quick, 10_000);
    expect(await s.call('do_task', { task: 'Save it' })).toMatchObject({ error: false, text: 'Saved. (done)' });
    expect((await s.call('result')).text).toMatch(/nothing is still going/i);
    await s.end();
  });

  it('ends cleanly when the agent leaves in the middle', async () => {
    const app = slowApp();
    const s = session(app.control, 20);
    await s.call('do_task', { task: 'Save it' });
    await s.end();
    app.finish(DONE);
  });
});
