// The engine's process: an Electron utility process (plain Node, no windows).
// It owns the desktop helper and the model, so a hung app or a slow model can
// never freeze the main process that draws Bungee's windows.

import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  describeScreen,
  Engine,
  FileJournalStore,
  installNetworkGuard,
  Journal,
  matchInstant,
  ProviderError,
  type ApprovalAnswer,
  type ApprovalRequest,
  type Approver,
  type EngineEvent,
  type ModelProvider,
  type ProviderInfo,
  type TaskOptions,
} from '@bungee/core';
import { DriverError, HelperDriver, type Target } from '@bungee/driver';
import type { EngineConfig, FromEngine, SubmitOptions, SubmitOutcome, ToEngine } from '../shared/engine-protocol';

interface ParentPort {
  on(event: 'message', cb: (e: { data: unknown }) => void): void;
  postMessage(msg: unknown): void;
}

const port = (process as unknown as { parentPort: ParentPort }).parentPort;

function send(msg: FromEngine): void {
  port.postMessage(msg);
}

/** Until a model is set up (milestone M4), only instant commands run. */
class NoModel implements ModelProvider {
  readonly id = 'none';
  describe(): ProviderInfo {
    return { id: 'none', label: 'No model set up', model: 'none', where: 'this-computer', endpoint: 'none', receives: { text: false, screenshots: false, audio: false } };
  }
  probe(): Promise<never> {
    return Promise.reject(new ProviderError('not-running', 'No model is set up yet.'));
  }
  stream(): AsyncIterable<never> {
    return {
      [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new ProviderError('not-running', 'No model is set up yet.')) }),
    };
  }
}

/** Approvals go to the main process, which shows Bungee's own prompt and accepts only the person's real input. */
class WindowApprover implements Approver {
  private next = 1;
  private readonly waiting = new Map<string, (a: ApprovalAnswer) => void>();

  request(r: ApprovalRequest, signal: AbortSignal): Promise<ApprovalAnswer> {
    const id = `a${this.next++}`;
    return new Promise<ApprovalAnswer>((resolve) => {
      const finish = (a: ApprovalAnswer) => {
        if (!this.waiting.delete(id)) return;
        signal.removeEventListener('abort', onAbort);
        send({ t: 'approval-closed', id });
        resolve(a);
      };
      const onAbort = () => finish('timeout');
      this.waiting.set(id, finish);
      signal.addEventListener('abort', onAbort, { once: true });
      send({ t: 'approval', id, request: r });
    });
  }

  answer(id: string, a: ApprovalAnswer): void {
    this.waiting.get(id)?.(a);
  }
}

// Test mode only (the e2e runner sets this): every connection that does not stay on this
// computer is refused and recorded, which proves a run made no model or network call.
const networkGuard = process.env.BUNGEE_TEST_NETWORK_GUARD === '1' ? installNetworkGuard() : null;

let config: EngineConfig | null = null;
let driver: HelperDriver | null = null;
let engine: Engine | null = null;
const approver = new WindowApprover();
const model: ModelProvider = new NoModel();

function onEvent(e: EngineEvent): void {
  send({ t: 'event', e });
}

async function start(c: EngineConfig): Promise<void> {
  config = c;
  const d = new HelperDriver({ command: c.helperPath, args: c.ownPids.flatMap((p) => ['--own-pid', String(p)]), platform: process.platform as 'darwin' });
  driver = d;
  // If the helper dies, stop the task safely, tell the main process, and exit.
  // The main process starts a fresh engine and helper on the next request.
  d.onExit((why) => {
    send({ t: 'helper-died', why });
    void Promise.resolve(engine?.stop('driver-died'))
      .catch(() => undefined)
      .finally(() => setTimeout(() => process.exit(3), 50));
  });
  const journal = new Journal(new FileJournalStore(join(c.dataDir, 'journal', 'journal.jsonl')));
  engine = new Engine({ driver: d, model, journal, approver, os: c.os, onEvent });
  try {
    const hello = await d.start();
    send({ t: 'ready', helper: { version: hello.version, pid: hello.pid, permissions: hello.permissions } });
  } catch (e) {
    send({ t: 'ready', helper: null, problem: (e as Error).message });
  }
}

function taskOptions(o: SubmitOptions): Partial<TaskOptions> & { homeDir: string } {
  return {
    source: o.source,
    homeDir: config?.homeDir ?? homedir(),
    ...(o.mode ? { mode: o.mode } : {}),
    ...(o.level ? { level: o.level } : {}),
    ...(o.app ? { appId: o.app } : {}),
  };
}

async function submit(text: string, o: SubmitOptions): Promise<SubmitOutcome> {
  const e = engine!;
  const m = matchInstant(text, { os: config!.os });
  const control = m?.steps.length === 1 && m.steps[0]!.kind === 'control' ? m.steps[0]!.what : null;
  if (control === 'stop') {
    await e.stop('person');
    return { kind: 'stopped' };
  }
  if (control) return { kind: 'refused', message: control === 'help' ? 'Type what you want done, or a short command like "scroll down" or "open TextEdit".' : 'Snap back is not built yet.' };
  if (e.busy) {
    e.steer(text, o.source);
    return { kind: 'steered' };
  }
  if (m) return { kind: 'instant', result: await e.runInstant(text, m.steps, taskOptions(o)) };
  return { kind: 'refused', message: 'Bungee has no model set up yet, so it can only run short commands such as "scroll down" or "open TextEdit".' };
}

async function look(p: Record<string, unknown>): Promise<unknown> {
  const snap = await driver!.snapshot({ maxElements: 400, timeoutMs: 3000, ...(typeof p.app === 'string' ? { appId: p.app } : {}) });
  return {
    app: snap.app,
    window: snap.window,
    elapsedMs: snap.elapsedMs,
    count: snap.elements.length,
    secureFocus: snap.secureFocus,
    screenLocked: snap.screenLocked === true,
    text: describeScreen(snap, { maxElements: 400, maxValueChars: 400 }),
    elements: p.elements ? snap.elements : undefined,
  };
}

function intList(v: unknown): number[] {
  return Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n)) : [];
}

async function call(m: string, p: Record<string, unknown>): Promise<unknown> {
  if (!engine || !driver) throw new Error('The engine has not started.');
  switch (m) {
    case 'submit':
      return submit(String(p.text ?? ''), p.options as SubmitOptions);
    case 'stop':
      await engine.stop((p.reason as 'person') ?? 'person');
      return true;
    case 'steer':
      return engine.steer(String(p.text ?? ''), p.from === 'person' ? 'person' : 'agent');
    case 'status':
      return { busy: engine.busy, helper: driver.alive, networkGuard: networkGuard ? { refused: [...networkGuard.refused] } : null };
    case 'permissions':
      return driver.permissions();
    case 'request-permission':
      return driver.call('requestPermission', { kind: String(p.kind) });
    case 'open-settings':
      return driver.call('openSettings', { pane: String(p.pane) });
    case 'set-own-pids':
      return driver.setOwnPids(intList(p.pids), intList(p.playground));
    case 'look':
      return look(p);
    case 'read-field':
      return driver.readState(p.target as Target);
    default:
      throw new Error(`Unknown engine call ${m}.`);
  }
}

port.on('message', (ev) => {
  const msg = ev.data as ToEngine;
  switch (msg.t) {
    case 'start':
      void start(msg.config);
      return;
    case 'call':
      call(msg.m, msg.p).then(
        (r) => send({ t: 'reply', id: msg.id, ok: true, r }),
        (e: unknown) => send({ t: 'reply', id: msg.id, ok: false, msg: e instanceof DriverError || e instanceof Error ? e.message : String(e) }),
      );
      return;
    case 'approval-answer':
      approver.answer(msg.id, msg.answer);
      return;
    case 'shutdown':
      void (async () => {
        await engine?.stop('shutdown').catch(() => undefined);
        await driver?.close().catch(() => undefined);
        process.exit(0);
      })();
      return;
  }
});
