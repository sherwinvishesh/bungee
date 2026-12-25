// The main process's side of the engine: what happens when the engine will not start, hangs, or goes away.

import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class Child extends EventEmitter {
  readonly sent: { t: string; id?: number }[] = [];
  stdout = null;
  stderr = null;
  pid = 1;
  postMessage(m: { t: string; id?: number }): void {
    this.sent.push(m);
    if (m.t === 'shutdown') this.emit('exit', 0);
  }
  kill(): void {
    this.emit('exit', 1);
  }
  ready(helper: object | null = { version: '1', pid: 2, permissions: {} }, problem?: string): void {
    this.emit('message', { t: 'ready', helper, ...(problem ? { problem } : {}) });
  }
}
const children: Child[] = [];
vi.mock('electron', () => ({
  utilityProcess: {
    fork: () => {
      const c = new Child();
      children.push(c);
      return c;
    },
  },
}));
vi.mock('../src/main/paths', () => ({ engineEntry: () => 'engine.js' }));

const { EngineHost, EngineStopped } = await import('../src/main/engine-host');

function host() {
  const said: string[] = [];
  const nothing = () => undefined;
  const h = new EngineHost(() => ({}) as never, { onEvent: nothing, onApproval: nothing, onApprovalPicture: nothing, onApprovalClosed: nothing, onProblem: (t) => said.push(t) });
  return { h, said };
}

describe('the engine host', () => {
  beforeEach(() => {
    children.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('gives up on an engine that never says it is ready, instead of waiting for ever', async () => {
    const { h } = host();
    const asked = h.call('permissions').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await asked).toBeInstanceOf(Error);
    expect(h.recentLog()).toContain('did not report ready');
  });

  it('stops starting an engine that can’t start, says so once, and tries again after a rest', async () => {
    const { h, said } = host();
    for (let i = 0; i < 6; i++) {
      const asked = h.call('permissions').catch((e: unknown) => e);
      children.at(-1)!.emit('exit', 4);
      expect(await asked).toBeInstanceOf(Error);
    }
    expect(children).toHaveLength(2);
    expect(said.at(-1)).toMatch(/can’t start.*bungee doctor/);
    expect(said).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(31_000);
    void h.start().catch(() => undefined);
    expect(children).toHaveLength(3);
  });

  it('starts again after an engine that had been running well stops', async () => {
    const { h, said } = host();
    void h.start();
    children[0]!.ready();
    await vi.advanceTimersByTimeAsync(60_000);
    const waiting = h.call('permissions').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(0);
    children[0]!.emit('exit', 1);
    expect(await waiting).toBeInstanceOf(EngineStopped);
    expect(said).toEqual([expect.stringContaining('It will restart on the next request')]);
    void h.start();
    expect(children).toHaveLength(2);
  });

  it('keeps a raw reason in the log and out of what the person reads', async () => {
    const { h, said } = host();
    void h.start();
    children[0]!.ready(null, 'spawn /Users/someone/bungee-helper ENOENT');
    expect(said[0]).toMatch(/helper did not start/);
    expect(said[0]).not.toContain('ENOENT');
    expect(h.recentLog()).toContain('ENOENT');
  });

  it('starts nothing once Bungee is quitting', async () => {
    const { h, said } = host();
    void h.start();
    children[0]!.ready();
    await h.quit();
    await expect(h.call('cancel-pull')).rejects.toBeInstanceOf(EngineStopped);
    expect(children).toHaveLength(1);
    expect(said).toEqual([]);
  });

  it('keeps what is asked during a restart for the new engine', async () => {
    const { h } = host();
    void h.start();
    children[0]!.ready();
    children[0]!.postMessage = function (this: Child, m) {
      this.sent.push(m);
    };
    const again = h.restart();
    const asked = h.call<string>('permissions');
    expect(children[0]!.sent.map((m) => m.t)).toEqual(['shutdown']);
    children[0]!.emit('exit', 0);
    await vi.advanceTimersByTimeAsync(0);
    children[1]!.ready();
    await vi.advanceTimersByTimeAsync(0);
    await again;
    expect(h.waiting).toBe(true);
    const call = children[1]!.sent.find((m) => m.t === 'call')!;
    children[1]!.emit('message', { t: 'reply', id: call.id, ok: true, r: 'yes' });
    expect(await asked).toBe('yes');
    expect(h.waiting).toBe(false);
  });

  it('restarts for a fresh answer from the system without calling it a problem', async () => {
    const { h, said } = host();
    void h.start();
    children[0]!.ready();
    const again = h.restart();
    await vi.advanceTimersByTimeAsync(0);
    children[1]!.ready({ version: '1', pid: 3, permissions: { screenRecording: true } });
    expect((await again).helper?.pid).toBe(3);
    expect(said).toEqual([]);
  });
});
