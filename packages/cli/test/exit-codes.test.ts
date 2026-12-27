// The bungee command as a script sees it: every command against a stand-in app, every exit code
// the help text promises, and what reaches standard output and standard error. Nothing here
// leaves its temp folders: no real app, no real home folder, no model and no network.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentRun } from '@bungee/agents';
import { ControlServer, controlEndpoint, ensurePrivateDir, tokenPath, writeToken, type ControlHandler, type DoctorProbes, type TaskStatus } from '@bungee/core';
import { EXIT, exitForStatus, forTerminal, HELP, main, parseArgs, UsageError, type Command, type Io } from '../src/index';

const ESC = '\u001b';

interface Ran {
  code: number;
  out: string;
  err: string;
}

const made: string[] = [];
let server: ControlServer | null = null;

afterEach(async () => {
  vi.unstubAllGlobals();
  await server?.close();
  server = null;
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A temp folder that is removed after the test. */
function folder(): string {
  const d = mkdtempSync(join(tmpdir(), 'bungee-exit-'));
  made.push(d);
  return d;
}

/** Runs the command in this process and keeps what it wrote and how it ended. */
async function bungee(argv: string[], io: Partial<Io> & { env: NodeJS.ProcessEnv }): Promise<Ran> {
  let out = '';
  let err = '';
  const code = await main(argv, { out: (s) => (out += s), err: (s) => (err += s), version: '9.9.9', ...io });
  return { code, out, err };
}

/** A stand-in Bungee: a real control channel in a temp folder that answers with these handlers. */
async function app(handlers: Record<string, ControlHandler>) {
  const home = folder();
  ensurePrivateDir(home);
  const token = writeToken(tokenPath(home));
  server = new ControlServer({ endpoint: controlEndpoint(home), token, handlers });
  await server.listen();
  return { home, run: (argv: string[], more: Partial<Io> = {}) => bungee(argv, { env: { BUNGEE_HOME: home }, ...more }) };
}

/** What --json promises a script: one line on standard output, one JSON value, and nothing else. */
function oneJsonLine(out: string): unknown {
  expect(out.endsWith('\n'), `standard output was ${JSON.stringify(out)}`).toBe(true);
  expect(out.slice(0, -1)).not.toMatch(/[\r\n]/);
  expect(out).not.toContain(ESC);
  return JSON.parse(out);
}

const subscribe: ControlHandler = (_p, ctx) => {
  ctx.subscribe();
  return true;
};

const never = (): Promise<never> => new Promise<never>(() => undefined);

/** A task that ends with the status named in its own words: `bungee run paused` ends paused. */
const endsAsAsked: ControlHandler = (p) => ({ kind: 'model', result: { status: String(p.text), summary: `It ended ${String(p.text)}.`, steps: 2, elapsedMs: 900 } });

/** Every status a task can end with, and its exit code. A new status does not compile until it is given one here. */
const CODE_FOR: Record<TaskStatus, number> = {
  done: EXIT.ok,
  previewed: EXIT.ok,
  failed: EXIT.failed,
  stopped: EXIT.stopped,
  'needs-person': EXIT.needsPerson,
  paused: EXIT.needsPerson,
  limit: EXIT.needsPerson,
  'done-unconfirmed': EXIT.needsPerson,
};
const STATUSES = Object.keys(CODE_FOR) as TaskStatus[];

const STATUS = { app: 'Bungee', version: '0.1.0', busy: false, state: 'idle', mode: 'background', helper: { version: '0.4.0' }, problem: null };
const PERMISSIONS = { accessibility: 'granted', screenRecording: 'denied' };
const LOOK = { text: 'Calculator\n  button "7"' };
const MODEL = { choice: { kind: 'ollama', model: 'qwen3-vl:2b-instruct' }, status: { label: 'qwen3-vl on Ollama', where: 'this-computer', endpoint: 'http://127.0.0.1:11434', problem: null } };
const MODEL_TEST = { ok: true, message: 'It can see and follows the format. One step took 2 s.' };
const TIMELINE = { request: 'Fill the form', canSnapBack: true, steps: [{ step: 1, label: 'Filled in "Email"', mark: 'can', why: null, back: null }] };
const SNAPPED = { kind: 'snap-back', result: { ok: true, summary: 'Snapped back 1 step.', steps: [{ step: 1, described: 'Filled in "Title"', result: 'reversed', reason: 'Put back, and it reads as before.' }] } };
const PLAYGROUND = { pid: 4242, stateLog: '/tmp/state.log' };
const DONE = { kind: 'instant', result: { status: 'done', summary: 'Opened Calculator.', steps: 1, elapsedMs: 40 } };
const SELFTEST = { text: 'With a model, Bungee finished 10 of 10.', stopped: null };

/** A stand-in app that answers every method the command calls, and notes what it was asked. */
function wholeApp(asked: [string, unknown][] = []): Record<string, ControlHandler> {
  const answer =
    (m: string, r: unknown): ControlHandler =>
    (p) => {
      asked.push([m, p]);
      return r;
    };
  return {
    subscribe,
    run: answer('run', DONE),
    stop: answer('stop', true),
    status: answer('status', STATUS),
    permissions: answer('permissions', PERMISSIONS),
    'permissions-open': answer('permissions-open', true),
    look: answer('look', LOOK),
    mode: (p) => {
      asked.push(['mode', p]);
      return typeof p.mode === 'string' ? p.mode : 'background';
    },
    model: answer('model', MODEL),
    'model-test': answer('model-test', MODEL_TEST),
    timeline: answer('timeline', TIMELINE),
    'snap-back': answer('snap-back', SNAPPED),
    selftest: answer('selftest', SELFTEST),
    playground: answer('playground', PLAYGROUND),
    'playground-close': answer('playground-close', true),
    key: answer('key', { message: 'Key removed.' }),
    'show-bar': answer('show-bar', true),
    'hide-bar': answer('hide-bar', true),
    quit: answer('quit', true),
  };
}

interface Case {
  argv: string[];
  /** The method and the parameters the app is asked. */
  asks: [string, unknown];
  /** Standard output, as a person reads it. */
  says: string;
  /** Standard output with --quiet, where it differs. */
  quietly?: string;
  /** Standard output with --json, parsed. */
  json: unknown;
}

const MODEL_SAYS = 'Model: qwen3-vl on Ollama (stays on this computer)\n';
const SNAP_SAYS = '✓ Filled in "Title": Put back, and it reads as before.\nSnapped back 1 step.\n';

/** Every command that talks to the app and prints an answer, when all goes well. */
const COMMANDS: Case[] = [
  { argv: ['status'], asks: ['status', {}], says: 'Bungee 0.1.0: ready\nMode: background\nHelper 0.4.0 running\n', json: STATUS },
  { argv: ['permissions'], asks: ['permissions', {}], says: 'accessibility: granted\nscreenRecording: denied\n', json: PERMISSIONS },
  { argv: ['permissions', 'open', 'accessibility'], asks: ['permissions-open', { pane: 'accessibility' }], says: 'Opened the settings pane. Turn on Bungee there.\n', json: { opened: 'accessibility' } },
  { argv: ['permissions', 'open', 'screen-recording'], asks: ['permissions-open', { pane: 'screenRecording' }], says: 'Opened the settings pane. Turn on Bungee there.\n', json: { opened: 'screenRecording' } },
  { argv: ['look'], asks: ['look', { elements: false }], says: 'Calculator\n  button "7"\n', json: LOOK },
  { argv: ['look', '--app', 'Calculator', '--elements'], asks: ['look', { app: 'Calculator', elements: true }], says: 'Calculator\n  button "7"\n', json: LOOK },
  { argv: ['mode'], asks: ['mode', {}], says: 'Mode: background\n', json: { mode: 'background' } },
  { argv: ['mode', 'preview'], asks: ['mode', { mode: 'preview' }], says: 'Mode: preview\n', json: { mode: 'preview' } },
  { argv: ['mode', 'drive'], asks: ['mode', { mode: 'drive' }], says: 'Mode: drive\n', json: { mode: 'drive' } },
  { argv: ['model'], asks: ['model', {}], says: MODEL_SAYS, json: MODEL },
  { argv: ['model', 'openai', 'gpt-6-luna'], asks: ['model', { kind: 'openai', model: 'gpt-6-luna' }], says: MODEL_SAYS, json: MODEL },
  { argv: ['model', 'openai-compatible', 'llama3', 'http://127.0.0.1:1234/v1'], asks: ['model', { kind: 'openai-compatible', model: 'llama3', baseUrl: 'http://127.0.0.1:1234/v1' }], says: MODEL_SAYS, json: MODEL },
  { argv: ['model', 'codex'], asks: ['model', { kind: 'codex', model: '' }], says: MODEL_SAYS, json: MODEL },
  { argv: ['model', 'claude-code', 'opus'], asks: ['model', { kind: 'claude-code', model: 'opus' }], says: MODEL_SAYS, json: MODEL },
  { argv: ['model', 'test'], asks: ['model-test', {}], says: `${MODEL_TEST.message}\n`, json: MODEL_TEST },
  { argv: ['models', 'probe'], asks: ['model-test', {}], says: `${MODEL_TEST.message}\n`, json: MODEL_TEST },
  { argv: ['steps'], asks: ['timeline', {}], says: 'Last task: Fill the form\n  1  Filled in "Email"  [can snap back]\nbungee snap-back puts it back.\n', json: TIMELINE },
  { argv: ['snap-back'], asks: ['snap-back', { how: 'task' }], says: SNAP_SAYS, json: SNAPPED },
  { argv: ['snap-back', 'step'], asks: ['snap-back', { how: 'step' }], says: SNAP_SAYS, json: SNAPPED },
  { argv: ['snap-back', 'to', '2'], asks: ['snap-back', { how: 'to', step: 2 }], says: SNAP_SAYS, json: SNAPPED },
  { argv: ['stop'], asks: ['stop', {}], says: 'Stopped.\n', json: { stopped: true } },
  { argv: ['playground'], asks: ['playground', {}], says: 'The Playground is open (process 4242).\n', json: PLAYGROUND },
  { argv: ['playground', '--scene', 'form'], asks: ['playground', { scene: 'form' }], says: 'The Playground is open (process 4242).\n', json: PLAYGROUND },
  { argv: ['playground', 'close'], asks: ['playground-close', {}], says: 'The Playground is closed.\n', json: { closed: true } },
  { argv: ['run', 'open', 'Calculator'], asks: ['run', { text: 'open Calculator', preview: false }], says: 'Opened Calculator.\n', json: DONE },
  { argv: ['run', 'open Calculator', '--preview'], asks: ['run', { text: 'open Calculator', preview: true }], says: 'Opened Calculator.\n', json: DONE },
  { argv: ['run', '--app', 'Calculator', 'add 2 and 3'], asks: ['run', { text: 'add 2 and 3', preview: false, app: 'Calculator' }], says: 'Opened Calculator.\n', json: DONE },
  { argv: ['selftest'], asks: ['selftest', {}], says: `\n${SELFTEST.text}\n`, quietly: `${SELFTEST.text}\n`, json: SELFTEST },
  { argv: ['key', 'openai', 'remove'], asks: ['key', { kind: 'openai', remove: true }], says: 'Key removed.\n', json: { message: 'Key removed.' } },
  { argv: ['quit'], asks: ['quit', {}], says: 'Bungee is quitting.\n', json: { quitting: true } },
];

/** Every way of calling the command that needs a running Bungee. */
function needTheApp(to: string): string[][] {
  return [
    ...COMMANDS.map((c) => c.argv),
    ['show'],
    ['hide'],
    ['key', 'openai'],
    ['key', 'openai', '--session'],
    ['report', '--yes', '--to', to],
    ['report', '--to', to, '--note', 'wrong row'],
  ];
}

/** Where Bungee would be installed, as a Linux-shaped place inside a temp folder: no command is run and nothing is opened. */
function elsewhere(home: string, data = join(home, 'data')): { env: NodeJS.ProcessEnv; launcher: NonNullable<Io['launcher']> } {
  const env = { BUNGEE_HOME: data, BUNGEE_INSTALL_DIR: join(home, 'apps') };
  return {
    env,
    launcher: {
      place: { os: 'linux', arch: 'x64', env },
      parts: null,
      run: async () => {
        throw new Error('This test runs no commands.');
      },
      open: () => undefined,
      clearPrivacy: async () => true,
      fetch: (async () => {
        throw new TypeError('This test has no network.');
      }) as unknown as typeof fetch,
    },
  };
}

const quietDoctor: DoctorProbes = {
  os: 'mac',
  osVersion: '26.3',
  arch: 'arm64',
  dataDir: '/x/Bungee',
  dataDirMode: () => 0o40700,
  hasToken: () => false,
  freeBytes: () => 50 * 1024 ** 3,
  app: () => Promise.resolve(null),
  localServer: () => Promise.resolve(null),
  defaultLocalModel: 'm',
};

describe('the words of every command', () => {
  it('reads each command and its options', () => {
    const reads: [string[], Command][] = [
      [['stop'], { cmd: 'stop' }],
      [['status'], { cmd: 'status' }],
      [['doctor'], { cmd: 'doctor' }],
      [['show'], { cmd: 'show' }],
      [['hide'], { cmd: 'hide' }],
      [['quit'], { cmd: 'quit' }],
      [['selftest'], { cmd: 'selftest' }],
      [['mcp'], { cmd: 'mcp', job: null }],
      [['mcp', '--job', 'job-7'], { cmd: 'mcp', job: 'job-7' }],
      [['look'], { cmd: 'look', app: null, elements: false }],
      [['look', '--app', 'Notes', '--elements'], { cmd: 'look', app: 'Notes', elements: true }],
      [['run', 'open Notes', '--preview'], { cmd: 'run', task: 'open Notes', preview: true, app: null }],
      [['run', '--app', 'Notes', 'write', 'a', 'list'], { cmd: 'run', task: 'write a list', preview: false, app: 'Notes' }],
      [['mode', 'preview'], { cmd: 'mode', mode: 'preview' }],
      [['mode', 'background'], { cmd: 'mode', mode: 'background' }],
      [['model', 'codex'], { cmd: 'model', set: { kind: 'codex', model: '' } }],
      [['model', 'antigravity', 'gemini-3'], { cmd: 'model', set: { kind: 'antigravity', model: 'gemini-3' } }],
      [['models', 'probe'], { cmd: 'model-test' }],
      [['report'], { cmd: 'report', to: null, note: '', yes: false }],
      [['report', '--to', '/x', '--note', 'wrong row', '-y'], { cmd: 'report', to: '/x', note: 'wrong row', yes: true }],
      [['uninstall', '--data', '--yes'], { cmd: 'uninstall', data: true, yes: true }],
      [['install', '--release', './release', '--from-source'], { cmd: 'install', release: './release', yes: false, fromSource: true }],
      [['open'], { cmd: 'open', release: null, yes: false }],
      [['disconnect', 'codex', '--preview'], { cmd: 'disconnect', agent: 'codex', preview: true }],
      [['-h'], { cmd: 'help' }],
      [['-v'], { cmd: 'version' }],
      [['status', '--version'], { cmd: 'version' }],
    ];
    for (const [argv, command] of reads) expect(parseArgs(argv).command, argv.join(' ')).toEqual(command);
  });

  it('reads --json, --quiet, --dev and --timeout wherever they stand', () => {
    expect(parseArgs(['--json', 'status'])).toMatchObject({ json: true, quiet: false, dev: false, timeoutMs: null });
    expect(parseArgs(['status', '-q', '--dev'])).toMatchObject({ json: false, quiet: true, dev: true });
    expect(parseArgs(['run', '--timeout', '90', 'open Notes', '--quiet'])).toMatchObject({ quiet: true, timeoutMs: 90_000, command: { task: 'open Notes' } });
    expect(parseArgs(['mcp', '--dev', '--job', 'job-7'])).toMatchObject({ dev: true, command: { cmd: 'mcp', job: 'job-7' } });
  });

  it('knows every command its help names, and names every command it knows', () => {
    const named = [...HELP.matchAll(/^ {2}bungee ([a-z-]+)/gm)].map((m) => m[1]!);
    const known = ['install', 'uninstall', 'models', 'run', 'stop', 'steps', 'snap-back', 'report', 'status', 'doctor', 'selftest', 'bench', 'trace', 'look', 'permissions', 'playground', 'mode', 'model', 'key', 'show', 'hide', 'connect', 'disconnect', 'mcp', 'quit', 'help'];
    expect([...new Set([...named, 'hide'])].sort()).toEqual([...known].sort());
    for (const verb of known) {
      // It may want more words, but it is never an unknown command.
      try {
        parseArgs([verb]);
      } catch (e) {
        expect(e, verb).toBeInstanceOf(UsageError);
        expect((e as Error).message, verb).not.toMatch(/Unknown command/);
      }
    }
  });

  it('keeps the word after -- as part of the task, even when it looks like an option', () => {
    expect(parseArgs(['run', '--', '--preview', '--json']).command).toEqual({ cmd: 'run', task: '--preview --json', preview: false, app: null });
    expect(parseArgs(['--json', '--', 'run', 'type', '-5']).command).toEqual({ cmd: 'run', task: 'type -5', preview: false, app: null });
    expect(parseArgs(['--json', '--', 'run', 'type', '-5']).json).toBe(true);
  });
});

describe('what each command asks the app, and what it prints', () => {
  it('asks the app for exactly what was typed, prints its answer and exits 0', async () => {
    const asked: [string, unknown][] = [];
    const { run } = await app(wholeApp(asked));
    for (const c of COMMANDS) {
      const r = await run(c.argv);
      expect(r.code, c.argv.join(' ')).toBe(EXIT.ok);
      expect(r.out, c.argv.join(' ')).toBe(c.says);
      expect(asked.at(-1), c.argv.join(' ')).toEqual(c.asks);
    }
    expect(asked).toHaveLength(COMMANDS.length);
  });

  it('shows and hides the bar without a word', async () => {
    const asked: [string, unknown][] = [];
    const { run } = await app(wholeApp(asked));
    expect(await run(['show'])).toEqual({ code: EXIT.ok, out: '', err: '' });
    expect(await run(['hide'])).toEqual({ code: EXIT.ok, out: '', err: '' });
    expect(asked).toEqual([
      ['show-bar', {}],
      ['hide-bar', {}],
    ]);
  });

  it('says where a cloud model sends to, and exits 5 when the model needs something from the person', async () => {
    let problem: string | null = null;
    const { run } = await app({ model: () => ({ choice: { kind: 'openai', model: 'gpt-6-luna' }, status: { label: 'gpt-6-luna', where: 'cloud', endpoint: 'api.openai.com', problem } }) });
    expect(await run(['model'])).toEqual({ code: EXIT.ok, out: 'Model: gpt-6-luna (sends to api.openai.com)\n', err: '' });
    problem = 'No key is saved for it. Save one with: bungee key openai';
    const r = await run(['model', 'openai', 'gpt-6-luna']);
    expect(r).toEqual({ code: EXIT.needsPerson, out: 'Model: openai gpt-6-luna. No key is saved for it. Save one with: bungee key openai\n', err: '' });
    const j = await run(['model', '--json']);
    expect(j.code).toBe(EXIT.needsPerson);
    expect(oneJsonLine(j.out)).toMatchObject({ status: { problem } });
  });

  it('exits 1 when the model check does not pass, and still prints why', async () => {
    const { run } = await app({ 'model-test': () => ({ ok: false, message: 'The model did not describe the picture, so it cannot see.' }) });
    expect(await run(['model', 'test'])).toEqual({ code: EXIT.failed, out: 'The model did not describe the picture, so it cannot see.\n', err: '' });
    const j = await run(['model', 'test', '--json']);
    expect(j.code).toBe(EXIT.failed);
    expect(oneJsonLine(j.out)).toEqual({ ok: false, message: 'The model did not describe the picture, so it cannot see.' });
  });

  it('says so when there is no last task, and when the last task changed nothing', async () => {
    let timeline: unknown = null;
    const { run } = await app({ timeline: () => timeline });
    expect(await run(['steps'])).toEqual({ code: EXIT.ok, out: 'Bungee has not done anything yet.\n', err: '' });
    expect((await run(['steps', '--json'])).out).toBe('null\n');
    timeline = { request: 'Read the page', canSnapBack: false, steps: [] };
    expect((await run(['steps'])).out).toBe('Last task: Read the page\n  (it changed nothing)\nNothing left to put back.\n');
    timeline = { request: 'Rename it', canSnapBack: false, steps: [{ step: 1, label: 'Renamed "a.txt"', mark: 'may-not', why: null, back: { result: 'failed', reason: 'The file is gone.' } }] };
    expect((await run(['steps'])).out).toBe('Last task: Rename it\n  1  Renamed "a.txt"  [may not snap back]  → failed: The file is gone.\nNothing left to put back.\n');
  });

  it('tells a busy Bungee from a ready one, and says why the helper is not running', async () => {
    const { run } = await app({ status: () => ({ app: 'Bungee Dev', version: '0.1.0', busy: true, state: 'acting', mode: 'drive', helper: null, problem: 'Accessibility is off.' }) });
    expect((await run(['status'])).out).toBe('Bungee Dev 0.1.0: working (acting)\nMode: drive\nHelper not running: Accessibility is off.\n');
  });

  it('brings the bar up when bungee is typed alone and Bungee is already running', async () => {
    const asked: [string, unknown][] = [];
    const { home } = await app(wholeApp(asked));
    const place = elsewhere(home, home);
    expect(await bungee([], place)).toEqual({ code: EXIT.ok, out: 'Bungee is running. Its bar is up.\n', err: '' });
    const j = await bungee(['--json'], place);
    expect(oneJsonLine(j.out)).toEqual({ opened: 'running' });
    expect(asked).toEqual([
      ['show-bar', {}],
      ['show-bar', {}],
    ]);
  });
});

describe('exit codes', () => {
  it('documents six exit codes in its help and has no others', () => {
    const words: [number, string][] = [
      [EXIT.ok, 'done'],
      [EXIT.failed, 'could not finish'],
      [EXIT.usage, 'wrong usage'],
      [EXIT.notRunning, 'Bungee is not running'],
      [EXIT.stopped, 'stopped or refused'],
      [EXIT.needsPerson, 'needs you'],
    ];
    for (const [code, meaning] of words) expect(HELP).toContain(`${code}  ${meaning}`);
    expect(Object.values(EXIT).sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('gives every status a task can end with its documented code, and 1 to one it has never heard of', () => {
    for (const status of STATUSES) expect(exitForStatus(status), status).toBe(CODE_FOR[status]);
    expect(STATUSES).toHaveLength(8);
    expect(exitForStatus('')).toBe(EXIT.failed);
    expect(exitForStatus('DONE')).toBe(EXIT.failed);
    expect(exitForStatus('a status from a newer Bungee')).toBe(EXIT.failed);
  });

  it('exits by how the task ended, whatever the status, and prints its summary each time', async () => {
    const { run } = await app({ subscribe, run: endsAsAsked });
    for (const status of STATUSES) {
      expect(await run(['run', status]), status).toEqual({ code: CODE_FOR[status], out: `It ended ${status}.\n`, err: '' });
      const j = await run(['run', status, '--json']);
      expect(j.code, `${status} --json`).toBe(CODE_FOR[status]);
      expect(oneJsonLine(j.out), `${status} --json`).toMatchObject({ kind: 'model', result: { status } });
      expect((await run(['run', status, '--quiet'])).code, `${status} --quiet`).toBe(CODE_FOR[status]);
    }
  });

  describe('0: done', () => {
    it('exits 0 for a preview, which did nothing on purpose', async () => {
      const { run } = await app({ subscribe, run: (p) => ({ kind: 'model', result: { status: p.preview ? 'previewed' : 'done', summary: 'Would click "Send".', steps: 1, elapsedMs: 10 } }) });
      const r = await run(['run', 'send it', '--preview', '--json']);
      expect(r.code).toBe(EXIT.ok);
      expect(oneJsonLine(r.out)).toMatchObject({ result: { status: 'previewed' } });
    });

    it('exits 0 when the words were taken as a change of course, a carry on, or the word stop', async () => {
      let outcome: unknown = { kind: 'steered' };
      const { run } = await app({ subscribe, run: () => outcome });
      expect(await run(['run', 'use my work email'])).toEqual({ code: EXIT.ok, out: 'Bungee was already working, so it took this as a change of course.\n', err: '' });
      outcome = { kind: 'carried-on' };
      expect(await run(['run', 'continue'])).toEqual({ code: EXIT.ok, out: 'Carrying on.\n', err: '' });
      // The one who says stop got what they asked for. The task that was stopped is the one that exits 4.
      outcome = { kind: 'stopped' };
      expect(await run(['run', 'stop'])).toEqual({ code: EXIT.ok, out: 'Stopped.\n', err: '' });
      expect(oneJsonLine((await run(['run', 'stop', '--json'])).out)).toEqual({ kind: 'stopped' });
    });

    it('exits 0 for help, the version, the doctor, the list of agents and MCP, with Bungee closed', async () => {
      const home = folder();
      const env = { BUNGEE_HOME: join(home, 'data'), PATH: '' };
      const nobody: AgentRun = async () => null;
      const agents = { run: nobody, home, apps: [join(home, 'Applications')] };
      expect((await bungee(['--help'], { env })).code).toBe(EXIT.ok);
      expect((await bungee(['help'], { env })).out).toBe(HELP);
      expect(await bungee(['--version'], { env })).toEqual({ code: EXIT.ok, out: '9.9.9\n', err: '' });
      expect((await bungee(['doctor'], { env, probes: quietDoctor })).code).toBe(EXIT.ok);
      expect((await bungee(['connect'], { env, agents })).code).toBe(EXIT.ok);
      const input = new PassThrough();
      input.end();
      expect(await bungee(['mcp'], { env, stdio: { input, output: new PassThrough() }, launcher: elsewhere(home).launcher })).toEqual({ code: EXIT.ok, out: '', err: '' });
      expect(existsSync(join(home, 'data'))).toBe(false);
    });
  });

  describe('1: could not finish', () => {
    it('exits 1 with the app’s own words when the app could not do it', async () => {
      const { run } = await app({
        status: () => {
          throw new Error('The helper stopped answering.');
        },
      });
      expect(await run(['status'])).toEqual({ code: EXIT.failed, out: '', err: 'The helper stopped answering.\n' });
      const j = await run(['status', '--json']);
      expect(j.code).toBe(EXIT.failed);
      expect(j.err).toBe('');
      expect(oneJsonLine(j.out)).toEqual({ error: 'failed', message: 'The helper stopped answering.' });
    });

    it('exits 1 when the task failed, with the reason on standard output', async () => {
      const { run } = await app({ subscribe, run: () => ({ kind: 'model', result: { status: 'failed', summary: 'Could not find a "Send" button.', steps: 3, elapsedMs: 4000 } }) });
      expect(await run(['run', 'send the letter'])).toEqual({ code: EXIT.failed, out: 'Could not find a "Send" button.\n', err: '' });
    });

    it('exits 1 when an older Bungee does not know the command', async () => {
      const { run } = await app({});
      const r = await run(['steps']);
      expect(r).toEqual({ code: EXIT.failed, out: '', err: 'Unknown method timeline.\n' });
      const j = await run(['steps', '--json']);
      expect(j.code).toBe(EXIT.failed);
      expect(oneJsonLine(j.out)).toEqual({ error: 'unknown-method', message: 'Unknown method timeline.' });
    });

    it('exits 1 when snap back gets an answer that is not a snap back', async () => {
      const { run } = await app({ 'snap-back': () => ({ kind: 'steered' }) });
      expect(await run(['snap-back'])).toEqual({ code: EXIT.failed, out: 'Unexpected answer from Bungee.\n', err: '' });
    });

    it('exits 1 with one plain line, never a stack trace, when the app’s answer is not what the command expects', async () => {
      const { run } = await app({ subscribe, run: () => null, status: () => null, model: () => ({}), timeline: () => 'yes', 'snap-back': () => null, permissions: () => null });
      for (const argv of [['run', 'open Notes'], ['status'], ['model'], ['steps'], ['snap-back'], ['permissions']]) {
        const r = await run(argv);
        expect(r.code, argv.join(' ')).toBe(EXIT.failed);
        expect(r.out, argv.join(' ')).toBe('');
        expect(r.err, argv.join(' ')).toMatch(/^[^\n]+\n$/);
        expect(r.err, argv.join(' ')).not.toMatch(/^\s+at /m);
        const j = await run([...argv, '--json']);
        expect(j.code, argv.join(' ')).toBe(EXIT.failed);
        expect(j.err, argv.join(' ')).toBe('');
        expect(oneJsonLine(j.out), argv.join(' ')).toMatchObject({ error: 'failed' });
      }
    });

    it('exits 1 when Bungee does not answer within --timeout', async () => {
      const { run } = await app({ status: never, subscribe, run: never });
      const started = Date.now();
      expect(await run(['status', '--timeout', '0.2'])).toEqual({ code: EXIT.failed, out: '', err: 'Bungee did not answer status in time.\n' });
      const j = await run(['run', 'open Calculator', '--timeout', '0.2', '--json']);
      expect(j.code).toBe(EXIT.failed);
      expect(oneJsonLine(j.out)).toEqual({ error: 'timeout', message: 'Bungee did not answer run in time.' });
      expect(Date.now() - started).toBeLessThan(5000);
    });

    it('exits 1 from bungee mcp when there is no standard input and output to serve on', async () => {
      const home = folder();
      expect(await bungee(['mcp'], { env: { BUNGEE_HOME: home } })).toEqual({ code: EXIT.failed, out: '', err: 'bungee mcp needs standard input and output.\n' });
    });
  });

  describe('2: wrong usage', () => {
    const WRONG: string[][] = [
      ['fly'],
      ['approve'],
      ['--approve'],
      ['-x'],
      ['status', '--colour'],
      ['--app'],
      ['run', 'open Notes', '--app'],
      ['look', '--app', '--json'],
      ['run'],
      ['run', ''],
      ['run', '   '],
      ['run', '--'],
      ['run', '--preview'],
      ['run', 'add', '-5', 'and', '3'],
      ['open', 'Calculator'],
      ['stop', 'now'],
      ['status', 'now'],
      ['steps', 'all'],
      ['doctor', 'now'],
      ['show', 'bar'],
      ['hide', 'bar'],
      ['quit', 'now'],
      ['selftest', 'please'],
      ['look', 'Calculator'],
      ['report', 'wrong row'],
      ['mode', 'turbo'],
      ['mode', 'drive', 'now'],
      ['snap-back', 'to'],
      ['snap-back', 'to', 'three'],
      ['snap-back', 'to', '1.5'],
      ['snap-back', 'to', '2', '3'],
      ['snap-back', 'redo'],
      ['model', 'openai'],
      ['model', 'openai', 'a', 'b', 'c'],
      ['models', 'push'],
      ['models', 'pull'],
      ['key'],
      ['key', 'openai', 'remove', 'now'],
      ['permissions', 'open'],
      ['permissions', 'open', 'camera'],
      ['permissions', 'now'],
      ['playground', 'open'],
      ['connect', 'emacs'],
      ['disconnect'],
      ['mcp', 'now'],
      ['mcp', '--job'],
      ['install', 'now'],
      ['uninstall', 'everything'],
      ['--timeout'],
      ['status', '--timeout'],
      ['status', '--timeout', '--json'],
      ['status', '--timeout', '0'],
      ['status', '--timeout', '-3'],
      ['status', '--timeout', 'soon'],
      ['status', '--timeout', ''],
      ['status', '--timeout', 'Infinity'],
      ['status', '--timeout', 'NaN'],
    ];

    it('exits 2 for every unknown command, unknown option, missing value, extra word and bad value, and says why in one line', async () => {
      const asked: [string, unknown][] = [];
      const { run } = await app(wholeApp(asked));
      for (const argv of WRONG) {
        const r = await run(argv);
        expect(r.code, argv.join(' ')).toBe(EXIT.usage);
        // One of them holds the word --json itself, and is answered in JSON: see the next test.
        if (argv.includes('--json')) continue;
        expect(r.out, argv.join(' ')).toBe('');
        expect(r.err, argv.join(' ')).toMatch(/^\S[^\n]+\n$/);
      }
      expect(asked).toEqual([]);
    });

    it('answers a usage error in JSON on standard output when --json was asked for, wherever the word stands, and still exits 2', async () => {
      const asked: [string, unknown][] = [];
      const { run } = await app(wholeApp(asked));
      // The same mistakes as above, said to a program: one line it can parse, and nothing on standard error to trip over.
      for (const argv of WRONG.filter((a) => !a.includes('--json'))) {
        const plain = await run(argv);
        // After a -- the word would be part of the task, so there it is only put in front.
        for (const withJson of argv.includes('--') ? [['--json', ...argv]] : [[...argv, '--json'], ['--json', ...argv]]) {
          const r = await run(withJson);
          expect(r.code, withJson.join(' ')).toBe(EXIT.usage);
          expect(r.err, withJson.join(' ')).toBe('');
          const said = oneJsonLine(r.out) as { error: string; message: string };
          expect(said.error, withJson.join(' ')).toBe('usage');
          // The same words as without the option, unless --json itself took the place of a value that was missing.
          if (said.message !== plain.err.trimEnd()) expect(said.message, withJson.join(' ')).toMatch(/needs a value\.$/);
          expect(said.message.length, withJson.join(' ')).toBeGreaterThan(8);
        }
      }
      // --json where a value should be: it is still the word that asks for JSON.
      const missing = await run(['look', '--app', '--json']);
      expect(missing).toMatchObject({ code: EXIT.usage, err: '' });
      expect(oneJsonLine(missing.out)).toEqual({ error: 'usage', message: '--app needs a value.' });
      expect(asked).toEqual([]);
    });

    it('takes --json after -- for a word of the task, not for the option', async () => {
      const { run } = await app(wholeApp());
      // Nothing before the -- asks for JSON, so the mistake is said in plain words.
      const r = await run(['status', '--colour', '--', '--json']);
      expect(r).toMatchObject({ code: EXIT.usage, out: '' });
      expect(r.err).toMatch(/^Unknown option --colour/);
    });

    it('answers a usage error found after the options were read in JSON too, as "usage"', async () => {
      const { run } = await app(wholeApp());
      const r = await run(['key', 'openai', 'sk-test-0123456789abcdef', '--json']);
      expect(r.code).toBe(EXIT.usage);
      expect(r.err).toBe('');
      const said = oneJsonLine(r.out) as { error: string; message: string };
      expect(said.error).toBe('usage');
      expect(said.message).not.toContain('sk-test-0123456789abcdef');
    });

    it('answers --version and --help in JSON when asked to, so standard output is never half JSON', async () => {
      const { run } = await app(wholeApp());
      const v = await run(['--version', '--json']);
      expect(v).toMatchObject({ code: EXIT.ok, err: '' });
      expect(oneJsonLine(v.out)).toEqual({ version: expect.stringMatching(/^\d+\.\d+\.\d+/) });
      const h = await run(['--help', '--json']);
      expect(h).toMatchObject({ code: EXIT.ok, err: '' });
      expect(oneJsonLine(h.out)).toEqual({ help: HELP });
      // Without the option they are as they were.
      expect((await run(['--help'])).out).toBe(HELP);
    });

    it('refuses a key pasted on the command line without repeating it', async () => {
      const asked: [string, unknown][] = [];
      const { run } = await app(wholeApp(asked));
      const r = await run(['key', 'openai', 'sk-test-0123456789abcdef']);
      expect(r.code).toBe(EXIT.usage);
      expect(r.out + r.err).not.toContain('sk-test');
      expect(r.err).toMatch(/read from the keyboard or a pipe/);
      expect(asked).toEqual([]);
    });

    it('says what to type when run has no words', async () => {
      const home = folder();
      expect(await bungee(['run'], { env: { BUNGEE_HOME: home } })).toEqual({ code: EXIT.usage, out: '', err: 'Say what Bungee should do, for example: bungee run "open Calculator"\n' });
    });

    it('exits 2 when a key is asked for and none is given', async () => {
      const asked: [string, unknown][] = [];
      const { run } = await app(wholeApp(asked));
      expect(await run(['key', 'openai'], { readSecret: async () => '\n' })).toEqual({ code: EXIT.usage, out: '', err: 'No key given.\n' });
      expect(asked).toEqual([]);
    });
  });

  describe('3: Bungee is not running', () => {
    it('exits 3 from every command that needs the app, and says to open it', async () => {
      const home = folder();
      let askedForKey = false;
      const io = {
        env: { BUNGEE_HOME: home },
        readSecret: async () => {
          askedForKey = true;
          return '';
        },
      };
      for (const argv of needTheApp(home)) {
        expect(await bungee(argv, io), argv.join(' ')).toEqual({ code: EXIT.notRunning, out: '', err: 'Bungee is not running. Open it first.\n' });
        const j = await bungee([...argv, '--json'], io);
        expect(j.code, `${argv.join(' ')} --json`).toBe(EXIT.notRunning);
        expect(j.err, `${argv.join(' ')} --json`).toBe('');
        expect(oneJsonLine(j.out), `${argv.join(' ')} --json`).toEqual({ error: 'not-running', message: 'Bungee is not running. Open it first.' });
      }
      // Nothing was asked for, and nothing was written.
      expect(askedForKey).toBe(false);
      expect(readdirSync(home)).toEqual([]);
    });

    it('exits 3 when Bungee has run here before and is closed now', async () => {
      const { home, run } = await app(wholeApp());
      await server!.close();
      server = null;
      for (const argv of [['run', 'open Calculator'], ['stop'], ['mode', 'drive'], ['snap-back'], ['quit']]) expect((await run(argv)).code, argv.join(' ')).toBe(EXIT.notRunning);
      // Something that is not Bungee sits where its socket would be.
      writeFileSync(controlEndpoint(home), '');
      expect(await run(['status'])).toEqual({ code: EXIT.notRunning, out: '', err: 'Bungee is not running. Open it first.\n' });
    });

    it('exits 3 and says to restart when Bungee does not take its token', async () => {
      const asked: [string, unknown][] = [];
      const { home, run } = await app(wholeApp(asked));
      writeFileSync(tokenPath(home), 'a-token-from-an-older-run\n', { mode: 0o600 });
      expect(await run(['status'])).toEqual({ code: EXIT.notRunning, out: '', err: 'Bungee refused the connection. Restart Bungee and try again.\n' });
      const j = await run(['stop', '--json']);
      expect(j.code).toBe(EXIT.notRunning);
      expect(oneJsonLine(j.out)).toEqual({ error: 'not-running', message: 'Bungee refused the connection. Restart Bungee and try again.' });
      expect(asked).toEqual([]);
    });

    it('exits 3 when Bungee closes in the middle of a call', async () => {
      const goes: ControlHandler = () => {
        setTimeout(() => void server?.close(), 20);
        return never();
      };
      const first = await app({ subscribe, run: goes });
      expect(await first.run(['run', 'open Calculator'])).toEqual({ code: EXIT.notRunning, out: '', err: 'Bungee closed the connection.\n' });
      const second = await app({ status: goes, 'snap-back': goes });
      const j = await second.run(['status', '--json']);
      expect(j.code).toBe(EXIT.notRunning);
      expect(j.err).toBe('');
      expect(oneJsonLine(j.out)).toEqual({ error: 'closed', message: 'Bungee closed the connection.' });
    });
  });

  describe('4: stopped or refused', () => {
    it('exits 4 when the task was stopped', async () => {
      const { run } = await app({ subscribe, run: () => ({ kind: 'model', result: { status: 'stopped', summary: 'Stopped after 2 steps.', steps: 2, elapsedMs: 900 } }) });
      expect(await run(['run', 'file the report'])).toEqual({ code: EXIT.stopped, out: 'Stopped after 2 steps.\n', err: '' });
    });

    it('exits 4 when Bungee refuses the task, and prints why', async () => {
      const { run } = await app({ subscribe, run: () => ({ kind: 'refused', message: 'Bungee is working on a task. Wait for it to finish, or stop it.' }) });
      expect(await run(['run', 'open Notes'])).toEqual({ code: EXIT.stopped, out: 'Bungee is working on a task. Wait for it to finish, or stop it.\n', err: '' });
    });

    it('exits 4 when Bungee refuses to snap back', async () => {
      const { run } = await app({ 'snap-back': () => ({ kind: 'refused', message: 'The screen is locked. Unlock it, then snap back.' }) });
      for (const argv of [['snap-back'], ['snap-back', 'step'], ['snap-back', 'to', '1']]) {
        expect(await run(argv), argv.join(' ')).toEqual({ code: EXIT.stopped, out: 'The screen is locked. Unlock it, then snap back.\n', err: '' });
      }
      const j = await run(['snap-back', '--json']);
      expect(j.code).toBe(EXIT.stopped);
      expect(oneJsonLine(j.out)).toEqual({ kind: 'refused', message: 'The screen is locked. Unlock it, then snap back.' });
    });

    it('exits 4 and removes nothing when uninstall is answered with n', async () => {
      const home = folder();
      const place = elsewhere(home);
      const program = join(home, 'apps', 'app', 'bungee');
      mkdirSync(join(home, 'apps', 'app'), { recursive: true });
      writeFileSync(program, '');
      let question = '';
      const r = await bungee(['uninstall'], { ...place, ask: async (q) => ((question = q), 'n') });
      expect(r.code).toBe(EXIT.stopped);
      expect(question).toContain(program);
      expect((await bungee(['uninstall', '--data'], { ...place, ask: async () => '' })).code).toBe(EXIT.stopped);
      expect(existsSync(program)).toBe(true);
    });

    it('exits 4 and saves nothing when a report is answered with n', async () => {
      const { home, run } = await app({ report: () => ({ text: '{"report": 1}\n' }) });
      const r = await run(['report', '--to', home, '--json'], { ask: async () => 'n' });
      expect(r.code).toBe(EXIT.stopped);
      expect(oneJsonLine(r.out)).toEqual({ error: 'declined', message: 'Nothing was saved.' });
      expect(readdirSync(home).filter((f) => f.startsWith('bungee-report-'))).toEqual([]);
    });
  });

  describe('5: needs the person', () => {
    it('prints the question Bungee has for the person, and exits 5', async () => {
      const { run } = await app({ subscribe, run: () => ({ kind: 'model', result: { status: 'needs-person', summary: 'There are two accounts.', question: 'Which account should it use?', steps: 2, elapsedMs: 900 } }) });
      expect(await run(['run', 'pay the bill'])).toEqual({ code: EXIT.needsPerson, out: 'There are two accounts.\nBungee asks: Which account should it use?\n', err: '' });
      expect((await run(['run', 'pay the bill', '--quiet'])).out).toBe('There are two accounts.\nBungee asks: Which account should it use?\n');
      const j = await run(['run', 'pay the bill', '--json']);
      expect(j.code).toBe(EXIT.needsPerson);
      expect(oneJsonLine(j.out)).toMatchObject({ result: { status: 'needs-person', question: 'Which account should it use?' } });
    });

    it('exits 5 when a snap back could not put everything back, from run too', async () => {
      const partly = { kind: 'snap-back', result: { ok: false, summary: 'Snapped back 0 steps.', steps: [{ step: 1, described: 'Clicked "Send"', result: 'cannot', reason: 'This can’t be undone.' }] } };
      const { run } = await app({ subscribe, run: () => partly, 'snap-back': () => partly });
      expect(await run(['run', 'snap back'])).toEqual({ code: EXIT.needsPerson, out: '– Clicked "Send": This can’t be undone.\nSnapped back 0 steps.\n', err: '' });
      expect((await run(['snap-back', 'step'])).code).toBe(EXIT.needsPerson);
    });

    it('exits 5 when nobody is here to say yes to removing Bungee, and removes nothing', async () => {
      const home = folder();
      const place = elsewhere(home);
      const program = join(home, 'apps', 'app', 'bungee');
      mkdirSync(join(home, 'apps', 'app'), { recursive: true });
      writeFileSync(program, '');
      expect(await bungee(['uninstall'], place)).toEqual({ code: EXIT.needsPerson, out: '', err: 'Nobody is here to say yes. Add --yes to remove it without a question.\n' });
      expect(existsSync(program)).toBe(true);
    });

    it('exits 5 when nobody is here to say yes to saving a report, in JSON too', async () => {
      const { home, run } = await app({ report: () => ({ text: '{"report": 1}\n' }) });
      const r = await run(['report', '--to', home, '--json']);
      expect(r.code).toBe(EXIT.needsPerson);
      expect(oneJsonLine(r.out)).toEqual({ error: 'needs-yes', message: 'Nobody is here to say yes. Add --yes to save it without a question.' });
      // It is still shown, where it does not spoil the JSON.
      expect(r.err).toBe('{"report": 1}\n');
      expect(readdirSync(home).filter((f) => f.startsWith('bungee-report-'))).toEqual([]);
    });

    it('exits 5 when Bungee is not installed and this copy of the command has no app to install', async () => {
      const home = folder();
      const place = elsewhere(home);
      const r = await bungee([], place);
      expect(r.code).toBe(EXIT.needsPerson);
      expect(r.out).toBe('');
      expect(r.err).toMatch(/npx bungee-irci/);
      for (const argv of [['--json'], ['install', '--json', '--yes']]) {
        const j = await bungee(argv, place);
        expect(j.code, argv.join(' ')).toBe(EXIT.needsPerson);
        expect(j.err, argv.join(' ')).toBe('');
        expect(oneJsonLine(j.out), argv.join(' ')).toMatchObject({ error: 'no-release' });
      }
      expect(readdirSync(home)).toEqual([]);
    });
  });
});

describe('what a script reads', () => {
  it('prints exactly one line of JSON and nothing on standard error for every command with --json', async () => {
    const asked: [string, unknown][] = [];
    const { run } = await app(wholeApp(asked));
    for (const c of COMMANDS) {
      const r = await run([...c.argv, '--json']);
      expect(r.code, c.argv.join(' ')).toBe(EXIT.ok);
      expect(r.err, c.argv.join(' ')).toBe('');
      expect(oneJsonLine(r.out), c.argv.join(' ')).toEqual(c.json);
      expect(asked.at(-1), c.argv.join(' ')).toEqual(c.asks);
      // The option reads the same before the command.
      expect((await run(['--json', ...c.argv])).out, c.argv.join(' ')).toBe(r.out);
    }
  });

  it('does not let a carriage return in an app’s words write over what Bungee printed before it', async () => {
    // "Clicked "Cancel<CR>Clicked "Delete all"" would show as a click on Delete all, with Cancel written over.
    const { run } = await app({
      subscribe,
      run: (_p, ctx) => {
        ctx.send({ ev: 'engine', e: { type: 'step', described: 'Clicked "Cancel\rClicked "Delete all"', status: 'done' } });
        return { kind: 'model', result: { status: 'done', summary: 'Kept everything.\rDeleted everything.', steps: 1, elapsedMs: 5 } };
      },
    });
    const r = await run(['run', 'cancel it']);
    expect(r.code).toBe(EXIT.ok);
    expect(r.out + r.err).not.toContain('\r');
    // Nothing is lost: both halves are there to read, one after the other.
    expect(r.out).toBe('Kept everything.Deleted everything.\n');
    expect(r.err).toContain('Clicked "CancelClicked "Delete all"');
  });

  it('takes out the characters that turn the reading direction round, and leaves right-to-left writing as it is', () => {
    // With an override a line can show "…exe.txt" for a name that ends in "txt.exe".
    expect(forTerminal('report\u202Etxt.exe')).toBe('reporttxt.exe');
    expect(forTerminal('a\u2066b\u2067c\u2068d\u2069e\u202Af\u202Bg\u202Ch\u202Di')).toBe('abcdefghi');
    expect(forTerminal('שלום עולם, مرحبا')).toBe('שלום עולם, مرحبا');
  });

  it('keeps what really went wrong beside the plain words in JSON, when an answer could not be read', async () => {
    const { run } = await app({ ...wholeApp(), status: () => null });
    const r = await run(['status', '--json']);
    expect(r.code).toBe(EXIT.failed);
    const said = oneJsonLine(r.out) as { error: string; message: string; cause?: string };
    expect(said.error).toBe('failed');
    expect(said.message).toMatch(/^Bungee gave an answer this command does not understand\./);
    expect(said.cause).toMatch(/null|undefined|properties/);
    // In plain words it is one line, with nothing from the runtime in it.
    const plainly = await run(['status']);
    expect(plainly.err).toMatch(/^Bungee gave an answer this command does not understand\.[^\n]+\n$/);
    expect(plainly.err).not.toMatch(/Cannot read|TypeError/);
  });

  it('hands a --timeout for the model test on to the test itself, and none when none was given', async () => {
    const asked: [string, unknown][] = [];
    const { run } = await app(wholeApp(asked));
    await run(['model', 'test', '--timeout', '300']);
    await run(['model', 'test']);
    expect(asked).toEqual([
      ['model-test', { timeoutMs: 300_000 }],
      ['model-test', {}],
    ]);
  });

  it('never waits no time at all, however small the number', () => {
    expect(parseArgs(['status', '--timeout', '0.0004']).timeoutMs).toBe(1);
    expect(parseArgs(['status', '--timeout', '0.001']).timeoutMs).toBe(1);
    expect(parseArgs(['status', '--timeout', '2']).timeoutMs).toBe(2000);
  });

  it('keeps line breaks, tabs and every letter of every alphabet, and its own progress bar’s return to the start of the line', () => {
    expect(forTerminal('öffne 日本語 🧮\tx\ny\n')).toBe('öffne 日本語 🧮\tx\ny\n');
    expect(forTerminal('a\r\nb\r\n')).toBe('a\nb\n');
    expect(forTerminal('\r[####    ] 50%')).toBe('\r[####    ] 50%');
    expect(forTerminal('\r[####\r] 50%\u001b[2J\u0007\u009b31m')).toBe('\r[####] 50%[2J31m');
  });

  it('answers show and hide with a line of JSON as well, like stop and quit', async () => {
    // A script that reads the answer of every command gets an empty string from these two.
    const { run } = await app(wholeApp());
    for (const verb of ['show', 'hide']) {
      const r = await run([verb, '--json']);
      expect(r.code, verb).toBe(EXIT.ok);
      expect(typeof oneJsonLine(r.out), verb).toBe('object');
    }
  });

  it('answers uninstall in JSON when it is declined, and when nobody is here to say yes', async () => {
    const home = folder();
    const place = elsewhere(home);
    expect(oneJsonLine((await bungee(['uninstall', '--json'], place)).out)).toEqual({ removed: [] });
    mkdirSync(join(home, 'apps', 'app'), { recursive: true });
    writeFileSync(join(home, 'apps', 'app', 'bungee'), '');
    // A declined report and a declined model download both answer {"error":"declined",…}; so should this.
    const declined = await bungee(['uninstall', '--json'], { ...place, ask: async () => 'n' });
    expect(declined.code).toBe(EXIT.stopped);
    expect(typeof oneJsonLine(declined.out)).toBe('object');
    const nobody = await bungee(['uninstall', '--json'], place);
    expect(nobody.code).toBe(EXIT.needsPerson);
    expect(typeof oneJsonLine(nobody.out)).toBe('object');
  });

  it('prints only the result with --quiet, and nothing on standard error', async () => {
    const { run } = await app(wholeApp());
    for (const c of COMMANDS) {
      expect(await run([...c.argv, '--quiet']), c.argv.join(' ')).toEqual({ code: EXIT.ok, out: c.quietly ?? c.says, err: '' });
    }
    expect(await run(['-q', 'status'])).toEqual({ code: EXIT.ok, out: COMMANDS[0]!.says, err: '' });
  });

  /** A task that tells of its steps as it goes, to this caller whether or not it asked to hear them. */
  function chatty(subscribed: string[] = []): Record<string, ControlHandler> {
    return {
      subscribe: (_p, ctx) => {
        subscribed.push('subscribe');
        ctx.subscribe();
        return true;
      },
      run: (_p, ctx) => {
        ctx.send({ ev: 'engine', e: { type: 'thought', text: 'The button is at the bottom.' } });
        ctx.send({ ev: 'engine', e: { type: 'step', described: 'Clicked "Save"', status: 'done' } });
        ctx.send({ ev: 'engine', e: { type: 'step', described: 'Typed "hello"', status: 'failed', reason: 'The field is read-only.' } });
        ctx.send({ ev: 'engine', e: { type: 'note', text: 'Trying another way.' } });
        ctx.send({ ev: 'engine', e: { type: 'asking' } });
        // Not for the terminal: a state the bar shows, and another command's news.
        ctx.send({ ev: 'engine', e: { type: 'state', state: 'acting' } });
        ctx.send({ ev: 'selftest', n: 1, of: 10, asked: 'Archive the order.' });
        return DONE;
      },
      selftest: (_p, ctx) => {
        ctx.send({ ev: 'selftest', n: 1, of: 10, asked: 'Archive the order.' });
        ctx.send({ ev: 'selftest', n: 1, of: 10, asked: 'Archive the order.', done: { ok: true, why: '', ms: 1200 } });
        return SELFTEST;
      },
    };
  }

  it('tells of each step on standard error as it happens, and keeps standard output for the result', async () => {
    const { run } = await app(chatty());
    const r = await run(['run', 'save the file']);
    expect(r.code).toBe(EXIT.ok);
    expect(r.out).toBe('Opened Calculator.\n');
    expect(r.err).toBe('  → The button is at the bottom.\n· Clicked "Save"\n! Typed "hello" (The field is read-only.)\n  Trying another way.\n? Waiting for your answer in Bungee’s window\n');
  });

  it('tells of no steps with --json or --quiet, and does not even ask to hear them', async () => {
    const subscribed: string[] = [];
    const { run } = await app(chatty(subscribed));
    const j = await run(['run', 'save the file', '--json']);
    expect(j.err).toBe('');
    expect(oneJsonLine(j.out)).toEqual(DONE);
    expect(oneJsonLine((await run(['run', 'save the file', '--json', '--quiet'])).out)).toEqual(DONE);
    expect(await run(['run', 'save the file', '--quiet'])).toEqual({ code: EXIT.ok, out: 'Opened Calculator.\n', err: '' });
    const s = await run(['selftest', '--json']);
    expect(s.err).toBe('');
    expect(oneJsonLine(s.out)).toEqual(SELFTEST);
    expect(await run(['selftest', '--quiet'])).toEqual({ code: EXIT.ok, out: `${SELFTEST.text}\n`, err: '' });
    expect(subscribed).toEqual([]);
  });

  it('keeps a summary with new lines, quotes, other alphabets and control characters as one line of valid JSON', async () => {
    const summary = 'Line one\nLine "two"\r\n\ttab \\ back — ✓ 日本語 🧗 \u2028 \u0000 \u0007 ' + ESC + '[31mred' + ESC + '[0m {"not":"json"} \ud83d';
    const question = 'Which “one”?\n\nThe \'first\' or the "second"?';
    const { run } = await app({ subscribe, run: () => ({ kind: 'model', result: { status: 'needs-person', summary, question, steps: 1, elapsedMs: 5 } }) });
    const j = await run(['run', 'read it', '--json']);
    expect(j.code).toBe(EXIT.needsPerson);
    expect(j.err).toBe('');
    expect(oneJsonLine(j.out)).toEqual({ kind: 'model', result: { status: 'needs-person', summary, question, steps: 1, elapsedMs: 5 } });
    // Read by a person, the words are the same and the question follows them.
    const said = (await run(['run', 'read it', '--quiet'])).out;
    expect(said).toContain('Line one\nLine "two"');
    expect(said).toContain('— ✓ 日本語 🧗');
    expect(said.endsWith(`\nBungee asks: ${question}\n`)).toBe(true);
  });

  it('keeps a step’s or a look’s odd text as valid JSON too', async () => {
    const odd = 'button "Say \\"hi\\""\n\tfield \u2029 «naïve» \u0001';
    const { run } = await app({ look: () => ({ text: odd }), timeline: () => ({ request: odd, canSnapBack: false, steps: [{ step: 1, label: odd, mark: 'can', why: odd, back: null }] }) });
    expect(oneJsonLine((await run(['look', '--json'])).out)).toEqual({ text: odd });
    expect(oneJsonLine((await run(['steps', '--json'])).out)).toMatchObject({ request: odd, steps: [{ label: odd, why: odd }] });
  });

  it('takes --json after -- as a word of the task, not as the option', async () => {
    const asked: [string, unknown][] = [];
    const { run } = await app(wholeApp(asked));
    expect(await run(['run', '--', 'type', '--json', '--preview'])).toEqual({ code: EXIT.ok, out: 'Opened Calculator.\n', err: '' });
    expect(asked).toEqual([['run', { text: 'type --json --preview', preview: false }]]);
  });

  it('sends the task to the app exactly as typed, in any alphabet', async () => {
    const asked: [string, unknown][] = [];
    const { run } = await app(wholeApp(asked));
    expect((await run(['run', 'öffne', 'den Rechner', '🧮', 'and type “12 × 7”', "it's", '日本語'])).code).toBe(EXIT.ok);
    expect(asked).toEqual([['run', { text: 'öffne den Rechner 🧮 and type “12 × 7” it\'s 日本語', preview: false }]]);
  });

  it('puts no colour or cursor codes in anything it prints, the help included', async () => {
    const { home, run } = await app({ ...wholeApp(), ...chatty(), report: () => ({ text: '{"report": 1}\n' }) });
    let all = HELP;
    for (const argv of [...needTheApp(home), ['--help'], ['--version'], ['fly'], ['run']]) {
      const r = await run(argv, { readSecret: async () => 'sk-test-0123456789abcdef', probes: quietDoctor });
      all += r.out + r.err;
    }
    all += (await run(['doctor'], { probes: quietDoctor })).out;
    await server!.close();
    server = null;
    all += (await run(['status'])).err;
    expect(all).not.toContain(ESC);
    expect(all).not.toContain('\r');
    expect(all.length).toBeGreaterThan(HELP.length + 500);
  });

  it('does not pass an escape sequence in an app’s or a model’s words on to the terminal', async () => {
    // A page can name a button anything, and a terminal obeys what follows an escape character: it
    // can retitle the window, clear the screen, or on some terminals fill the clipboard.
    const escape = `${ESC}]0;not Bungee\u0007${ESC}[2J`;
    const { run } = await app({
      subscribe,
      run: (_p, ctx) => {
        ctx.send({ ev: 'engine', e: { type: 'step', described: `Clicked "${escape}Save"`, status: 'done' } });
        return { kind: 'model', result: { status: 'done', summary: `Saved ${escape}the file.`, steps: 1, elapsedMs: 5 } };
      },
    });
    const r = await run(['run', 'save the file']);
    expect(r.code).toBe(EXIT.ok);
    expect(r.out).toContain('Saved');
    expect(r.err).toContain('Clicked');
    expect(r.out + r.err).not.toContain(ESC);
  });
});

describe('reports, shown before they are saved', () => {
  const saved = (dir: string) => readdirSync(dir).filter((f) => f.startsWith('bungee-report-'));

  it('saves without printing the report with --quiet and --yes, and with --json and --yes', async () => {
    const { home, run } = await app({ report: () => ({ text: '{"report": 1}\n' }) });
    const q = await run(['report', '--to', home, '--yes', '--quiet']);
    const first = saved(home);
    expect(first).toHaveLength(1);
    expect(q).toEqual({ code: EXIT.ok, out: `Saved as ${join(home, first[0]!)}\n`, err: '' });
    const j = await run(['report', '--to', home, '--yes', '--json']);
    const second = saved(home).filter((f) => !first.includes(f));
    expect(second).toHaveLength(1);
    expect(j.code).toBe(EXIT.ok);
    expect(j.err).toBe('');
    expect(oneJsonLine(j.out)).toEqual({ saved: join(home, second[0]!) });
  });

  it('still shows the whole report before the question with --quiet or --json, since a yes needs to have seen it', async () => {
    const { home } = await app({ report: () => ({ text: '{"report": 1}\n' }) });
    let out = '';
    let err = '';
    let shownWhenAsked = '';
    const report = (how: string) =>
      main(['report', '--to', home, how], {
        out: (s) => (out += s),
        err: (s) => (err += s),
        env: { BUNGEE_HOME: home },
        version: '9.9.9',
        ask: async () => {
          shownWhenAsked = out + err;
          return 'y';
        },
      });
    expect(await report('--quiet')).toBe(EXIT.ok);
    expect(shownWhenAsked).toBe('{"report": 1}\n');
    expect(out).toBe(`{"report": 1}\nSaved as ${join(home, saved(home)[0]!)}\n`);
    expect(err).toBe('');
    out = '';
    shownWhenAsked = '';
    expect(await report('--json')).toBe(EXIT.ok);
    // On standard error, where it does not spoil the JSON.
    expect(shownWhenAsked).toBe('{"report": 1}\n');
    expect(err).toBe('{"report": 1}\n');
    expect(oneJsonLine(out)).toHaveProperty('saved');
    expect(saved(home)).toHaveLength(2);
  });

  it('says there is nothing to report in JSON as well', async () => {
    const { home, run } = await app({ report: () => null });
    const j = await run(['report', '--to', home, '--yes', '--json']);
    expect(j.code).toBe(EXIT.failed);
    expect(j.err).toBe('');
    expect(oneJsonLine(j.out)).toEqual({ error: 'no-task', message: 'Bungee has not done a task yet, so there is nothing to report.' });
  });
});

describe('commands that work without the app, read by a script', () => {
  it('prints one line of JSON for the doctor, the agents and the local models', async () => {
    const home = folder();
    const env = { BUNGEE_HOME: join(home, 'data'), PATH: '' };
    const has = new Set<string>();
    const codex: AgentRun = async (cmd, args) => {
      if (cmd !== 'codex') return null;
      if (args[1] === 'get') return has.has(cmd) ? { ok: true, said: 'bungee' } : { ok: false, said: 'No MCP server named "bungee".' };
      if (args[1] === 'remove') {
        has.delete(cmd);
        return { ok: true, said: 'Removed' };
      }
      has.add(cmd);
      return { ok: true, said: 'Added' };
    };
    const io = { env, agents: { run: codex, home, apps: [join(home, 'Applications')] }, probes: quietDoctor };
    // Nothing answers where a local model server would be.
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    const ok: [string[], unknown][] = [
      [['doctor'], { version: '9.9.9' }],
      [['connect'], { agents: [{ agent: 'claude-code' }, { agent: 'codex', found: true, connected: false }, { agent: 'antigravity' }] }],
      [['connect', 'codex', '--preview'], { agent: 'codex' }],
      [['connect', 'codex'], { agent: 'codex', connected: true }],
      [['disconnect', 'codex', '--preview'], { agent: 'codex', wouldDisconnect: true }],
      [['disconnect', 'codex'], { agent: 'codex', connected: false, was: true }],
      [['models'], { servers: [] }],
      [['models', 'list'], { servers: [] }],
    ];
    for (const [argv, answer] of ok) {
      const r = await bungee([...argv, '--json'], io);
      expect(r.code, argv.join(' ')).toBe(EXIT.ok);
      expect(r.err, argv.join(' ')).toBe('');
      expect(oneJsonLine(r.out), argv.join(' ')).toMatchObject(answer as object);
    }
    // An agent that is not on this computer: the lines to add by hand, as JSON.
    const missing = await bungee(['connect', 'claude-code', '--json'], io);
    expect(missing.code).toBe(EXIT.needsPerson);
    expect(missing.err).toBe('');
    expect(oneJsonLine(missing.out)).toMatchObject({ error: 'not-found' });
    expect((await bungee(['models'], io)).out).toMatch(/^No local model server is running here\./);
  });

  it('serves MCP on the streams it is given, and writes nothing of its own on standard output', async () => {
    const home = folder();
    const serve = async (argv: string[], lines: unknown[]) => {
      const input = new PassThrough();
      const output = new PassThrough();
      input.end(lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
      const r = await bungee(argv, { env: { BUNGEE_HOME: join(home, 'data') }, stdio: { input, output }, launcher: elsewhere(home).launcher });
      output.end();
      let served = '';
      for await (const chunk of output) served += String(chunk);
      return { ...r, answers: served.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) };
    };
    const hello = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'a test', version: '1' } } };
    const r = await serve(['mcp'], [hello, { jsonrpc: '2.0', id: 2, method: 'ping' }, { jsonrpc: '2.0', id: 3, method: 'tools/list' }]);
    expect(r.code).toBe(EXIT.ok);
    expect(r.out).toBe('');
    expect(r.err).toBe('');
    expect(r.answers).toMatchObject([{ id: 1, result: { serverInfo: { name: 'bungee', version: '9.9.9' } } }, { id: 2, result: {} }, { id: 3 }]);
    const tools = (r.answers[2]!.result as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(tools.length).toBeGreaterThan(0);
    // An agent Bungee started for one job gets that job's tools, not the same list.
    const job = await serve(['mcp', '--job', 'job-7', '--json', '--quiet'], [hello, { jsonrpc: '2.0', id: 3, method: 'tools/list' }]);
    expect(job.code).toBe(EXIT.ok);
    expect(job.out).toBe('');
    expect((job.answers[1]!.result as { tools: { name: string }[] }).tools.map((t) => t.name)).not.toEqual(tools);
    expect(existsSync(join(home, 'data'))).toBe(false);
  });
});

describe('--preview, on a command that changes things', () => {
  it('does not snap back for real when the person asked only for a preview', async () => {
    const asked: [string, unknown][] = [];
    const { run } = await app(wholeApp(asked));
    for (const argv of [['snap-back', '--preview'], ['snap-back', 'step', '--preview'], ['snap-back', 'to', '1', '--preview']]) await run(argv);
    // Saying it is wrong usage would do, and so would a real preview. Going ahead as if the word were not there does not.
    expect(asked.filter(([m, p]) => m === 'snap-back' && (p as { preview?: unknown }).preview !== true)).toEqual([]);
  });

  it('does not remove Bungee when the person asked only for a preview', async () => {
    const home = folder();
    const program = join(home, 'apps', 'app', 'bungee');
    mkdirSync(join(home, 'apps', 'app'), { recursive: true });
    writeFileSync(program, '');
    await bungee(['uninstall', '--yes', '--preview'], elsewhere(home));
    expect(existsSync(program)).toBe(true);
  });
});

describe('--timeout', () => {
  it('waits as long as it was told for a slow answer', async () => {
    const { run } = await app({ status: () => new Promise((r) => setTimeout(() => r(STATUS), 300)) });
    expect((await run(['status', '--timeout', '5'])).code).toBe(EXIT.ok);
    expect((await run(['status', '--timeout', '0.1'])).code).toBe(EXIT.failed);
  });

  it('applies to the model check as it does to every other command', async () => {
    // The check is slow, so it waits long when no number is given. A number the person gives still wins.
    const { run } = await app({ 'model-test': never });
    let timer: NodeJS.Timeout | undefined;
    const tooLong = new Promise<string>((r) => {
      timer = setTimeout(() => r('still waiting after 3 s'), 3000);
    });
    const ended = await Promise.race([run(['model', 'test', '--timeout', '0.2']).then((r) => r.code), tooLong]);
    clearTimeout(timer);
    expect(ended).toBe(EXIT.failed);
  });

  it('never gives up sooner because the number is larger', async () => {
    // Node cannot count past about 24.8 days: a longer timer goes off after one millisecond.
    const { run } = await app({ status: () => new Promise((r) => setTimeout(() => r(STATUS), 100)) });
    expect((await run(['status', '--timeout', '2000000'])).code).toBe(EXIT.ok);
    expect((await run(['status', '--timeout', '99999999'])).code).toBe(EXIT.ok);
  });
});

describe('the command as a real process', () => {
  let tools = '';
  let program = '';

  beforeAll(async () => {
    tools = mkdtempSync(join(tmpdir(), 'bungee-exit-bin-'));
    program = join(tools, 'bungee.cjs');
    await build({
      entryPoints: [join(__dirname, '..', 'src', 'bin.ts')],
      outfile: program,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      logLevel: 'silent',
      define: { BUNGEE_VERSION: JSON.stringify('9.9.9'), 'process.env.BUNGEE_BUILD': JSON.stringify('dev') },
    });
  });

  afterAll(() => {
    if (tools) rmSync(tools, { recursive: true, force: true });
  });

  /** Starts the command with nothing of this computer in its environment but the temp folder. */
  function start(argv: string[], home: string, typed?: string): Promise<Ran> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [program, ...argv], { env: { BUNGEE_HOME: home }, stdio: [typed === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout!.setEncoding('utf8').on('data', (s: string) => (out += s));
      child.stderr!.setEncoding('utf8').on('data', (s: string) => (err += s));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code: code ?? -1, out, err }));
      if (typed !== undefined) child.stdin!.end(typed);
    });
  }

  it('ends with each documented exit code', async () => {
    const { home } = await app({ subscribe, run: endsAsAsked });
    const closed = folder();
    const [version, usage, notRunning, ...tasks] = await Promise.all([start(['--version'], closed), start(['fly'], closed), start(['status'], closed), ...STATUSES.map((s) => start(['run', s], home))]);
    expect(version).toEqual({ code: 0, out: '9.9.9\n', err: '' });
    expect(usage).toEqual({ code: 2, out: '', err: 'Unknown command fly. Try bungee --help.\n' });
    expect(notRunning).toEqual({ code: 3, out: '', err: 'Bungee is not running. Open it first.\n' });
    STATUSES.forEach((status, i) => expect(tasks[i], status).toEqual({ code: CODE_FOR[status], out: `It ended ${status}.\n`, err: '' }));
    expect(new Set(tasks.map((t) => t.code))).toEqual(new Set([0, 1, 4, 5]));
    expect(readdirSync(closed)).toEqual([]);
  });

  it('writes one line of JSON to standard output and nothing to standard error, with Bungee running or not', async () => {
    const { home } = await app({
      subscribe,
      run: (_p, ctx) => {
        ctx.send({ ev: 'engine', e: { type: 'step', described: 'Clicked "Save"', status: 'done' } });
        return DONE;
      },
    });
    const [done, quiet, plain, closed] = await Promise.all([start(['run', 'save it', '--json'], home), start(['run', 'save it', '--quiet'], home), start(['run', 'save it'], home), start(['run', 'save it', '--json'], folder())]);
    expect(done.code).toBe(0);
    expect(done.err).toBe('');
    expect(oneJsonLine(done.out)).toEqual(DONE);
    expect(quiet).toEqual({ code: 0, out: 'Opened Calculator.\n', err: '' });
    expect(plain).toEqual({ code: 0, out: 'Opened Calculator.\n', err: '· Clicked "Save"\n' });
    expect(closed.code).toBe(3);
    expect(closed.err).toBe('');
    expect(oneJsonLine(closed.out)).toEqual({ error: 'not-running', message: 'Bungee is not running. Open it first.' });
  });

  it('reads a key from a pipe, and takes an empty pipe as no key', async () => {
    const asked: unknown[] = [];
    const { home } = await app({
      key: (p) => {
        asked.push(p);
        return { message: 'Key saved.' };
      },
    });
    const saved = await start(['key', 'openai'], home, 'sk-test-0123456789abcdef\n');
    expect(saved).toEqual({ code: 0, out: 'Key saved.\n', err: '' });
    expect(asked).toEqual([{ kind: 'openai', key: 'sk-test-0123456789abcdef', session: false }]);
    expect(await start(['key', 'openai'], home, '')).toEqual({ code: 2, out: '', err: 'No key given.\n' });
    expect(asked).toHaveLength(1);
  });
});
