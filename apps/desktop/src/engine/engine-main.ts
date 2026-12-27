// The engine's process: an Electron utility process (plain Node, no windows).
// It owns the desktop helper and the model, so a hung app or a slow model can
// never freeze the main process that draws Bungee's windows.

import { rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_SIGHT,
  Engine,
  FileJournalStore,
  JOURNAL_KEEP_TASKS,
  FileTools,
  FreedesktopBin,
  Vault,
  type Bin,
  installNetworkGuard,
  readToken,
  tokenPath,
  Journal,
  LastScreens,
  badRun,
  userExclusions,
  ProviderError,
  type ApprovalAnswer,
  type ApprovalRequest,
  type Approver,
  type EngineEvent,
  type ModelProvider,
  type ProviderInfo,
  type TaskMind,
  type TaskOptions,
} from '@bungee/core';
import { openDoor } from './bench-door';
import { DriverError, HelperDriver, type Target } from '@bungee/driver';
import { AgentProvider, type AgentHost } from '@bungee/agents';
import { createProvider, OllamaProvider, type ProviderConfig } from '@bungee/providers';
import type { EngineConfig, EngineModel, FilesConfig, FromEngine, SnapBackHow, SubmitOptions, SubmitOutcome, TaskReport, ToEngine } from '../shared/engine-protocol';
import type { KeyCheck, ModelStatus, ProbeView } from '../shared/models';
import { checkKey } from './key-check';
import { Jobs } from './jobs';
import { Requests } from './requests';
import { SpeechService } from './speech';

interface ParentPort {
  on(event: 'message', cb: (e: { data: unknown }) => void): void;
  postMessage(msg: unknown): void;
}

const port = (process as unknown as { parentPort: ParentPort }).parentPort;

function send(msg: FromEngine): void {
  port.postMessage(msg);
}

/** Stands in when the chosen model can't be used (no key, no address). Only instant commands run. */
class NoModel implements ModelProvider {
  readonly id = 'none';
  constructor(readonly problem: string) {}
  describe(): ProviderInfo {
    return { id: 'none', label: 'No model', model: 'none', where: 'this-computer', endpoint: 'none', receives: { text: false, screenshots: false, audio: false } };
  }
  probe(): Promise<never> {
    return Promise.reject(new ProviderError('not-running', this.problem));
  }
  stream(): AsyncIterable<never> {
    return {
      [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new ProviderError('not-running', this.problem)) }),
    };
  }
}

/**
 * The engine keeps one of these for its whole life; the model behind it changes when
 * the person picks another in Settings. Never while a task runs, so one task never
 * mixes two models, and never as a fallback: a failing model fails.
 */
class CurrentModel implements ModelProvider {
  inner: ModelProvider & { close?(): Promise<void> } = new NoModel('No model is set up yet. Choose one in Settings.');
  /**
   * Whether this model accepts pictures. Null until known: nothing is sent while unsure.
   * The big vendors' current models do; Ollama says per model; any other server must
   * pass the probe's picture test first.
   */
  private vision: boolean | null = null;
  /** Settles once the lookup above has finished, so a status read after a change is accurate. */
  learning: Promise<void> = Promise.resolve();
  get id(): string {
    return this.inner.id;
  }
  describe(): ProviderInfo {
    const i = this.inner.describe();
    return { ...i, receives: { ...i.receives, screenshots: i.receives.screenshots && this.vision === true } };
  }
  async probe(signal: AbortSignal) {
    const inner = this.inner;
    const c = await inner.probe(signal);
    if (inner === this.inner && typeof c.vision === 'boolean') this.vision = c.vision;
    return c;
  }
  async *stream(req: Parameters<ModelProvider['stream']>[0], signal: AbortSignal) {
    for await (const ev of this.inner.stream(req, signal)) {
      // It answers, so it is there, whatever an earlier look found.
      this.absent = false;
      yield ev;
    }
  }
  get usable(): boolean {
    return !(this.inner instanceof NoModel);
  }

  /** A coding agent keeps a whole task in its own head. Anything else is asked turn after turn, through `stream` above. */
  forTask(): TaskMind | undefined {
    return this.inner.forTask?.();
  }

  /** Why the coding agent that was chosen can't work now, or null. */
  private agentProblem: string | null = null;

  use(m: EngineModel): void {
    const old = this.inner;
    const c: ProviderConfig = { kind: m.choice.kind, model: m.choice.model, ...(m.choice.baseUrl ? { baseUrl: m.choice.baseUrl } : {}), ...(m.choice.contextTokens ? { contextTokens: m.choice.contextTokens } : {}), host: agentHost(m.door) };
    try {
      this.inner = createProvider(c, m.key);
    } catch (e) {
      this.inner = new NoModel((e as Error).message);
    }
    void old.close?.().catch(() => undefined);
    this.vision = m.choice.kind === 'openai' || m.choice.kind === 'anthropic' || m.choice.kind === 'gemini' || this.inner instanceof AgentProvider ? true : null;
    this.relearn();
  }

  /** True when Ollama answered and does not have the chosen model: it was never downloaded, or was deleted. */
  missing = false;
  /** True when Ollama is the chosen brain and nothing answers where it should be. */
  absent = false;

  /** Something was not there when it was last looked for, and may be by now. */
  get wanting(): boolean {
    return this.missing || this.absent || this.agentProblem !== null;
  }

  /** Asks Ollama what the model can do, and if that fails, whether it is downloaded at all. Other kinds: nothing to ask. */
  relearn(): void {
    const inner = this.inner;
    this.missing = false;
    this.absent = false;
    this.agentProblem = null;
    if (inner instanceof AgentProvider) {
      this.learning = inner.problem().then(
        (p) => {
          if (inner === this.inner) this.agentProblem = p;
        },
        (e: unknown) => {
          if (inner === this.inner) this.agentProblem = e instanceof Error ? e.message : String(e);
        },
      );
      return;
    }
    // Ollama lists what each downloaded model can do; a model that is not downloaded stays unknown.
    this.learning =
      inner instanceof OllamaProvider
        ? inner
            .details(AbortSignal.timeout(3000))
            .then((d) => {
              if (inner === this.inner) this.vision = d.capabilities.includes('vision');
            })
            .catch(async () => {
              const name = inner.describe().model;
              const have = await inner.installed(AbortSignal.timeout(3000)).catch(() => null);
              if (inner !== this.inner) return;
              if (!have) this.absent = true;
              else if (!have.some((x) => x.name === name || x.name === `${name}:latest`)) this.missing = true;
            })
        : Promise.resolve();
  }

  status(): ModelStatus {
    const i = this.inner.describe();
    if (this.inner instanceof NoModel) return { label: 'No model', where: 'none', endpoint: '', receives: i.receives, problem: this.inner.problem };
    // Screenshots: only when this model can see. The main process also checks the person's
    // setting and Screen Recording before it says a picture may leave.
    const problem = this.absent
      ? 'Ollama isn’t running on this computer. Open it, or choose another model in Settings › Model.'
      : this.missing
        ? `${i.model} is not downloaded. Download it in Settings › Model, or choose another model.`
        : this.agentProblem;
    return { label: this.inner instanceof AgentProvider ? [i.label, i.model].filter(Boolean).join(' · ') : `${i.model} · ${i.label}`, where: i.where, endpoint: i.endpoint, receives: { text: true, screenshots: this.describe().receives.screenshots, audio: false }, problem };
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
      const { picture, ...plain } = r;
      send({ t: 'approval', id, request: plain });
      void (picture?.() ?? Promise.resolve(null))
        .catch(() => null)
        .then((p) => {
          if (this.waiting.has(id)) send({ t: 'approval-picture', id, picture: p });
        });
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
let journal: Journal | null = null;
/** What Bungee last saw, in memory only, so that a bad run can be reported. Gone when Bungee quits. */
const lastScreens = new LastScreens();
let vault: Vault | null = null;
let fileFolders: string[] = [];
let speech: SpeechService | null = null;

/** The macOS bin, through the helper, which learns where each item went. */
class HelperBin implements Bin {
  constructor(private readonly d: HelperDriver) {}
  put(path: string) {
    return this.d.trash(path);
  }
  restore(binPath: string, to: string) {
    return this.d.untrash(binPath, to);
  }
}

/** The system bin, where Bungee knows how to take things out again. None yet on Windows. */
function systemBin(d: HelperDriver): Bin | null {
  if (process.platform === 'darwin') return new HelperBin(d);
  if (process.platform === 'linux') return new FreedesktopBin(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'));
  return null;
}

function useFiles(f: FilesConfig): void {
  fileFolders = f.folders.slice(0, 20);
  vault?.setLimits({ maxAgeMs: f.vaultDays * 24 * 3600_000, maxBytes: Math.round(f.vaultGb * 1024 ** 3) });
  // Copies past the new limits go now, not at the next replace.
  void vault?.trim().catch(() => undefined);
}
const approver = new WindowApprover();
const model = new CurrentModel();

/** What went wrong inside goes to the log. It can hold a path, so it leaves this process with nothing else. */
function withoutCause<T extends { cause?: string }>(r: T): T {
  if (r.cause === undefined) return r;
  console.error(`A task ended with an unexpected error: ${r.cause}`);
  const { cause: _cause, ...rest } = r;
  return rest as T;
}

function onEvent(e: EngineEvent): void {
  send({ t: 'event', e: e.type === 'task-end' ? { ...e, result: withoutCause(e.result) } : e });
}

/** Stops passing the talk key on, when it is being passed on. */
let talkKeyOff: (() => void) | null = null;

/**
 * Passes the Option key, held or let go on its own in any app, to the main process
 * for push-to-talk. Returns whether the helper may watch it (it needs Input
 * Monitoring or Accessibility); when it may not, the bar listens for Option itself.
 */
async function talkKey(on: boolean): Promise<boolean> {
  const d = driver;
  if (!d) return false;
  if (!on) {
    talkKeyOff?.();
    talkKeyOff = null;
    return false;
  }
  talkKeyOff ??= d.onTalkKey((e) => send({ t: 'talk-key', state: e.state, at: e.at }));
  return d.talkKeyWorks();
}

async function start(c: EngineConfig): Promise<void> {
  config = c;
  // What an agent left behind when Bungee last ended in the middle of a job.
  rmSync(join(c.dataDir, 'agents'), { recursive: true, force: true });
  model.use(c.model);
  speech = new SpeechService({
    modulesDir: c.speechModules,
    modelsDir: join(c.dataDir, 'speech-models'),
    os: c.os,
    onProgress: (p) => send({ t: 'speech-progress', doneBytes: p.doneBytes, totalBytes: p.totalBytes, fraction: p.fraction }),
    ...(c.speechUrlBase ? { urlFor: (file: string) => `${c.speechUrlBase}/${encodeURIComponent(file)}` } : {}),
  });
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
  const store = new FileJournalStore(join(c.dataDir, 'journal', 'journal.jsonl'));
  // No task is running yet, so this is the moment to let the oldest tasks go.
  try {
    store.trim(JOURNAL_KEEP_TASKS);
  } catch (e) {
    console.error(`Could not trim the journal: ${e instanceof Error ? e.message : String(e)}`);
  }
  journal = new Journal(store);
  vault = new Vault({ dir: join(c.dataDir, 'vault') });
  useFiles(c.files);
  const files = new FileTools({ bin: systemBin(d), vault, home: c.homeDir });
  engine = new Engine({ driver: d, model, journal, approver, os: c.os, onEvent, files, onLook: (task, at, snap) => lastScreens.add(task, at, snap) });
  requests = new Requests({ engine, model, front: () => d.snapshot({ maxElements: 1, timeoutMs: 1500 }), os: c.os, taskOptions, letGo: () => jobs.letGo() });
  try {
    const hello = await d.start();
    if (process.env.BUNGEE_BUILD !== 'release' && process.env.BUNGEE_GAUNTLET === '1') {
      openDoor(join(c.dataDir, 'gauntlet.sock'), readToken(tokenPath(c.dataDir)), d);
    }
    const limits = await d.limits().catch(() => []);
    send({ t: 'ready', helper: { version: hello.version, pid: hello.pid, permissions: hello.permissions, limits } });
  } catch (e) {
    send({ t: 'ready', helper: null, problem: (e as Error).message });
  }
}

function taskOptions(o: SubmitOptions): Partial<TaskOptions> & { homeDir: string } {
  return {
    source: o.source,
    homeDir: config?.homeDir ?? homedir(),
    ...(o.spoken ? { spoken: true } : {}),
    ...(o.mode ? { mode: o.mode } : {}),
    ...(o.level ? { level: o.level } : {}),
    ...(o.screenshots ? { sight: { ...DEFAULT_SIGHT, policy: o.screenshots } } : {}),
    ...(o.app ? { appId: o.app } : {}),
    ...(o.excludedApps ? { extraExcludedApps: userExclusions(o.excludedApps.slice(0, 30)) } : {}),
    ...(typeof o.maxCostUsd === 'number' && o.maxCostUsd > 0 ? { maxCostUsd: o.maxCostUsd } : {}),
    ...(typeof o.maxMs === 'number' && o.maxMs > 0 ? { maxMs: o.maxMs } : {}),
    ...(o.alone ? { alone: true } : {}),
    ...(o.retry ? { retry: o.retry } : {}),
    fileFolders,
  };
}

let requests: Requests | null = null;

const jobs = new Jobs();

/** What a coding agent that Bungee starts gets from it. */
function agentHost(door: EngineModel['door']): AgentHost {
  return {
    serve: (job) => door && { command: door.command, args: [...door.args, ...(job ? ['--job', job] : [])] },
    folder: join(config?.dataDir ?? homedir(), 'agents'),
    keep: (job, mind) => jobs.keep(job, mind, false),
  };
}

function submit(text: string, o: SubmitOptions): Promise<SubmitOutcome> {
  return (o.led ? jobs.lead(text, { ...o, led: o.led }, requests!) : requests!.submit(text, o)).then((out) => ('result' in out && out.kind !== 'snap-back' ? { ...out, result: withoutCause(out.result) } : out) as SubmitOutcome);
}

function snapBackNow(h: SnapBackHow): Promise<SubmitOutcome> {
  return requests!.snapBack(h);
}

/**
 * One tiny request, so a key that is wrong, out of credit or not allowed the model shows up
 * when it is saved rather than in the middle of a task. Only those problems count: being
 * offline for a moment is not the key's fault.
 */
async function checkModel(): Promise<KeyCheck> {
  if (!model.usable) return { ok: false, checked: true, message: model.status().problem ?? 'No model is set up.' };
  if (model.inner instanceof AgentProvider) {
    try {
      await model.inner.probe(AbortSignal.timeout(90_000));
      return { ok: true, checked: true, message: '' };
    } catch (e) {
      return { ok: false, checked: true, message: e instanceof Error ? e.message : String(e) };
    }
  }
  return checkKey(model, AbortSignal.timeout(30_000));
}

/** How long the model test may take, and the most the command line can ask for. */
const MODEL_TEST_MS = 90_000;
const MODEL_TEST_MOST_MS = 15 * 60_000;

/** A short test of the chosen model: can it see, use tools, follow a schema, and how fast is it. */
async function probe(askedMs?: number): Promise<ProbeView> {
  // The command line may give it longer: a large model on this computer can take minutes to load.
  const ms = typeof askedMs === 'number' && Number.isFinite(askedMs) ? Math.min(Math.max(Math.round(askedMs), 1000), MODEL_TEST_MOST_MS) : MODEL_TEST_MS;
  const signal = AbortSignal.timeout(ms);
  try {
    const c = await model.probe(signal);
    const words = [
      c.vision === true ? 'it can read images' : c.vision === false ? 'it reads text only' : null,
      c.structuredOutput === 'json-schema' ? 'it follows Bungee’s reply format exactly' : c.structuredOutput === 'json-mode' ? 'it answers in JSON' : 'it may not follow Bungee’s reply format',
      c.firstTokenMs !== null ? `first word in ${c.firstTokenMs} ms` : null,
    ].filter(Boolean);
    return { ok: true, message: `Works: ${words.join(', ')}.`, ...c };
  } catch (e) {
    // Running out of time is not a stop by the person, and "Stopped." would say nothing they could use.
    if (signal.aborted) return { ok: false, message: `The test did not finish within ${Math.round(ms / 1000)} seconds. A model on this computer may still be loading: try again, or give it longer with bungee model test --timeout 300.` };
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

/** Models already downloaded to Ollama on this computer, for the Settings list. */
async function localModels(baseUrl: string | undefined): Promise<{ name: string; bytes: number }[]> {
  const o = new OllamaProvider({ model: 'none', ...(baseUrl ? { baseUrl } : {}) });
  try {
    return await o.installed(AbortSignal.timeout(3000));
  } catch {
    return [];
  } finally {
    void o.close().catch(() => undefined);
  }
}

let pulling: AbortController | null = null;

/**
 * Asks the local Ollama to download a model. Ollama does the downloading; Bungee only
 * passes on its progress, a few times a second at most.
 */
async function pullModel(name: string, baseUrl: string | undefined): Promise<true> {
  if (!/^[\w.:/-]{1,120}$/.test(name)) throw new Error('That is not a model name.');
  if (pulling) throw new Error('A download is already running.');
  const ac = new AbortController();
  pulling = ac;
  const o = new OllamaProvider({ model: name, ...(baseUrl ? { baseUrl } : {}) });
  let last = 0;
  try {
    await o.pull(
      name,
      (fraction, status) => {
        const now = Date.now();
        if (now - last < 250 && fraction < 1) return;
        last = now;
        send({ t: 'pull-progress', model: name, fraction, status });
      },
      ac.signal,
    );
    send({ t: 'pull-progress', model: name, fraction: 1, status: 'success' });
    return true;
  } catch (e) {
    if (ac.signal.aborted) throw new Error('Download stopped. Ollama keeps what it has, so trying again picks up where it left off.', { cause: e });
    throw e;
  } finally {
    pulling = null;
    void o.close().catch(() => undefined);
  }
}

/** A look at the screen under the same rules as the model's: nothing from inside an excluded app or a private window. */
async function look(p: Record<string, unknown>): Promise<unknown> {
  const o = taskOptions({ source: 'agent', ...((p.options as SubmitOptions | undefined) ?? {}), ...(typeof p.app === 'string' && p.app ? { app: p.app } : {}) });
  const seen = await engine!.agentLook({ ...o, screen: { maxElements: 400, maxValueChars: 400 } });
  const snap = seen.snapshot;
  return {
    snapshotId: snap?.id ?? null,
    app: snap?.app ?? null,
    window: snap?.window ?? null,
    elapsedMs: snap?.elapsedMs ?? null,
    count: snap?.elements.length ?? 0,
    secureFocus: snap?.secureFocus ?? false,
    screenLocked: seen.locked,
    text: seen.text,
    elements: p.elements && snap ? snap.elements : undefined,
  };
}

/** A picture of the front window for a connected agent, as a PNG in base64. */
async function agentScreenshot(p: Record<string, unknown>): Promise<unknown> {
  const o = taskOptions({ source: 'agent', ...((p.options as SubmitOptions | undefined) ?? {}), ...(typeof p.app === 'string' && p.app ? { app: p.app } : {}) });
  const got = await engine!.agentScreenshot(o);
  if ('refused' in got) return { refused: got.refused };
  return { png: Buffer.from(got.frame.png).toString('base64'), width: got.frame.width, height: got.frame.height };
}

/** Apps that are open, leaving out Bungee itself and any app Bungee does not look inside. */
async function agentApps(p: Record<string, unknown>): Promise<unknown> {
  const o = taskOptions({ source: 'agent', ...((p.options as SubmitOptions | undefined) ?? {}) });
  const apps = await driver!.apps();
  return apps.filter((a) => !a.isOwn && !engine!.isExcluded(a, o)).map((a) => ({ name: a.name, appId: a.appId, frontmost: a.frontmost }));
}

function intList(v: unknown): number[] {
  return Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n)) : [];
}

/** Push-to-talk needs neither the helper nor a model, so it answers even before the engine is up. */
async function speechCall(m: string, p: Record<string, unknown>): Promise<unknown> {
  if (!speech) throw new Error('The engine has not started.');
  switch (m) {
    case 'speech-status':
      return speech.status();
    case 'speech-download':
      return speech.download();
    case 'speech-cancel-download':
      speech.cancelDownload();
      return true;
    case 'speech-remove':
      return speech.remove();
    case 'speech-prepare':
      return speech.prepare();
    case 'speech-transcribe': {
      const samples = p.samples;
      if (!(samples instanceof Float32Array)) throw new Error('No audio arrived.');
      return speech.transcribe(samples, typeof p.sampleRate === 'number' ? p.sampleRate : 0);
    }
    default:
      throw new Error(`Unknown engine call ${m}.`);
  }
}

/** The newest task, written up without private text, for "Report a bad run". Null before the first task. */
function report(about: { bungee: string; system: string }): TaskReport | null {
  const task = journal?.lastWorkTask();
  if (!journal || !task) return null;
  return { task: task.task, report: badRun({ task, records: journal.store.read(), about, ...lastScreens.of(task.task) }) };
}

async function call(m: string, p: Record<string, unknown>): Promise<unknown> {
  if (m.startsWith('speech-')) return speechCall(m, p);
  if (!engine || !driver) throw new Error('The engine has not started.');
  switch (m) {
    case 'submit':
      return submit(String(p.text ?? ''), p.options as SubmitOptions);
    case 'snap-back':
      return snapBackNow(p.how === 'step' ? { how: 'step' } : p.how === 'to' && typeof p.step === 'number' && Number.isInteger(p.step) && p.step >= 0 ? { how: 'to', step: p.step } : { how: 'task' });
    case 'timeline':
      return engine.timeline();
    case 'report':
      return report({ bungee: String(p.bungee ?? ''), system: String(p.system ?? '') });
    case 'stop':
      await engine.stop((p.reason as 'person') ?? 'person');
      return true;
    case 'resume':
      engine.resume();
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
    case 'led-look':
      return jobs.look(p.job);
    case 'led-reply':
      return jobs.reply(p.job, p.reply);
    case 'led-leave':
      jobs.leave(p.job);
      return true;
    case 'agent-screenshot':
      return agentScreenshot(p);
    case 'agent-apps':
      return agentApps(p);
    case 'set-files':
      useFiles(p as unknown as FilesConfig);
      return true;
    case 'set-model':
      if (engine.busy) throw new Error('Stop the current task before changing the model.');
      model.use(p as unknown as EngineModel);
      await model.learning;
      return model.status();
    case 'model-status':
      // A model that was missing may have been downloaded since: look again.
      if (model.wanting) model.relearn();
      await model.learning;
      return model.status();
    case 'probe-model':
      return probe(typeof (p as { timeoutMs?: unknown } | undefined)?.timeoutMs === 'number' ? (p as { timeoutMs: number }).timeoutMs : undefined);
    case 'check-model':
      return checkModel();
    case 'local-models':
      return localModels(typeof p.baseUrl === 'string' ? p.baseUrl : undefined);
    case 'pull-model':
      return pullModel(String(p.model ?? ''), typeof p.baseUrl === 'string' ? p.baseUrl : undefined);
    case 'cancel-pull':
      pulling?.abort();
      return true;
    case 'talk-key':
      return talkKey(p.on === true);
    case 'quiet-sound':
      return driver.quietSound(p.on === true, typeof p.was === 'object' && p.was !== null ? (p.was as Record<string, unknown>) : null);
    default:
      throw new Error(`Unknown engine call ${m}.`);
  }
}

port.on('message', (ev) => {
  const msg = ev.data as ToEngine;
  switch (msg.t) {
    case 'start':
      // Without this, a journal folder that can't be written would leave everyone waiting for "ready".
      start(msg.config).catch((e: unknown) => {
        console.error(`The engine could not start: ${e instanceof Error ? e.message : String(e)}`);
        process.exit(4);
      });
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
        speech?.close();
        process.exit(0);
      })();
      return;
  }
});
