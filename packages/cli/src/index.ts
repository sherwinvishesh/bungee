// The bungee command. It talks to a running Bungee over the local control
// channel (a user-only socket with a token) and never approves anything.

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { release as osRelease } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { AGENT_IDS, AGENT_NAMES, AgentError, agentPlace, agentState, connectAgent, connectPlan, disconnectAgent, keepDoor, serveCommand, type AgentPlace, type Self } from '@bungee/agents';
import { appDataDir, ControlClient, ControlError, controlEndpoint, doctor, doctorText, leaveSetupMark, probeLmStudio, probeOllama, readToken, saveReport, tokenPath, type AppName, type DoctorProbes } from '@bungee/core';
import { serveMcp, Unreachable } from '@bungee/mcp';
import { EXIT, exitForStatus, HELP, parseArgs, UsageError, type Command, type Parsed } from './args';
import { nodeProbes } from './doctor';
import { modelNameOk, pullOllama, PullError } from './models';
import { addToMenu, ASK_RECORD, clearPrivacy, exec, findApp, FROM_SOURCE, install, LauncherError, openApp, osWords, isMainCopy, ownsPrivacy, partsBeside, partsFor, progressBar, realArch, reasonOf, releaseLocation, removeApp, removeFromMenu, sizeWords, type Exec, type Place } from './launcher';

export * from './args';

export interface Io {
  out(s: string): void;
  err(s: string): void;
  env: NodeJS.ProcessEnv;
  version: string;
  /** Reads a secret from the keyboard without showing it, or from a pipe. */
  readSecret?(prompt: string): Promise<string>;
  /** Stand-ins for the doctor's look at this computer, for tests. */
  probes?: DoctorProbes;
  /** Standard input and output, for bungee mcp. */
  stdio?: { input: Readable; output: Writable };
  /** Asks the person a yes-or-no question in the terminal. Absent when nobody can answer. */
  ask?(question: string): Promise<string>;
  /** The file this command was started from, as it was called. */
  self?: string | undefined;
  /** Stand-ins for the coding agents on this computer, for tests. */
  agents?: AgentPlace;
  /** Whether standard error is a terminal, for the progress bar. */
  tty?: boolean;
  /** Stand-ins for tests: where this is, how commands run, how the app opens. */
  launcher?: { place?: Place; fetch?: typeof fetch; run?: Exec; parts?: string | null; open?(app: string): void; clearPrivacy?(app: string): Promise<boolean> };
}

type Outcome =
  | { kind: 'instant' | 'model'; result: { status: string; summary: string; question?: string; steps: number; elapsedMs: number; refused?: string } }
  | { kind: 'snap-back'; result: SnapBackAnswer }
  | { kind: 'steered' }
  | { kind: 'carried-on' }
  | { kind: 'stopped' }
  | { kind: 'refused'; message: string };

interface SnapBackAnswer {
  ok: boolean;
  summary: string;
  steps: { step: number; described: string; result: string; reason: string }[];
}

interface StepsAnswer {
  request: string;
  canSnapBack: boolean;
  steps: { step: number; label: string; mark: string; why: string | null; back: { result: string; reason: string | null } | null }[];
}

const MARK_WORDS: Record<string, string> = { can: 'can snap back', cannot: 'can’t be undone', 'may-not': 'may not snap back' };
const BACK_OK = new Set(['reversed', 'already', 'nothing']);

async function connect(p: Parsed, io: Io, client: 'cli' | 'mcp' = 'cli'): Promise<ControlClient> {
  const names: AppName[] = p.dev || io.env.BUNGEE_DEV === '1' ? ['Bungee Dev'] : ['Bungee', 'Bungee Dev'];
  let last: unknown = null;
  for (const name of names) {
    const dir = appDataDir(name, io.env);
    if (!existsSync(tokenPath(dir))) continue;
    try {
      return await ControlClient.connect({ endpoint: controlEndpoint(dir), token: readToken(tokenPath(dir)), client, timeoutMs: p.timeoutMs ?? 15_000 });
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof ControlError ? last : new ControlError('closed', 'Bungee is not running.');
}

/**
 * What may go to a terminal: letters, line breaks and tabs. A page can name a button anything, and a
 * terminal obeys what follows an escape character: it can retitle the window, clear the screen, or on
 * some terminals fill the clipboard. A carriage return sends the cursor back to the start of the line,
 * so words after it would be written over the words before it; only Bungee's own progress bar uses
 * one, and always as the first character it writes. JSON is already safe: it writes such characters
 * as \u escapes.
 */
export function forTerminal(s: string): string {
  const lead = s.startsWith('\r') ? '\r' : '';
  // The last two ranges turn the reading direction round: with them a line can show its words in another order than they have.
  // eslint-disable-next-line no-control-regex -- these are the characters taken out
  return lead + s.slice(lead.length).replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '');
}

function print(p: Parsed, io: Io, value: unknown, text: string): void {
  if (p.json) io.out(`${JSON.stringify(value)}\n`);
  else if (text) io.out(`${text}\n`);
}

function describeEvent(e: Record<string, unknown>): string | null {
  if (e.type === 'step' && typeof e.described === 'string') {
    const ok = e.status === 'done' || e.status === 'previewed';
    return `${ok ? '·' : '!'} ${e.described}${!ok && typeof e.reason === 'string' ? ` (${e.reason})` : ''}`;
  }
  if (e.type === 'note' && typeof e.text === 'string') return `  ${e.text}`;
  if (e.type === 'thought' && typeof e.text === 'string') return `  → ${e.text}`;
  if (e.type === 'asking') return '? Waiting for your answer in Bungee’s window';
  return null;
}

interface SelftestEvent {
  n: number;
  of: number;
  asked: string;
  done?: { ok: boolean; why: string; ms: number };
}

function selftestLine(e: SelftestEvent): string {
  if (!e.done) return `${e.n} of ${e.of}  ${e.asked}`;
  return `   ${e.done.ok ? '✓' : '✗'} ${e.done.ok ? 'Done' : e.done.why} (${Math.max(1, Math.round(e.done.ms / 1000))} s)`;
}

/** One line per step, newest first: ✓ put back, – could not be undone or may not have been, ✗ failed or left. */
function printSnapBack(p: Parsed, io: Io, r: SnapBackAnswer, raw: unknown): number {
  const lines = r.steps.map((s) => `${BACK_OK.has(s.result) ? '✓' : s.result === 'cannot' || s.result === 'may-not' ? '–' : '✗'} ${s.described}: ${s.reason}`);
  print(p, io, raw, [...lines, r.summary].join('\n'));
  return r.ok ? EXIT.ok : EXIT.needsPerson;
}

async function runCommand(c: Command, p: Parsed, io: Io, client: ControlClient): Promise<number> {
  switch (c.cmd) {
    case 'run': {
      if (!p.json && !p.quiet) {
        await client.call('subscribe');
        client.onEvent((ev) => {
          const e = ev.e as Record<string, unknown> | undefined;
          const line = ev.ev === 'engine' && e ? describeEvent(e) : null;
          if (line) io.err(`${line}\n`);
        });
      }
      const o = await client.call<Outcome>('run', { text: c.task, preview: c.preview, ...(c.app ? { app: c.app } : {}) }, p.timeoutMs ?? 31 * 60_000);
      if (o.kind === 'refused') {
        print(p, io, o, o.message);
        return EXIT.stopped;
      }
      if (o.kind === 'steered') {
        print(p, io, o, 'Bungee was already working, so it took this as a change of course.');
        return EXIT.ok;
      }
      if (o.kind === 'carried-on') {
        print(p, io, o, 'Carrying on.');
        return EXIT.ok;
      }
      if (o.kind === 'stopped') {
        print(p, io, o, 'Stopped.');
        return EXIT.ok;
      }
      if (o.kind === 'snap-back') return printSnapBack(p, io, o.result, o);
      const r = o.result;
      print(p, io, o, [r.summary, r.question ? `Bungee asks: ${r.question}` : ''].filter(Boolean).join('\n'));
      // The person said no to a step, or Bungee's rules forbid it: "refused", whatever else was done.
      return r.refused ? EXIT.stopped : exitForStatus(r.status);
    }
    case 'steps': {
      const t = await client.call<StepsAnswer | null>('timeline');
      if (!t) {
        print(p, io, null, 'Bungee has not done anything yet.');
        return EXIT.ok;
      }
      const lines = t.steps.map((s) => {
        const back = s.back ? `  → ${BACK_OK.has(s.back.result) ? 'put back' : s.back.result}${s.back.reason ? `: ${s.back.reason}` : ''}` : '';
        return `${String(s.step).padStart(3)}  ${s.label}  [${MARK_WORDS[s.mark] ?? s.mark}]${back}`;
      });
      print(p, io, t, [`Last task: ${t.request}`, ...(lines.length ? lines : ['  (it changed nothing)']), t.canSnapBack ? 'bungee snap-back puts it back.' : 'Nothing left to put back.'].join('\n'));
      return EXIT.ok;
    }
    case 'report':
      return report(c, p, io, client);
    case 'snap-back': {
      const o = await client.call<Outcome>('snap-back', c.how === 'to' ? { how: 'to', step: c.step } : { how: c.how }, p.timeoutMs ?? 5 * 60_000);
      if (o.kind === 'refused') {
        print(p, io, o, o.message);
        return EXIT.stopped;
      }
      if (o.kind !== 'snap-back') {
        print(p, io, o, 'Unexpected answer from Bungee.');
        return EXIT.failed;
      }
      return printSnapBack(p, io, o.result, o);
    }
    case 'stop':
      await client.call('stop');
      print(p, io, { stopped: true }, 'Stopped.');
      return EXIT.ok;
    case 'status': {
      const s = await client.call<Record<string, unknown>>('status');
      const helper = s.helper as { version?: string } | null;
      print(p, io, s, [`${String(s.app)} ${String(s.version)}: ${s.busy ? `working (${String(s.state)})` : 'ready'}`, `Mode: ${String(s.mode)}`, helper ? `Helper ${helper.version ?? ''} running` : `Helper not running${s.problem ? `: ${String(s.problem)}` : ''}`].join('\n'));
      return EXIT.ok;
    }
    case 'permissions': {
      const s = await client.call<Record<string, string>>('permissions');
      print(p, io, s, Object.entries(s).map(([k, v]) => `${k}: ${v}`).join('\n'));
      return EXIT.ok;
    }
    case 'look': {
      const s = await client.call<{ text: string }>('look', { ...(c.app ? { app: c.app } : {}), elements: c.elements }, p.timeoutMs ?? 15_000);
      print(p, io, s, s.text);
      return EXIT.ok;
    }
    case 'selftest': {
      if (!p.json && !p.quiet) {
        io.err('Bungee will do ten practice tasks in its own practice window, with your model.\nPlease leave the mouse and keyboard alone. bungee stop, or Escape, ends it.\n\n');
        await client.call('subscribe');
        client.onEvent((ev) => {
          if (ev.ev === 'selftest') io.err(`${selftestLine(ev as unknown as SelftestEvent)}\n`);
        });
      }
      const r = await client.call<{ text: string; stopped: string | null }>('selftest', {}, p.timeoutMs ?? 45 * 60_000);
      print(p, io, r, `${p.quiet ? '' : '\n'}${r.text}`);
      return r.stopped ? EXIT.stopped : EXIT.ok;
    }
    case 'playground': {
      const s = await client.call<{ pid: number; stateLog: string }>('playground', c.scene ? { scene: c.scene } : {});
      print(p, io, s, `The Playground is open (process ${s.pid}).`);
      return EXIT.ok;
    }
    case 'permissions-open':
      await client.call('permissions-open', { pane: c.pane });
      print(p, io, { opened: c.pane }, 'Opened the settings pane. Turn on Bungee there.');
      return EXIT.ok;
    case 'playground-close':
      await client.call('playground-close');
      print(p, io, { closed: true }, 'The Playground is closed.');
      return EXIT.ok;
    case 'mode': {
      const m = await client.call<string>('mode', c.mode ? { mode: c.mode } : {});
      print(p, io, { mode: m }, `Mode: ${m}`);
      return EXIT.ok;
    }
    case 'model': {
      const m = await client.call<{ choice: { kind: string; model: string; baseUrl?: string }; status: { label: string; where: string; endpoint: string; problem: string | null } | null }>(
        'model',
        c.set ?? {},
        p.timeoutMs ?? 40_000,
      );
      const where = m.status?.where === 'this-computer' ? 'stays on this computer' : m.status?.where === 'cloud' ? `sends to ${m.status.endpoint}` : (m.status?.endpoint ?? '');
      print(p, io, m, m.status?.problem ? `Model: ${[m.choice.kind, m.choice.model].filter(Boolean).join(' ')}. ${m.status.problem}` : `Model: ${m.status?.label ?? m.choice.model} (${where})`);
      return m.status?.problem ? EXIT.needsPerson : EXIT.ok;
    }
    case 'model-test': {
      const r = await client.call<{ ok: boolean; message: string }>('model-test', p.timeoutMs ? { timeoutMs: p.timeoutMs } : {}, p.timeoutMs ?? 100_000);
      print(p, io, r, r.message);
      return r.ok ? EXIT.ok : EXIT.failed;
    }
    case 'key': {
      if (c.remove) {
        const r = await client.call<{ message: string }>('key', { kind: c.kind, remove: true });
        print(p, io, r, r.message);
        return EXIT.ok;
      }
      if (!io.readSecret) throw new UsageError('This build cannot read a key.');
      const key = (await io.readSecret(`Paste the ${c.kind} key and press Enter (it is not shown): `)).trim();
      if (!key) {
        io.err('No key given.\n');
        return EXIT.usage;
      }
      const r = await client.call<{ message: string }>('key', { kind: c.kind, key, session: c.session });
      print(p, io, r, r.message);
      return EXIT.ok;
    }
    case 'show':
    case 'hide':
      await client.call(c.cmd === 'show' ? 'show-bar' : 'hide-bar');
      print(p, io, c.cmd === 'show' ? { shown: true } : { hidden: true }, '');
      return EXIT.ok;
    case 'quit':
      await client.call('quit');
      print(p, io, { quitting: true }, 'Bungee is quitting.');
      return EXIT.ok;
    default:
      return EXIT.usage;
  }
}

/** The folder holding Bungee's source, found by walking up from here, or null. */
export function sourceRoot(from: string): string | null {
  for (let d = resolve(from); ; d = dirname(d)) {
    if (existsSync(join(d, 'scripts', 'bench.mjs')) && existsSync(join(d, 'packages', 'bench', 'package.json'))) return d;
    if (dirname(d) === d) return null;
  }
}

/** The bench lives in the source tree. An installed bungee can only say where to get it. */
async function bench(args: string[], io: Io): Promise<number> {
  const root = sourceRoot(io.env.BUNGEE_SOURCE ?? process.cwd());
  if (!root) {
    io.err('The bench runs from a copy of Bungee’s source. Clone it, run npm ci, then run bungee bench (or npm run bench) inside that folder.\n');
    return EXIT.usage;
  }
  return new Promise<number>((done) => {
    const child = spawn(process.execPath, [join(root, 'scripts', 'bench.mjs'), ...args], { cwd: root, stdio: 'inherit', env: io.env });
    child.on('error', (e) => {
      io.err(`Could not start the bench: ${e.message}\n`);
      done(EXIT.failed);
    });
    child.on('close', (code) => done(code === 0 ? EXIT.ok : code === 2 ? EXIT.usage : EXIT.failed));
  });
}

export function main(argv: string[], given: Io): Promise<number> {
  // Words from an app, a page or a model are printed among Bungee's own, so everything printed is cleaned.
  return run(argv, { ...given, out: (s) => given.out(forTerminal(s)), err: (s) => given.err(forTerminal(s)) });
}

async function run(argv: string[], io: Io): Promise<number> {
  let p: Parsed;
  try {
    p = parseArgs(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      // A program that asked for JSON reads standard output, so that is where it is told, as with every other error.
      const end = argv.indexOf('--');
      if (argv.slice(0, end < 0 ? argv.length : end).includes('--json')) io.out(`${JSON.stringify({ error: 'usage', message: e.message })}\n`);
      else io.err(`${e.message}\n`);
      return EXIT.usage;
    }
    throw e;
  }
  if (p.command.cmd === 'help') {
    if (p.json) io.out(`${JSON.stringify({ help: HELP })}\n`);
    else io.out(HELP);
    return EXIT.ok;
  }
  if (p.command.cmd === 'version') {
    print(p, io, { version: io.version }, io.version);
    return EXIT.ok;
  }
  if (p.command.cmd === 'bench') return bench(p.command.args, io);
  if (p.command.cmd === 'trace') return bench(['trace', ...p.command.args], io);
  if (p.command.cmd === 'doctor') {
    const checks = await doctor(io.probes ?? nodeProbes({ dev: p.dev, env: io.env, ...(p.timeoutMs ? { timeoutMs: p.timeoutMs } : {}) }));
    print(p, io, { version: io.version, checks }, `bungee ${io.version}\n${doctorText(checks)}`);
    return checks.some((c) => c.state === 'bad') ? EXIT.failed : EXIT.ok;
  }
  const c0 = p.command;
  if (c0.cmd === 'open' || c0.cmd === 'install' || c0.cmd === 'uninstall') return launch(c0, p, io);
  if (c0.cmd === 'models-pull') return pull(c0.name, p, io);
  if (c0.cmd === 'models') {
    const servers = (await Promise.all([probeOllama(), probeLmStudio()])).filter((x) => x !== null);
    const lines = servers.map((s) => `${s.name ?? 'Ollama'} ${s.version} is running here.\n${s.models.map((m) => `  ${m}${s.seeing.includes(m) ? '  (can see)' : ''}`).join('\n') || '  No models yet.'}`);
    print(p, io, { servers }, lines.join('\n') || 'No local model server is running here. Install Ollama or LM Studio, or pull a model from Bungee’s set-up guide.');
    return EXIT.ok;
  }
  if (c0.cmd === 'connect' || c0.cmd === 'disconnect') return connection(c0, p, io);
  if (p.command.cmd === 'mcp') {
    if (!io.stdio) {
      io.err('bungee mcp needs standard input and output.\n');
      return EXIT.failed;
    }
    // Standard output carries only MCP messages from here on.
    await serveMcp({
      input: io.stdio.input,
      output: io.stdio.output,
      connect: () => connect(p, io, 'mcp').catch(() => null),
      open: () => openForAgent(p, io),
      ...(p.command.job ? { job: p.command.job } : {}),
      version: io.version,
      log: (line) => io.err(`${line}\n`),
    });
    return EXIT.ok;
  }
  let client: ControlClient;
  try {
    client = await connect(p, io);
  } catch (e) {
    const msg = e instanceof ControlError && e.code === 'auth' ? 'Bungee refused the connection. Restart Bungee and try again.' : 'Bungee is not running. Open it first.';
    if (p.json) io.out(`${JSON.stringify({ error: 'not-running', message: msg })}\n`);
    else io.err(`${msg}\n`);
    return EXIT.notRunning;
  }
  try {
    return await runCommand(p.command, p, io, client);
  } catch (e) {
    // An answer of the wrong shape comes from a Bungee of another version than this command.
    const msg = e instanceof TypeError ? 'Bungee gave an answer this command does not understand. They may be different versions. Bring both up to date: npx bungee-irci@latest install' : e instanceof Error ? e.message : String(e);
    // What really went wrong is kept beside it in the JSON, for a program and for a bug report: it may
    // be a fault of this command's own. In plain words it stays one line.
    const cause = e instanceof TypeError ? { cause: e.message } : {};
    if (p.json) io.out(`${JSON.stringify({ error: e instanceof ControlError ? e.code : e instanceof UsageError ? 'usage' : 'failed', message: msg, ...cause })}\n`);
    else io.err(`${msg}\n`);
    if (e instanceof UsageError) return EXIT.usage;
    return e instanceof ControlError && e.code === 'closed' ? EXIT.notRunning : EXIT.failed;
  } finally {
    client.close();
  }
}

const OPEN_TRIES = 100;

/** An agent needs Bungee and it is closed: it is opened behind whatever the person is doing. */
async function openForAgent(p: Parsed, io: Io): Promise<ControlClient> {
  if (p.dev || io.env.BUNGEE_DEV === '1') throw new Unreachable('Bungee Dev is not open. Ask the person to open it.');
  const here = place(io);
  const app = await findApp(here, io.launcher?.run ?? exec);
  if (!app) throw new Unreachable('Bungee is not installed on this computer. Ask the person to run this in a terminal: npx bungee-irci');
  await start(app, here, io, true);
  for (let i = 0; i < OPEN_TRIES; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const c = await connect(p, io, 'mcp').catch(() => null);
    if (c) return c;
  }
  throw new Unreachable('Bungee was opened but does not answer. Ask the person to look at Bungee, then try again.');
}

/** What this command is and where agents will find it. */
function self(p: Parsed, io: Io): Self {
  return { self: io.self, execPath: process.execPath, path: io.env.PATH ?? '', dev: p.dev, dataDir: appDataDir(p.dev ? 'Bungee Dev' : 'Bungee', io.env) };
}

function place(io: Io): Place {
  if (io.launcher?.place) return io.launcher.place;
  const os = process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux';
  const hasAppleSilicon = () => {
    try {
      return execFileSync('/usr/sbin/sysctl', ['-n', 'hw.optional.arm64'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() === '1';
    } catch {
      return false;
    }
  };
  return { os, arch: realArch(os, process.arch, hasAppleSilicon), env: io.env, osRelease: osRelease() };
}

/** Opens the installed app. */
async function start(app: string, here: Place, io: Io, quietly = false): Promise<void> {
  if (io.launcher?.open) io.launcher.open(app);
  else await openApp(app, here.os, { quietly, ...(io.launcher?.run ? { run: io.launcher.run } : {}) });
}

async function yes(p: Parsed, io: Io, question: string): Promise<boolean | null> {
  if ((p.command as { yes?: boolean }).yes) return true;
  if (!io.ask) return null;
  const a = (await io.ask(`${question} [y/N] `)).trim().toLowerCase();
  return a === 'y' || a === 'yes';
}

/** bungee report: the last task written up. It is shown in full, then saved only where the person says. */
async function report(c: Extract<Command, { cmd: 'report' }>, p: Parsed, io: Io, client: ControlClient): Promise<number> {
  const fail = (code: string, msg: string, exit: number): number => {
    if (p.json) io.out(`${JSON.stringify({ error: code, message: msg })}\n`);
    else io.err(`${msg}\n`);
    return exit;
  };
  const r = await client.call<{ text: string } | null>('report', { note: c.note });
  if (!r) return fail('no-task', 'Bungee has not done a task yet, so there is nothing to report.', EXIT.failed);
  const folder = resolve(c.to ?? '.');
  // Shown before the question, whatever the options: nobody should say yes to something they have not seen.
  if (!p.json && !(p.quiet && c.yes)) io.out(r.text);
  else if (!c.yes) io.err(r.text);
  const ok = await yes(p, io, `That is everything in the report. Save it in ${folder}?`);
  if (ok === null) return fail('needs-yes', 'Nobody is here to say yes. Add --yes to save it without a question.', EXIT.needsPerson);
  if (!ok) return fail('declined', 'Nothing was saved.', EXIT.stopped);
  try {
    const path = saveReport(folder, r.text);
    print(p, io, { saved: path }, `Saved as ${path}`);
    return EXIT.ok;
  } catch (e) {
    return fail('not-saved', `Couldn't save it there: ${(e as Error).message}`, EXIT.failed);
  }
}

/** bungee connect and disconnect: Bungee's tools in a coding agent the person already uses. */
async function connection(c: Extract<Command, { cmd: 'connect' | 'disconnect' }>, p: Parsed, io: Io): Promise<number> {
  const here = io.agents ?? agentPlace(io.env);
  const mine = self(p, io);
  const serve = serveCommand(mine);
  const me = !io.self || /[\\/]_npx[\\/]/.test(io.self) ? 'npx bungee-irci' : 'bungee';
  if (c.agent === null) {
    const all = await Promise.all(AGENT_IDS.map((a) => agentState(a, here)));
    const line = (s: (typeof all)[number]) => `${s.name.padEnd(13)}${s.connected ? 'connected' : s.found ? `not connected. To connect it: ${me} connect ${s.agent}` : 'not found here'}`;
    print(p, io, { agents: all }, all.map(line).join('\n'));
    return EXIT.ok;
  }
  const name = AGENT_NAMES[c.agent];
  try {
    if (c.cmd === 'disconnect') {
      if (c.preview) {
        const { connected } = await agentState(c.agent, here);
        print(p, io, { agent: c.agent, wouldDisconnect: connected }, connected ? `Would take Bungee out of ${name}.` : `Bungee is not connected to ${name}, so there is nothing to do.`);
        return EXIT.ok;
      }
      const was = await disconnectAgent(c.agent, here);
      print(p, io, { agent: c.agent, connected: false, was }, was ? `${name} can no longer use Bungee.` : `Bungee was not connected to ${name}.`);
      return EXIT.ok;
    }
    if (c.preview) {
      print(p, io, { agent: c.agent, serve }, connectPlan(c.agent, here, serve));
      return EXIT.ok;
    }
    keepDoor(mine);
    await connectAgent(c.agent, here, serve);
    print(
      p,
      io,
      { agent: c.agent, connected: true, serve },
      `${name} can now use Bungee.\n\n` +
        `1. Start a new ${name} session.\n2. Ask for something in an app, for example: Use Bungee to open Calculator and work out 12 × 7.\n\n` +
        `Bungee opens by itself when it is needed. ${name} does the thinking, so Bungee needs no key for this. Sending, paying, deleting for good and the like still ask you, in Bungee’s own window.\nTo undo this: ${me} disconnect ${c.agent}`,
    );
    return EXIT.ok;
  } catch (e) {
    const code = e instanceof AgentError ? e.code : 'failed';
    const msg = e instanceof Error ? e.message : String(e);
    if (p.json) io.out(`${JSON.stringify({ error: code, message: msg })}\n`);
    else io.err(`${msg}\n`);
    return code === 'not-found' || code === 'unreadable' ? EXIT.needsPerson : EXIT.failed;
  }
}

/** bungee models pull: the local Ollama downloads the model; Bungee shows its progress. */
async function pull(name: string, p: Parsed, io: Io): Promise<number> {
  const say = (value: unknown, text: string) => print(p, io, value, text);
  const fail = (code: string, msg: string, exit: number): number => {
    if (p.json) io.out(`${JSON.stringify({ error: code, message: msg })}\n`);
    else io.err(`${msg}\n`);
    return exit;
  };
  if (!modelNameOk(name)) return fail('bad-name', `${JSON.stringify(name)} is not a model name.`, EXIT.usage);
  const ok = await yes(p, io, `Ask Ollama on this computer to download ${name} from its library?`);
  if (ok === null) return fail('needs-yes', 'Nobody is here to say yes. Add --yes to download without a question.', EXIT.needsPerson);
  if (!ok) return fail('declined', 'Nothing was downloaded.', EXIT.stopped);
  let last = 0;
  try {
    await pullOllama(name, {
      ...(io.launcher?.fetch ? { fetch: io.launcher.fetch } : {}),
      progress: (done, total) => {
        if (!io.tty || p.json || p.quiet || total <= 0) return;
        const now = Date.now();
        if (done < total && now - last < 100) return;
        last = now;
        io.err(`\r${progressBar(done, total)}`);
      },
    });
  } catch (e) {
    if (io.tty && !p.json && !p.quiet) io.err('\n');
    const code = e instanceof PullError ? e.code : 'failed';
    return fail(code, e instanceof Error ? e.message : String(e), code === 'no-server' ? EXIT.notRunning : EXIT.failed);
  }
  if (io.tty && !p.json && !p.quiet) io.err('\n');
  say({ model: name, pulled: true }, `Pulled ${name}. Choose it in Settings › Model, or: bungee model ollama ${name}`);
  return EXIT.ok;
}

/** bungee, bungee install and bungee uninstall: the app itself, not a running Bungee. */
async function launch(c: Extract<Command, { cmd: 'open' | 'install' | 'uninstall' }>, p: Parsed, io: Io): Promise<number> {
  const here = place(io);
  const run = io.launcher?.run ?? exec;
  const forget = io.launcher?.clearPrivacy ?? ((app: string) => clearPrivacy(app, run));
  const say = (value: unknown, text: string) => print(p, io, value, text);
  const fail = (e: unknown): number => {
    const msg = e instanceof Error ? e.message : String(e);
    if (p.json) io.out(`${JSON.stringify({ error: e instanceof LauncherError ? e.code : 'failed', message: msg })}\n`);
    else io.err(`${msg}\n`);
    return e instanceof LauncherError && (e.code === 'no-release' || e.code === 'needs-yes') ? EXIT.needsPerson : EXIT.failed;
  };

  if (c.cmd === 'uninstall') {
    const app = await findApp(here, run);
    const data = appDataDir('Bungee', io.env);
    const what = [app, c.data && existsSync(data) ? data : null].filter((x): x is string => x !== null);
    if (!what.length) {
      say({ removed: [] }, 'Bungee is not installed here. Nothing to remove.');
      return EXIT.ok;
    }
    const ok = await yes(p, io, `Remove ${what.join(' and ')}?`);
    if (ok === null) {
      const msg = 'Nobody is here to say yes. Add --yes to remove it without a question.';
      if (p.json) io.out(`${JSON.stringify({ error: 'needs-yes', message: msg })}\n`);
      else io.err(`${msg}\n`);
      return EXIT.needsPerson;
    }
    if (!ok) {
      if (p.json) io.out(`${JSON.stringify({ error: 'declined', message: 'Nothing was removed.' })}\n`);
      else io.err('Nothing was removed.\n');
      return EXIT.stopped;
    }
    // A running Bungee is asked to quit first, so nothing is removed from under it.
    const client = await connect({ ...p, timeoutMs: 3000 }, io).catch(() => null);
    if (client) {
      await client.call('quit').catch(() => undefined);
      client.close();
      await new Promise((r) => setTimeout(r, 1500));
    }
    // Left behind, Bungee's switches show "on" for the next install and mean nothing. macOS takes
    // the bundle id only while the app is there, so they go first; the app's record of having
    // asked goes too, so a reinstall asks the system again.
    let privacy: boolean | null = null;
    if (app && ownsPrivacy(here)) {
      privacy = await forget(app);
      if (!c.data) rmSync(join(data, ASK_RECORD), { force: true });
    }
    try {
      if (app) {
        removeApp(app, here.os);
        removeFromMenu(here);
      }
    } catch (e) {
      return fail(e);
    }
    for (const x of what) if (x !== app) rmSync(x, { recursive: true, force: true });
    const lists =
      privacy === true ? ' Bungee was taken off the lists in Privacy & Security.' : privacy === false ? ' Some of Bungee’s switches in Privacy & Security could not be cleared; remove Bungee there with the minus button.' : '';
    say({ removed: what, ...(privacy !== null ? { privacyCleared: privacy } : {}) }, `Removed ${what.join(' and ')}.${lists}${c.data ? '' : ' Your settings are kept; add --data to remove them too.'}`);
    return EXIT.ok;
  }

  if (c.cmd === 'install' && c.fromSource) {
    io.out(FROM_SOURCE);
    return EXIT.ok;
  }

  // Agents find Bungee through this copy, so each newer command puts itself there.
  const keep = () => {
    try {
      if (!here.env.BUNGEE_INSTALL_DIR) keepDoor(self(p, io));
    } catch (e) {
      io.err(`Coding agents can't reach Bungee yet: ${reasonOf(e)}.\n`);
    }
  };

  if (c.cmd === 'open') {
    // Already running: bring the bar up.
    const client = await connect({ ...p, timeoutMs: 3000 }, io).catch(() => null);
    if (client) {
      try {
        await client.call('show-bar');
        say({ opened: 'running' }, 'Bungee is running. Its bar is up.');
        return EXIT.ok;
      } finally {
        client.close();
      }
    }
    const app = await findApp(here, run);
    if (app) {
      keep();
      await start(app, here, io);
      say({ opened: app }, `Opening ${app}`);
      return EXIT.ok;
    }
  }

  const where = c.release ?? io.env.BUNGEE_RELEASE_URL ?? null;
  const parts = io.launcher?.parts !== undefined ? io.launcher.parts : partsBeside();
  if (!where && !parts) {
    return fail(
      new LauncherError(
        'no-release',
        `Bungee is not installed${c.cmd === 'open' ? '' : ' by this command yet'}, and this copy of the command comes from the source, which has no app in it.\n` +
          'The npm package has one:\n  npx bungee-irci\n' +
          'Or build it yourself: bungee install --from-source',
      ),
    );
  }
  // The bar is on a line of its own; an error must not be written onto the end of it.
  let barOpen = false;
  let quitFirst = false;
  try {
    let last = 0;
    const result = await install(where ? releaseLocation(where) : partsFor(parts!, here), here, {
      instead: io.env.BUNGEE_DOWNLOADS ? releaseLocation(io.env.BUNGEE_DOWNLOADS) : null,
      // A running Bungee is asked to quit first, so it is not replaced while it runs. A chosen install
      // folder is a test or a second copy, and the Bungee that is running is not it.
      beforeReplace: async () => {
        if (!isMainCopy(here)) return;
        const client = await connect({ ...p, timeoutMs: 3000 }, io).catch(() => null);
        if (!client) return;
        await client.call('quit').catch(() => undefined);
        client.close();
        quitFirst = true;
        await new Promise((r) => setTimeout(r, 1500));
      },
      confirm: async (offer) => {
        const system = osWords(here.os);
        const untested = here.os === 'darwin' ? '' : `The ${system} app is built, and has not been tried on a real ${system} computer yet.\n`;
        const list = offer.downloads.map((d) => `  ${d.what}, ${sizeWords(d.size)}, from ${d.from}\n`).join('');
        const question = offer.own
          ? `Bungee ${offer.version} for ${system} is in this package. It runs on two things that other projects publish, which are downloaded now and checked:\n${list}${untested}Install Bungee, for you only?`
          : `${untested}Download Bungee ${offer.version} for ${system} (${here.arch}), ${sizeWords(offer.size)}, from ${offer.downloads[0]!.from}, and install it for you only?`;
        const ok = await yes(p, io, question);
        if (ok === null) throw new LauncherError('needs-yes', 'Nobody is here to say yes. Add --yes to download and install without a question.');
        return ok;
      },
      progress: (done, total) => {
        if (!io.tty || p.json || p.quiet) return;
        const now = Date.now();
        if (done < total && now - last < 100) return;
        last = now;
        barOpen = done < total;
        io.err(`\r${progressBar(done, total)}${done >= total ? '\n' : ''}`);
      },
      ...(io.launcher?.fetch ? { fetch: io.launcher.fetch } : {}),
      run,
    });
    if (!result) {
      if (p.json) io.out(`${JSON.stringify({ error: 'declined', message: 'Nothing was installed.' })}\n`);
      else io.err('Nothing was installed.\n');
      return EXIT.stopped;
    }
    await addToMenu(result.app, here, run);
    keep();
    // No Bungee was here before, so the person is new to it or starts over: the app opens its set-up guide.
    if (!result.replaced && isMainCopy(here)) leaveSetupMark(appDataDir('Bungee', io.env));
    // The old build's switches would show "on" and mean nothing for this one.
    const privacy = result.newBuild && ownsPrivacy(here) ? await forget(result.app) : null;
    // With no Bungee there before, there is nothing to explain: the entries are cleared quietly in case one was deleted by hand.
    const lists = !result.replaced
      ? ''
      : privacy === true
        ? ' It is a new build, so any old Bungee switches in Privacy & Security were cleared: turn Bungee on when it asks.'
        : privacy === false
          ? ' It is a new build: if a switch in Privacy & Security shows Bungee on but Bungee says it is off, remove Bungee there with the minus button and turn it on again.'
          : '';
    const quit = quitFirst && c.cmd !== 'open' ? ' Bungee was running and was asked to quit first: open it again with bungee.' : '';
    say(
      { installed: result.app, version: result.version, ...(privacy !== null ? { privacyCleared: privacy } : {}) },
      `Installed Bungee ${result.version} at ${result.app}. Every checksum matched.${lists}${quit}`,
    );
    if (c.cmd === 'open') await start(result.app, here, io);
    return EXIT.ok;
  } catch (e) {
    if (barOpen) io.err('\n');
    return fail(e);
  }
}
