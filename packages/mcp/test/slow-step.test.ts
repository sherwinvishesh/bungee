// Some agents give up on a tool call after a minute (Codex) or three (Antigravity). A step
// that waits for the person's yes can take longer, so the server answers in time and lets the
// agent ask how the step ended. The step itself is only ever sent once.

import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { describe, expect, it } from 'vitest';
import { serveMcp, type Control } from '../src/index';

interface Answer {
  error: boolean;
  text: string;
  status: string | undefined;
}

function session(control: Control, answerWithinMs: number) {
  const input = new PassThrough();
  const output = new PassThrough();
  const waiting = new Map<number, (a: Answer) => void>();
  createInterface({ input: output }).on('line', (l) => {
    const m = JSON.parse(l) as { id: number; result: { isError?: boolean; content: { text: string }[]; structuredContent?: { status?: string } } };
    waiting.get(m.id)?.({ error: m.result.isError === true, text: m.result.content[0]!.text, status: m.result.structuredContent?.status });
  });
  const served = serveMcp({ input, output, os: 'mac', version: 'test', connect: async () => control, answerWithinMs });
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
      if (m !== 'act') return Promise.resolve({ snapshotId: 's1', text: 'a window' } as T);
      return new Promise<T>((r) => {
        finish = r as (v: unknown) => void;
      });
    },
    close: () => undefined,
  };
  return { calls, control, finish: (v: unknown) => finish(v) };
}

describe('a step that takes longer than an agent waits', () => {
  it('answers in time, then says how the step ended, and sends it once', async () => {
    const app = slowApp();
    const s = session(app.control, 30);
    const first = await s.call('press', { keys: 'cmd+s' });
    expect(first).toMatchObject({ error: false, status: 'waiting' });
    expect(first.text).toMatch(/do not send it again/i);
    expect(await s.call('result')).toMatchObject({ error: false, status: 'waiting' });
    app.finish({ status: 'done', summary: 'Pressed ⌘S.' });
    expect(await s.call('result')).toEqual({ error: false, text: 'Pressed ⌘S.', status: 'done' });
    expect(app.calls.filter((c) => c === 'act')).toHaveLength(1);
    await s.end();
  });

  it('reports a no that came late as a refusal', async () => {
    const app = slowApp();
    const s = session(app.control, 30);
    await s.call('press', { keys: 'enter' });
    app.finish({ status: 'declined', summary: 'You said no.' });
    expect(await s.call('result')).toMatchObject({ error: true, status: 'declined' });
    await s.end();
  });

  it('takes no new step while one is unfinished, but can still look and stop', async () => {
    const app = slowApp();
    const s = session(app.control, 30);
    await s.call('press', { keys: 'enter' });
    const second = await s.call('press', { keys: 'enter' });
    expect(second).toMatchObject({ error: true, status: 'waiting' });
    expect(app.calls.filter((c) => c === 'act')).toHaveLength(1);
    expect((await s.call('look')).text).toMatch(/a window/);
    expect((await s.call('stop')).text).toBe('Stopped.');
    app.finish({ status: 'stopped', summary: 'Stopped.' });
    await s.call('result');
    const third = s.call('press', { keys: 'tab' });
    await new Promise((r) => setTimeout(r, 5));
    app.finish({ status: 'done', summary: 'Pressed Tab.' });
    expect(await third).toMatchObject({ error: false, status: 'done' });
    await s.end();
  });

  it('answers a quick step at once, and has nothing to report when nothing is waiting', async () => {
    const quick: Control = { call: async <T,>() => ({ status: 'done', summary: 'Pressed.' }) as T, close: () => undefined };
    const s = session(quick, 10_000);
    expect(await s.call('press', { keys: 'tab' })).toMatchObject({ error: false, status: 'done' });
    expect((await s.call('result')).text).toMatch(/no step is waiting/i);
    await s.end();
  });

  it('ends cleanly when the agent leaves in the middle of a step', async () => {
    const app = slowApp();
    const s = session(app.control, 20);
    await s.call('press', { keys: 'enter' });
    await s.end();
    app.finish({ status: 'done', summary: 'Pressed.' });
  });
});
