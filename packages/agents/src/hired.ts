// A coding agent as Bungee's brain. For each task the person's own agent is started, given the job
// and Bungee's tools, and it leads the job from there: the engine asks it for the next steps in the
// model's place (LedMind in packages/core/src/engine/led.ts). When the task ends, so does the agent.

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { LedMind, ProviderError, type ModelCapabilities, type ModelProvider, type ProviderInfo, type TaskMind, type TaskResult, type TurnEvent, type TurnRequest } from '@bungee/core';
import { commandFolders, findCommand, thisComputer, type Computer } from './find';
import { AGENTS, type AgentKind, type AgentSpec, type Serve } from './kinds';

/** What the app gives an agent it starts. */
export interface AgentHost {
  /** The command that serves Bungee's tools for one job, or null when Bungee can't find it. */
  serve(job: string): Serve | null;
  /** Bungee's folder for agents to run in. */
  folder: string;
  /** Keeps a job where the agent's tools can find it. Gives back what forgets it. */
  keep(job: string, mind: LedMind): () => void;
}

const NO_DOOR = 'Bungee can’t find its own command, which the agent needs to reach it. Run this once in a terminal: npx bungee-irci connect';
/** After the job is over the agent may still say goodbye. Then it is ended. */
const GOODBYE_MS = 4000;
const KILL_MS = 2000;

/** The job, as the agent is told it. The words between the lines are the person's own. */
const jobFor = (request: string): string =>
  `Do one job on this computer with the bungee tools. Call begin first: it gives you your instructions and the screen. Then call act again and again until it says that the job is over, and stop there.\n\nThe job, in the person's own words:\n---\n${request}\n---`;

const versionIn = (said: string): string => /\d+(?:\.\d+)+/.exec(said)?.[0] ?? '';

export class AgentProvider implements ModelProvider {
  readonly id: AgentKind;
  private readonly spec: AgentSpec;
  private version = '';
  /** The switches the agent's command knows, once it has been asked. */
  private switches: string[] | undefined;

  constructor(
    kind: AgentKind,
    private readonly o: { model: string; key: string | null; host: AgentHost; computer?: Computer },
  ) {
    this.id = kind;
    this.spec = AGENTS[kind];
  }

  describe(): ProviderInfo {
    return { id: this.id, label: this.version ? `${this.spec.name} ${this.version}` : this.spec.name, model: this.o.model, where: 'cloud', endpoint: `${this.spec.name}, and the model it uses`, receives: { text: true, screenshots: true, audio: false }, points: 'frame-pixels' };
  }

  /** The agent's command and a PATH it can work with. Many are scripts that need the node beside them. */
  private async found(): Promise<{ command: string; env: NodeJS.ProcessEnv } | null> {
    const c = this.o.computer ?? thisComputer();
    const folders = await commandFolders(c);
    const command = findCommand(this.spec.command, folders, c.platform);
    return command ? { command, env: { ...c.env, PATH: [dirname(command), ...folders].join(delimiter) } } : null;
  }

  private ask(at: { command: string; env: NodeJS.ProcessEnv }, args: string[]): Promise<{ ok: boolean; out: string }> {
    return new Promise((done) => {
      execFile(at.command, args, { env: at.env, timeout: 15_000, maxBuffer: 1 << 20, windowsHide: true, shell: at.command.endsWith('.cmd') }, (e, out, err) => done({ ok: !e, out: `${String(out)}${String(err)}`.trim() }));
    });
  }

  /** Why this agent can't work for Bungee now, in words that say what to do, or null when it can. */
  async problem(): Promise<string | null> {
    const at = await this.found();
    if (!at) return `${this.spec.name}’s command, ${this.spec.command}, was not found on this computer. Install it, then come back here.`;
    if (!this.o.host.serve('')) return NO_DOOR;
    const asks = this.spec.switches;
    const [version, sign, known] = await Promise.all([this.ask(at, ['--version']), this.ask(at, this.spec.signedIn.args), asks ? this.ask(at, asks.args) : null]);
    this.version = versionIn(version.out);
    if (asks && known) {
      this.switches = known.ok ? asks.read(known.out) : [];
      const missing = asks.needs.filter((s) => !this.switches!.includes(s));
      // It did not say which switches it knows: that may pass, and is no reason to tell anyone to update.
      if (missing.length && !known.ok) return `${this.spec.name} did not answer when Bungee asked which of its switches it knows, so Bungee can’t be sure of keeping it to its own tools and won’t start it. Try again in a moment. If it keeps happening, update ${this.spec.name}, or choose another brain in Settings › Model.`;
      // Started anyway, it would have tools of its own that Bungee could not take away.
      if (missing.length) return `This ${this.spec.name}${this.version ? ` (${this.version})` : ''} can’t be kept to Bungee’s tools alone, so Bungee won’t start it. Update ${this.spec.name}, or choose another brain in Settings › Model.`;
    }
    return this.spec.signedIn.read(sign, this.o.key);
  }

  /** Asks it for one word, with none of Bungee's tools, so a limit that is used up shows before a task does. */
  async probe(signal: AbortSignal): Promise<ModelCapabilities> {
    const wrong = await this.problem();
    if (wrong) throw new ProviderError('auth', wrong);
    const from = Date.now();
    const end = await this.run('Answer with the one word: ok. Use no tools.', '', signal);
    if (end.error) throw this.failed(end.error);
    return { vision: true, tools: true, structuredOutput: 'json-schema', firstTokenMs: Date.now() - from, tokensPerSecond: null, contextWindow: null, probedAt: new Date().toISOString(), notes: [`This is ${this.describe().label} starting up and answering. In a task it starts once.`] };
  }

  stream(_req: TurnRequest, _signal: AbortSignal): AsyncIterable<TurnEvent> {
    throw new ProviderError('bad-request', `${this.spec.name} takes whole jobs, not single questions.`);
  }

  forTask(): TaskMind {
    return new HiredMind(this.spec.name, (mind, request) => this.lead(mind, request));
  }

  close(): Promise<void> {
    return Promise.resolve();
  }

  /** Starts the agent on a job and sees it through. */
  private async lead(mind: HiredMind, request: string): Promise<void> {
    const wrong = await this.problem();
    if (wrong) return mind.leave(new ProviderError('auth', wrong));
    const job = randomUUID();
    const forget = this.o.host.keep(job, mind);
    try {
      const end = await this.run(jobFor(request), job, mind.stopping, mind);
      if (mind.isOver) return;
      if (end.error) mind.leave(this.failed(end.error));
      else if (!mind.begun) mind.leave(new ProviderError('server', `${this.spec.name} ended without using Bungee.${end.closing ? ` It said: ${end.closing.slice(0, 300)}` : ''}`, null, 2));
      else await mind.close(end.closing || 'Done.');
    } finally {
      forget();
    }
  }

  private failed(why: string): ProviderError {
    const code = /not logged in|log ?in|sign ?in|unauthorized|api key|authentication/i.test(why) ? 'auth' : /limit|quota|credit|billing/i.test(why) ? 'quota' : 'server';
    return new ProviderError(code, `${this.spec.name} could not do it: ${why.replace(/\s+/g, ' ').slice(0, 300)}`, null, 2);
  }

  /** One run of the agent, from its start to its end. With no job it gets no tools. */
  private async run(prompt: string, job: string, stop: AbortSignal, mind?: HiredMind): Promise<{ closing: string; error: string }> {
    const at = await this.found();
    const serve = this.o.host.serve(job);
    if (!at || !serve) return { closing: '', error: at ? NO_DOOR : `${this.spec.command} was not found` };
    // Checked again where it is started, so no way in can skip it: an agent that can't be kept to Bungee's tools is not started.
    const needs = this.spec.switches?.needs ?? [];
    if (needs.length && (!this.switches || needs.some((s) => !this.switches!.includes(s)))) return { closing: '', error: `${this.spec.name} can’t be kept to Bungee’s tools alone, so Bungee did not start it` };
    const folder = join(this.o.host.folder, job || randomUUID());
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const how = this.spec.start({ serve, folder, model: this.o.model, prompt, key: this.o.key, ...(this.switches ? { switches: this.switches } : {}) });
    for (const [name, text] of Object.entries(how.files ?? {})) {
      mkdirSync(dirname(join(folder, name)), { recursive: true });
      writeFileSync(join(folder, name), text, { mode: 0o600 });
    }
    const end = { closing: '', error: '' };
    const child = spawn(at.command, how.args, { cwd: folder, env: { ...at.env, ...how.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: at.command.endsWith('.cmd') });
    let told = '';
    try {
      const gone = new Promise<number | null>((done) => {
        child.once('error', (e) => {
          end.error ||= e.message;
          done(null);
        });
        child.once('close', done);
      });
      const kill = () => endProcess(child);
      if (stop.aborted) kill();
      stop.addEventListener('abort', kill, { once: true });
      void mind?.finished.then(() => setTimeout(kill, GOODBYE_MS).unref());
      child.stdin.on('error', () => undefined);
      child.stdin.end(how.stdin);
      child.stderr.on('data', (c: Buffer) => (told = (told + c.toString('utf8')).slice(-2000)));
      createInterface({ input: child.stdout }).on('line', (line) => {
        let m: unknown;
        try {
          m = JSON.parse(line);
        } catch {
          return;
        }
        const said = m && typeof m === 'object' ? this.spec.read(m as Record<string, unknown>) : null;
        if (said?.error !== undefined) end.error = said.error;
        if (said?.closing !== undefined) end.closing = said.closing;
      });
      const code = await gone;
      stop.removeEventListener('abort', kill);
      if (code !== 0 && !end.error && !end.closing) end.error = told.trim().split('\n').at(-1) || `it ended with code ${code}`;
      return end;
    } finally {
      rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

function endProcess(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill('SIGKILL'), KILL_MS).unref();
}

/** The mind of one task: the agent is started when the engine first asks it something. */
class HiredMind extends LedMind {
  private started = false;
  private readonly stopper = new AbortController();
  /** The agent has asked for its first screen. */
  begun = false;

  constructor(
    who: string,
    private readonly start: (mind: HiredMind, request: string) => Promise<void>,
  ) {
    super(who);
  }

  get stopping(): AbortSignal {
    return this.stopper.signal;
  }

  override stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent> {
    if (!this.started) {
      this.started = true;
      this.start(this, requestIn(req)).catch((e: unknown) => this.leave(new ProviderError('server', e instanceof Error ? e.message : String(e), null, 2)));
    }
    return super.stream(req, signal);
  }

  override look(): ReturnType<LedMind['look']> {
    this.begun = true;
    return super.look();
  }

  override over(r: TaskResult): void {
    super.over(r);
    // Stopped by the person: at once, and not after its next few words.
    if (r.status === 'stopped') this.stopper.abort();
  }

  /** It ended with words instead of saying done. They are its last reply, under the same checks as any "done". */
  async close(words: string): Promise<void> {
    for (let tries = 0; tries < 5; tries++) {
      const s = await this.look();
      if (s.over) return;
      await this.reply(JSON.stringify({ actions: [{ do: 'done', summary: words.slice(0, 600) }] }));
    }
    this.leave(new ProviderError('server', `${this.who} ended before the job was finished.`, null, 2));
  }
}

/** The person's words out of the engine's first message, which opens with them. */
function requestIn(req: TurnRequest): string {
  const first = req.messages[0]?.content.find((p) => p.type === 'text');
  const text = first?.type === 'text' ? first.text : '';
  return /^Task: ([\s\S]*?)(?:\n\n|$)/.exec(text)?.[1] ?? text.slice(0, 2000);
}
