import type { SnapBackResult, TaskResult } from '@bungee/core';
import { describe, expect, it } from 'vitest';
import { Requests, type RequestDeps } from '../src/engine/requests';
import type { SubmitOptions } from '../src/shared/engine-protocol';

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const result = (request: string) => ({ request }) as unknown as TaskResult;

/** An engine that, like the real one, is busy from the moment a task starts and refuses a second. */
class FakeEngine {
  running: string | null = null;
  snapping = false;
  calls: string[] = [];
  private finish: (() => void) | null = null;
  get busy(): boolean {
    return this.running !== null || this.snapping;
  }
  async stop(): Promise<void> {
    this.calls.push('stop');
    this.end();
  }
  steer(text: string): boolean {
    this.calls.push(`steer ${text}`);
    return true;
  }
  async instantFits(): Promise<boolean> {
    await tick(); // the real one looks at the screen first
    return true;
  }
  private start(kind: string, text: string): Promise<TaskResult> {
    if (this.busy) return Promise.reject(new Error('A task is already running.'));
    this.running = text;
    this.calls.push(`${kind} ${text}`);
    return new Promise((resolve) => (this.finish = () => resolve(result(text))));
  }
  runInstant(text: string): Promise<TaskResult> {
    return this.start('instant', text);
  }
  run(text: string): Promise<TaskResult> {
    return this.start('model', text);
  }
  snapBack(o: object = {}): Promise<SnapBackResult> {
    if (this.busy) return Promise.reject(new Error('Bungee is busy. Stop it first, then snap back.'));
    this.snapping = true;
    this.calls.push(Object.keys(o).length ? `snap back ${JSON.stringify(o)}` : 'snap back');
    return new Promise((resolve) => (this.finish = () => resolve({ ok: true } as unknown as SnapBackResult)));
  }
  end(): void {
    this.running = null;
    this.snapping = false;
    this.finish?.();
    this.finish = null;
  }
}

function setup(o: { usable?: boolean; locked?: boolean } = {}) {
  const engine = new FakeEngine();
  const deps: RequestDeps = {
    engine: engine as unknown as RequestDeps['engine'],
    model: { usable: o.usable ?? true, status: () => ({ problem: o.usable === false ? 'No model is set up yet.' : null }) },
    front: async () => ({ screenLocked: o.locked ?? false }),
    os: 'mac',
    taskOptions: () => ({ homeDir: '/Users/test' }),
  };
  return { engine, requests: new Requests(deps) };
}

const bar: SubmitOptions = { source: 'person' };

describe('requests that arrive together', () => {
  it('a second request while the first is still being decided steers the task instead of failing', async () => {
    const { engine, requests } = setup();
    const first = requests.submit('scroll down', bar);
    const second = requests.submit('and then open the settings', bar);
    expect(await second).toEqual({ kind: 'steered' });
    expect(engine.calls).toEqual(['instant scroll down', 'steer and then open the settings']);
    engine.end();
    expect(await first).toMatchObject({ kind: 'instant', result: { request: 'scroll down' } });
  });

  it('a double Enter on one request starts one task, and the repeat only steers it', async () => {
    const { engine, requests } = setup();
    const a = requests.submit('fill in the sign-up form', bar);
    const b = requests.submit('fill in the sign-up form', bar);
    expect(await b).toEqual({ kind: 'steered' });
    expect(engine.calls.filter((c) => c.startsWith('model'))).toHaveLength(1);
    engine.end();
    expect(await a).toMatchObject({ kind: 'model' });
  });

  it('"stop" does not wait behind a snap back that is still running', async () => {
    const { engine, requests } = setup();
    const back = requests.submit('snap back', bar);
    await tick();
    expect(engine.calls).toEqual(['snap back']);
    expect(await requests.submit('stop', bar)).toEqual({ kind: 'stopped' });
    expect(engine.calls).toEqual(['snap back', 'stop']);
    expect(await back).toMatchObject({ kind: 'snap-back' });
  });

  it('lets the next request in as soon as a task has started, not when it ends', async () => {
    const { engine, requests } = setup();
    void requests.submit('fill in the sign-up form', bar);
    await tick();
    // The task is still running; a new request is decided at once.
    expect(await requests.submit('use my work email', bar)).toEqual({ kind: 'steered' });
    engine.end();
  });
});

describe('what a single request becomes', () => {
  it('without a model, a short command still runs and anything else says why not', async () => {
    const { engine, requests } = setup({ usable: false });
    const scroll = requests.submit('scroll down', bar);
    await tick();
    engine.end();
    expect(await scroll).toMatchObject({ kind: 'instant' });
    const r = await requests.submit('book me a flight', bar);
    expect(r).toMatchObject({ kind: 'refused' });
    expect((r as { message: string }).message).toMatch(/^No model is set up yet\. Until then Bungee can run short commands/);
  });

  it('refuses a snap back while the screen is locked, without starting it', async () => {
    const { engine, requests } = setup({ locked: true });
    expect(await requests.snapBack({ how: 'task' })).toEqual({ kind: 'refused', message: 'The screen is locked. Unlock it, then snap back.' });
    expect(engine.calls).toEqual([]);
  });

  it('refuses a snap back while a task runs', async () => {
    const { engine, requests } = setup();
    void requests.submit('fill in the sign-up form', bar);
    await tick();
    expect(await requests.snapBack({ how: 'step' })).toEqual({ kind: 'refused', message: 'Bungee is working. Stop it first, then snap back.' });
    engine.end();
  });

  it('a connected agent’s short-command-only request is refused while a task runs, not steered', async () => {
    const { engine, requests } = setup();
    void requests.submit('fill in the sign-up form', bar);
    await tick();
    expect(await requests.submit('scroll down', { source: 'agent', instantOnly: true })).toEqual({ kind: 'refused', message: 'Bungee is working on a task. Wait for it to finish, or stop it.' });
    expect(engine.calls.some((c) => c.startsWith('steer'))).toBe(false);
    engine.end();
  });

  it('"snap back to step 3" and "undo that" ask the engine for exactly that much', async () => {
    const { engine, requests } = setup();
    const to = requests.submit('snap back to step 3', bar);
    await tick();
    engine.end();
    await to;
    const one = requests.submit('undo that', bar);
    await tick();
    engine.end();
    await one;
    expect(engine.calls).toEqual(['snap back {"toStep":3}', 'snap back {"lastStepOnly":true}']);
  });
});
