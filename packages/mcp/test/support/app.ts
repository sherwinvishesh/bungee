// A stand-in for the app behind the control channel: the real channel, the app's own requests and
// job-keeping, and a real engine on a pretend desktop, with a person who gives one answer.

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ControlServer,
  controlEndpoint,
  Engine,
  ensurePrivateDir,
  Journal,
  MemoryJournalStore,
  tokenPath,
  writeToken,
  type ApprovalAnswer,
  type ApprovalRequest,
  type Approver,
  type ControlHandler,
  type EngineEvent,
  type ModelProvider,
  type TaskOptions,
} from '@bungee/core';
import { FakeDesktop, type FakeAppSpec } from '@bungee/driver';
import { ScriptedModel, type ScriptStep } from '../../../providers/src/scripted';
import { Jobs } from '../../../../apps/desktop/src/engine/jobs';
import { Requests } from '../../../../apps/desktop/src/engine/requests';

export class Person implements Approver {
  readonly asked: ApprovalRequest[] = [];
  constructor(private readonly answer: ApprovalAnswer) {}
  request(r: ApprovalRequest): Promise<ApprovalAnswer> {
    this.asked.push(r);
    return Promise.resolve(this.answer);
  }
}

export function practiceApp(): FakeAppSpec {
  return {
    appId: 'app.bungee.playground.mixed',
    name: 'Practice',
    windows: [
      {
        id: 'mixed',
        title: 'Practice',
        root: [
          { id: 'dark', role: 'switch', name: 'Dark mode', checked: false },
          { id: 'name', role: 'textfield', name: 'Your name', value: '' },
          { id: 'send', role: 'button', name: 'Send', onPress: 'send' },
        ],
      },
    ],
    behaviours: {
      send: ({ app }) => {
        app.counters.send = (app.counters.send ?? 0) + 1;
      },
    },
  };
}

const FAST: Partial<TaskOptions> = { quiet: { minMs: 0, maxMs: 10 } };

/** The app's side of the control channel, as the desktop app wires it, on a pretend desktop. */
export async function startApp(person: Person, turns: ScriptStep[] = [], other?: (jobs: Jobs, dir: string) => ModelProvider) {
  const dir = mkdtempSync(join(tmpdir(), 'bungee-mcp-app-'));
  ensurePrivateDir(dir);
  const token = writeToken(tokenPath(dir));
  const desk = new FakeDesktop({ apps: [practiceApp()] });
  const jobs = new Jobs();
  const model = other?.(jobs, dir) ?? new ScriptedModel({ turns });
  const journal = new Journal(new MemoryJournalStore());
  let tell: (e: EngineEvent) => void = () => undefined;
  const engine = new Engine({ driver: desk, model, journal, approver: person, os: 'mac', onEvent: (e) => tell(e) });
  const usable = turns.length > 0 || other !== undefined;
  const requests = new Requests({ engine, model: { usable, status: () => ({ problem: 'No model is set up yet.' }) }, front: async () => null, os: 'mac', taskOptions: (o) => ({ ...FAST, homeDir: '/tmp', source: o.source, ...(o.mode ? { mode: o.mode } : {}) }), letGo: () => jobs.letGo() });
  const options = (p: Record<string, unknown>) => ({ source: 'agent' as const, ...(p.preview === true ? { mode: 'preview' as const } : {}) });
  const handlers: Record<string, ControlHandler> = {
    status: () => ({ version: '9.9.9', busy: engine.busy, state: engine.busy ? 'working' : 'idle', mode: 'background', asking: [], model: usable ? { label: 'a scripted model', problem: null } : { problem: 'No model is set up yet.' } }),
    permissions: () => ({ accessibility: 'granted', screenRecording: 'denied' }),
    subscribe: (_p, ctx) => (ctx.subscribe(), true),
    look: async () => ({ text: (await engine.agentLook(FAST)).text }),
    screenshot: async () => {
      const got = await engine.agentScreenshot(FAST);
      return 'refused' in got ? got : { png: Buffer.from(got.frame.png).toString('base64') };
    },
    apps: async () => (await desk.apps()).map((a) => ({ name: a.name, appId: a.appId, frontmost: a.frontmost })),
    run: (p) => requests.submit(String(p.text), options(p)),
    begin: async (p, ctx) => {
      const job = randomUUID();
      void jobs.lead(String(p.text), { ...options(p), led: { job, who: String(p.who) } }, requests);
      ctx.onClose(() => jobs.leave(job));
      return { job, ...(await jobs.look(job)) };
    },
    'led-look': (p) => jobs.look(p.job),
    'led-reply': (p) => jobs.reply(p.job, p.reply),
    stop: async () => (await engine.stop('person'), true),
    'snap-back': async () => requests.snapBack({ how: 'task' }),
  };
  const server = new ControlServer({ endpoint: controlEndpoint(dir), token, handlers });
  await server.listen();
  tell = (e) => server.broadcast({ ev: 'engine', e });
  return { dir, desk, engine, journal, jobs, requests, close: async () => (await engine.stop('person'), await server.close(), rmSync(dir, { recursive: true, force: true })) };
}
