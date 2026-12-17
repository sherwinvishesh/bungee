// The bungee command. It talks to a running Bungee over the local control
// channel (a user-only socket with a token) and never approves anything.

import { existsSync } from 'node:fs';
import type { Readable, Writable } from 'node:stream';
import { appDataDir, ControlClient, ControlError, controlEndpoint, doctor, doctorText, osKind, readToken, tokenPath, type AppName, type DoctorProbes } from '@bungee/core';
import { serveMcp } from '@bungee/mcp';
import { EXIT, exitForStatus, HELP, parseArgs, UsageError, type Command, type Parsed } from './args';
import { nodeProbes } from './doctor';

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
}

type Outcome =
  | { kind: 'instant' | 'model'; result: { status: string; summary: string; question?: string; steps: number; elapsedMs: number } }
  | { kind: 'snap-back'; result: SnapBackAnswer }
  | { kind: 'steered' }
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
  if (e.type === 'asking') return '? Waiting for your answer in Bungee’s window';
  return null;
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
      const o = await client.call<Outcome>('run', { text: c.task, preview: c.preview, ...(c.app ? { app: c.app } : {}) }, p.timeoutMs ?? 11 * 60_000);
      if (o.kind === 'refused') {
        print(p, io, o, o.message);
        return EXIT.stopped;
      }
      if (o.kind === 'steered') {
        print(p, io, o, 'Bungee was already working, so it took this as a change of course.');
        return EXIT.ok;
      }
      if (o.kind === 'stopped') {
        print(p, io, o, 'Stopped.');
        return EXIT.ok;
      }
      if (o.kind === 'snap-back') return printSnapBack(p, io, o.result, o);
      const r = o.result;
      print(p, io, o, [r.summary, r.question ? `Bungee asks: ${r.question}` : ''].filter(Boolean).join('\n'));
      return exitForStatus(r.status);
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
      );
      const where = m.status?.where === 'this-computer' ? 'stays on this computer' : m.status?.where === 'cloud' ? `sends to ${m.status.endpoint}` : (m.status?.endpoint ?? '');
      print(p, io, m, m.status?.problem ? `Model: ${m.choice.kind} ${m.choice.model}. ${m.status.problem}` : `Model: ${m.status?.label ?? m.choice.model} (${where})`);
      return m.status?.problem ? EXIT.needsPerson : EXIT.ok;
    }
    case 'model-test': {
      const r = await client.call<{ ok: boolean; message: string }>('model-test', {}, 75_000);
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
      return EXIT.ok;
    case 'quit':
      await client.call('quit');
      print(p, io, { quitting: true }, 'Bungee is quitting.');
      return EXIT.ok;
    default:
      return EXIT.usage;
  }
}

export async function main(argv: string[], io: Io): Promise<number> {
  let p: Parsed;
  try {
    p = parseArgs(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`${e.message}\n`);
      return EXIT.usage;
    }
    throw e;
  }
  if (p.command.cmd === 'help') {
    io.out(HELP);
    return EXIT.ok;
  }
  if (p.command.cmd === 'version') {
    io.out(`${io.version}\n`);
    return EXIT.ok;
  }
  if (p.command.cmd === 'doctor') {
    const checks = await doctor(io.probes ?? nodeProbes({ dev: p.dev, env: io.env, ...(p.timeoutMs ? { timeoutMs: p.timeoutMs } : {}) }));
    print(p, io, { version: io.version, checks }, `bungee ${io.version}\n${doctorText(checks)}`);
    return checks.some((c) => c.state === 'bad') ? EXIT.failed : EXIT.ok;
  }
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
      version: io.version,
      os: osKind(),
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
    const msg = e instanceof Error ? e.message : String(e);
    if (p.json) io.out(`${JSON.stringify({ error: e instanceof ControlError ? e.code : 'failed', message: msg })}\n`);
    else io.err(`${msg}\n`);
    if (e instanceof UsageError) return EXIT.usage;
    return e instanceof ControlError && e.code === 'closed' ? EXIT.notRunning : EXIT.failed;
  } finally {
    client.close();
  }
}
