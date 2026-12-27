// Bungee's main process: windows, the menu-bar icon, the shortcut, the local
// control channel and the lifecycle. It never calls the OS automation layer or a
// model itself; the engine's utility process does that.

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { app, dialog, globalShortcut, ipcMain, Menu, nativeImage, powerSaveBlocker, safeStorage, shell, systemPreferences, Tray, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { AGENT_IDS, AGENT_NAMES, agentPlace, agentState, connectAgent, disconnectAgent } from '@bungee/agents';
import {
  readDoor,
  appReport,
  controlEndpoint,
  ControlServer,
  DEFAULT_EXCLUDED_APPS,
  DEFAULT_LOCAL_MODEL,
  doctor,
  ensurePrivateDir,
  folderMode,
  freeBytesAt,
  installNetworkGuard,
  osKind,
  probeLocal,
  systemVersion,
  tokenPath,
  writeToken,
  type AppReport,
  type NetworkGuard,
  type ApprovalRequest,
  type ControlHandler,
  type TargetPicture,
  type EngineEvent,
  type TaskStatus,
  type Timeline,
  type TaskResult,
  takeSetupMark,
} from '@bungee/core';
import type { PermissionState, PermissionStatus } from '@bungee/driver';
import type { EngineConfig, EngineModel, FilesConfig, SnapBackHow, ShownToAgent, SpeechStatus, SubmitOptions, SubmitOutcome, TaskReport, Transcript } from '../shared/engine-protocol';
import { APPROVE, BAR, ONBOARD, PRACTICE, REPORT, SETTINGS, type ApprovalView, type BarView, type GuideFor, type GuideState, type GuideTask, type PermissionView, type Practice, type ReportSaved, type ReportView, type TimelineRow, type TimelineView, type VoiceResult, type VoiceStart, type VoiceView } from '../shared/ipc';
import { PRACTICE_JOBS } from '../shared/playground';
import { plainAnswer } from '../shared/answer';
import { beyond } from '../shared/measured';
import { KINDS, choiceProblem, cleanUrl, kindInfo, pullable, type AgentsAnswer, type DiagnosticsView, type ExcludedAnswer, type FolderAnswer, type KeyCheck, type LocalServerView, type KeyStatus, type ModelKind, type ModelStatus, type ProbeView, type SettingsView, type VoiceSettingsView } from '../shared/models';
import { KeyStore, NoSecretStore } from './keys';
import { EngineHost, EngineStopped } from './engine-host';
import { appName, asset, dataDir, helperPath, isRelease, playgroundDataDir, speechModuleDir } from './paths';
import { cleanAppName, COST_CAP_RANGE, dataFolderProblem, DEFAULT_SHORTCUT, folderProblem, MAX_EXCLUDED_APPS, MAX_FILE_FOLDERS, prettyShortcut, SettingsStore, type Settings } from './settings';
import { selftestWords, type SelftestReport } from '../shared/selftest';
import { canonicalShortcut, shortcutProblem } from '../shared/shortcut';
import * as check from './validate';
import { pictureView } from './picture';
import { AskLog, buildId, ownBundleId, TCC_SERVICE, type Pane } from './permission-asks';
import { registerScheme } from './pages';
import { ORIGIN } from './page-path';
import { ApprovalWindow, Bar, hardenSessions, OnboardingWindow, Overlays, ReportWindow, SettingsWindow } from './windows';
import { ReportDesk } from './report-desk';
import { settleTwo } from './only-one';
import { givesBack, type Moment } from './bar-keyboard';
import { runSelftest } from './selftest';
import { SentRequests, type SentRequest } from './sent-requests';
import { TalkKeyHold, type TalkKeyState } from './talk-key';

type From = NonNullable<BarView['from']>;

const APPROVAL_ARM_MS = 700;
const APPROVAL_TIMEOUT_MS = 60_000;
/** Longer than the engine's own half-hour cap, so the engine always answers first. */
const TASK_CALL_MS = 31 * 60_000;

let bar: Bar;
let overlays: Overlays;
let tray: Tray | null = null;
let engine: EngineHost;
let control: ControlServer | null = null;
let settings: SettingsStore;
let keys: KeyStore;
let settingsWin: SettingsWindow | null = null;
let reportWin: ReportWindow | null = null;
/** The last task written up, with what Bungee is and runs on. Never the keys, and never sent anywhere. */
const SYSTEMS: Partial<Record<NodeJS.Platform, string>> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };
const writeUp = (): Promise<TaskReport | null> => engine.call('report', { bungee: app.getVersion(), system: `${SYSTEMS[process.platform] ?? process.platform} ${systemVersion()}` }, 5000) as Promise<TaskReport | null>;
const reportDesk = new ReportDesk(writeUp);
let onboardWin: OnboardingWindow | null = null;
let pullListener: ((model: string, fraction: number, status: string) => void) | null = null;
let modelStatus: ModelStatus | null = null;
let view: BarView;
let pendingFrom: From | null = null;
/** How a request was sent, besides its words and who sent it. */
interface Sending {
  preview?: boolean;
  app?: string;
  instantOnly?: boolean;
  spoken?: boolean;
  alone?: boolean;
  maxMs?: number;
  retry?: 'another' | 'same';
  led?: { job: string; who: string };
}
/** The task now running or last run, as it was asked, for the offer to try again. */
let lastRequest: SentRequest<From, Sending> | null = null;
/** Requests sent to the engine and not answered yet: the task that starts says which one it was. */
const sent = new SentRequests<From, Sending>();
/** What the offer in the bar would run again. Kept here, not in the view, so the source can't be changed from the bar. */
let offered: { request: SentRequest<From, Sending>; by: NonNullable<TaskResult['offer']> } | null = null;
const OFFER_WORDS: Record<NonNullable<TaskResult['offer']>, string> = { drive: 'Switch to Drive and try again', another: 'Try another way', again: 'Try again' };
/** The last step did not work, so the next one is another way. */
let missed = false;
const approvals = new Map<string, ApprovalWindow>();
let playground: ChildProcess | null = null;
let shortcutAt = 0;
let lastBarMs: number | null = null;
/** Cold start: from the main process starting to the bar loaded and the engine ready. */
let startupMs: number | null = null;
/** Milliseconds since the main process was created, at each step of starting. */
const startup: Record<string, number> = {};
let jsStartedAt = 0;
function mark(step: string): void {
  const born = app.getAppMetrics().find((m) => m.pid === process.pid)?.creationTime;
  if (!born) return;
  if (startup.js === undefined && jsStartedAt) startup.js = Math.round(jsStartedAt - born);
  startup[step] = Math.round(Date.now() - born);
}
let cleaned = false;

/** The speech model and library, as the engine last reported them. */
let speechState: SpeechStatus | null = null;
/** Between the bar asking to listen and the recording arriving (or being dropped). */
let listening = false;
/** The microphone is allowed to the bar only until then, even if the bar never says it let go. */
let micUntil = 0;
/** Tests only, in a development build: Chromium's fake microphone, playing this WAV file. */
let fakeMic: string | null = null;
const TALK_KEY = process.platform === 'darwin' ? '⌥ Option' : 'Alt';
/** The desktop helper hears the talk key in any app, so the bar does not listen for it itself. */
let talkKeyGlobal = false;
/** When the engine last came up, so one that keeps stopping is not started again and again for the talk key. */
let engineUpAt = 0;
/**
 * Tests only, in a development build. BUNGEE_TEST_TALK_KEY=1: the test plays the talk key held in any app through the
 * control channel. 0: the bar hears it itself, as when the helper can't. Either way the real keyboard is not listened to.
 */
const testTalkKey: 'any-app' | 'here' | null = isRelease ? null : process.env.BUNGEE_TEST_TALK_KEY === '1' ? 'any-app' : process.env.BUNGEE_TEST_TALK_KEY === '0' ? 'here' : null;
/** The talk key held on its own, in any app: listening starts once it has been held a moment. */
const talkHold = new TalkKeyHold({ start: talkStart, release: talkRelease, cancel: talkCancel });

const STATE_WORDS: Record<string, string> = {
  idle: 'Ready',
  looking: 'Looking at the screen',
  thinking: 'Working out the next step',
  acting: 'Doing it',
  asking: 'Waiting for your answer',
  paused: 'Paused',
};

const END_WORDS: Record<TaskStatus, { status: string; tone: BarView['tone'] }> = {
  done: { status: 'Done', tone: 'good' },
  'done-unconfirmed': { status: 'Finished, but I could not confirm it', tone: 'warn' },
  failed: { status: 'Could not finish', tone: 'bad' },
  stopped: { status: 'Stopped', tone: 'neutral' },
  paused: { status: 'Paused', tone: 'warn' },
  'needs-person': { status: 'Needs you', tone: 'warn' },
  limit: { status: 'Stopped at a limit', tone: 'warn' },
  previewed: { status: 'Preview ready', tone: 'neutral' },
};

/** Tests only: the main process refuses every connection off this computer, as the engine does. */
let mainGuard: NetworkGuard | null = null;
/** Bungee is on its way out: windows that close now were not closed by the person. */
let quitting = false;
/** The person was sent to the Screen Recording switch, and it still reads off. */
let sentToScreenRecording = false;

export function startApp(): void {
  jsStartedAt = Date.now();
  if (process.env.BUNGEE_TEST_NETWORK_GUARD === '1') mainGuard = installNetworkGuard();
  app.setName(appName);
  app.setPath('userData', dataDir());
  if (!app.requestSingleInstanceLock()) {
    // Another Bungee is running; it shows its bar when it hears about this launch.
    app.quit();
    return;
  }
  app.enableSandbox();
  if (!isRelease && process.env.BUNGEE_TEST_FAKE_MIC) {
    fakeMic = process.env.BUNGEE_TEST_FAKE_MIC;
    app.commandLine.appendSwitch('use-fake-device-for-media-stream');
    app.commandLine.appendSwitch('use-file-for-fake-audio-capture', `${fakeMic}%noloop`);
    // The sandboxed audio service can't open the test's file; tests only.
    app.commandLine.appendSwitch('disable-features', 'AudioServiceSandbox');
  }
  registerScheme();
  // Opened again while it runs: from Finder, Spotlight or `open` macOS sends `activate` to this
  // copy; started some other way, a second copy hands over through `second-instance`.
  app.on('second-instance', reopened);
  app.on('activate', reopened);
  // Bungee lives in the menu bar, so closing its windows never quits it.
  app.on('window-all-closed', () => undefined);
  app.on('before-quit', (e) => {
    quitting = true;
    if (cleaned) return;
    e.preventDefault();
    void cleanUp().finally(() => {
      cleaned = true;
      app.quit();
    });
  });
  void app.whenReady().then(ready, (e: unknown) => {
    console.error(e);
    app.exit(1);
  });
}

async function ready(): Promise<void> {
  mark('appReady');
  try {
    ensurePrivateDir(dataDir());
  } catch (e) {
    // Say why instead of vanishing, for example when a run as another user made the folder.
    dialog.showErrorBox('Bungee can’t use its data folder', dataFolderProblem(dataDir(), e));
    app.exit(1);
    return;
  }
  // Before anything listens or shows: two Bungees would both do every job.
  if ((await settleTwo(appName)) === 'leave') {
    console.log('Bungee is running already, so this development build makes way for it.');
    app.exit(0);
    return;
  }
  hardenSessions(
    (wc, url) => listening && Date.now() < micUntil && Boolean(bar) && wc === bar.win.webContents && url.startsWith(`${ORIGIN}/bar/`),
  );
  if (process.platform === 'darwin') {
    app.dock?.hide();
    // A small menu, so copy, paste and select all work in Bungee's fields. The default one would add reload and developer tools.
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]));
  } else {
    // Elsewhere copy and paste work without a menu, and the default one would open on Alt.
    Menu.setApplicationMenu(null);
  }
  settings = new SettingsStore(dataDir(), (why) => {
    if (bar) setView({ message: `Couldn’t save your settings: ${why}. They count until Bungee quits.`, tone: 'warn' });
  });
  // A development build started with BUNGEE_DEV_ENV_KEYS=1 may use keys from its environment (tests);
  // they are never written anywhere. A packaged app only uses keys the person saved.
  keys = new KeyStore(dataDir(), safeStorage, !app.isPackaged && process.env.BUNGEE_DEV_ENV_KEYS === '1' ? process.env : null, settings.get().lockKeys);
  // Keys are saved in Bungee's folder unless the person turned on the Keychain lock. Any
  // Keychain prompt (the lock is on, or an earlier version's locked keys move to the file
  // once) is answered now, before the engine starts: Electron stops a helper process whose
  // app stays blocked for about 15 seconds, and a prompt can easily take that long.
  keys.prepare();
  const s = settings.get();
  view = {
    busy: false,
    paused: false,
    status: 'Ready',
    step: '',
    message: '',
    tone: 'neutral',
    mode: s.mode,
    from: null,
    permissions: null,
    shortcut: s.shortcut,
    shortcutProblem: null,
    model: { label: s.model.model || kindInfo(s.model.kind).label, local: s.model.kind === 'ollama', problem: null },
    timeline: null,
    voice: { on: s.talk, ready: false, speakReplies: s.spokenReplies, globalKey: false },
    offer: null,
    asking: false,
    hint: '',
  };
  bar = new Bar();
  bar.keepPill = s.showPill;
  overlays = new Overlays();
  registerIpc();
  makeTray();
  registerShortcut(s.shortcut);
  engine = new EngineHost(engineConfig, { onEvent, onApproval, onApprovalPicture, onApprovalClosed, onProblem, onPullProgress: (m, f, s) => pullListener?.(m, f, s),
    onSpeechProgress: (doneBytes, totalBytes, fraction) => {
      settingsWin?.send(SETTINGS.speechProgress, { doneBytes, totalBytes, fraction });
      onboardWin?.send(SETTINGS.speechProgress, { doneBytes, totalBytes, fraction });
    },
    onReady: () => {
      engineUpAt = Date.now();
      // A new helper knows nothing of what the last one was told, or of what was opened before it was up.
      void tellOwnPids();
      void armTalkKey();
    },
    onExit: talkKeyLost,
    onTalkKey: (state: TalkKeyState) => {
      if (!testTalkKey) talkHold.key(state);
    },
  });
  await startControl();
  mark('control');
  try {
    // One more try if the engine stopped while starting, for example after the computer slept.
    const r = await engine.start().catch((e: unknown) => {
      if (e instanceof Error && /stopped before it was ready/.test(e.message)) return engine.start();
      throw e;
    });
    mark('engine');
    if (r.helper) setPermissions(r.helper.permissions);
    // Said before the first task: on some desktops Esc can't stop Bungee, and a person has to know that.
    if (r.helper?.limits.length) setView({ message: r.helper.limits.join(' '), tone: 'warn' });
    void refreshModelStatus();
    void refreshSpeech();
    // The last task is read back from the journal, so it can still be snapped back after a restart.
    void refreshTimeline();
  } catch (e) {
    onProblem((e as Error).message);
  }
  // The guide covers what the bar would show about missing permissions. After a new install it starts from
  // the beginning, also when an earlier Bungee left its settings here. A new build of an app that was set up
  // before only needs its switches again.
  if (takeSetupMark(dataDir())) settings.update({ onboarded: false, guideAt: 0 });
  const setUp = settings.get().onboarded;
  const guiding = process.env.BUNGEE_SKIP_ONBOARDING !== '1' && (!setUp || view.permissions?.accessibility === 'denied');
  if (guiding) openOnboarding(setUp ? 'switches' : 'setup');
  await bar.loaded.catch(() => undefined);
  mark('bar');
  startupMs = startup.bar ?? Math.round(process.uptime() * 1000);
  // The pill is always there once Bungee is set up, unless the person turned it off. When
  // something is missing it shows anyway, so the person can see why.
  const missing = !view.permissions || view.permissions.accessibility !== 'granted' || Boolean(view.shortcutProblem);
  if (process.argv.includes('--show-bar') || (!guiding && (settings.get().showPill || missing))) void showBar(false);
}

function engineConfig(): EngineConfig {
  return {
    helperPath: helperPath(),
    dataDir: dataDir(),
    ownPids: [process.pid],
    os: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux',
    homeDir: homedir(),
    model: engineModel(),
    files: filesConfig(),
    speechModules: speechModuleDir(),
    ...(!isRelease && process.env.BUNGEE_TEST_SPEECH_URL ? { speechUrlBase: process.env.BUNGEE_TEST_SPEECH_URL } : {}),
  };
}

function filesConfig(): FilesConfig {
  const s = settings.get();
  return { folders: s.fileFolders, vaultDays: s.vaultDays, vaultGb: s.vaultGb };
}

/** Tells a running engine about a change to approved folders or storage. A new engine reads it at start. */
async function applyFiles(): Promise<void> {
  await engine.call('set-files', { ...filesConfig() }, 5000).catch(() => undefined);
}

/** How a coding agent starts Bungee's tools: the command npx left in Bungee's folder. */
function agentDoor(): EngineModel['door'] {
  const d = readDoor(dataDir());
  return d && { command: d.node, args: [d.program, 'mcp', ...(isRelease ? [] : ['--dev'])] };
}

const NO_DOOR = 'Bungee’s own command is missing, and agents need it to reach Bungee. Run this once in a terminal: npx bungee-irci connect';

/** The coding agents here, and which of them can use Bungee. With `change`, connects or disconnects one first. */
async function codingAgents(change?: { agent: (typeof AGENT_IDS)[number]; on: boolean }): Promise<AgentsAnswer> {
  const here = agentPlace(process.env);
  let ok = true;
  let message = '';
  if (change) {
    const name = AGENT_NAMES[change.agent];
    try {
      const door = agentDoor();
      if (change.on && !door) throw new Error(NO_DOOR);
      if (change.on) await connectAgent(change.agent, here, door!);
      else await disconnectAgent(change.agent, here);
      message = change.on ? `${name} can now use Bungee. Start a new session in it and ask for something in an app.` : `${name} can no longer use Bungee.`;
    } catch (e) {
      ok = false;
      message = e instanceof Error ? e.message : String(e);
    }
  }
  return { ok, message, agents: await Promise.all(AGENT_IDS.map((a) => agentState(a, here))) };
}

function engineModel(): EngineModel {
  const choice = settings.get().model;
  // Claude Code works for another app only on a key, so it gets the one for Anthropic.
  const of = choice.kind === 'claude-code' ? 'anthropic' : choice.kind;
  return { choice, key: kindInfo(of).needsKey || of === 'openai-compatible' ? keys.get(of) : null, door: agentDoor() };
}

function showModel(m: ModelStatus): void {
  modelStatus = m;
  const c = settings.get().model;
  setView({ model: { label: m.problem || kindInfo(c.kind).agent ? kindInfo(c.kind).label : c.model, local: m.where === 'this-computer', problem: m.problem } });
  pushSettings();
}

/** A coding agent is asked whether it is there and signed in, which takes it a few seconds. */
const LEARN_MS = 30_000;

async function refreshModelStatus(): Promise<void> {
  try {
    showModel(await engine.call<ModelStatus>('model-status', {}, LEARN_MS));
  } catch {
    // The engine reports its own problems.
  }
}

/** Tells the engine about a new model or key. Refused while a task runs. */
async function applyModel(): Promise<void> {
  showModel(await engine.call<ModelStatus>('set-model', { ...engineModel() }, LEARN_MS));
}

// ---------------------------------------------------------------------------
// The bar's view

function setView(patch: Partial<BarView>): void {
  const wasBusy = view.busy;
  view = { ...view, ...patch };
  bar.update(view);
  if (wasBusy !== view.busy) updateTray();
}

function permissionWord(s: PermissionState): PermissionView['accessibility'] {
  if (s === 'granted' || s === 'not-needed') return 'granted';
  if (s === 'denied' || s === 'not-determined') return 'denied';
  return 'unknown';
}

function setPermissions(p: PermissionStatus): void {
  // Tests only: what the guide does once the switches are on. It changes what is shown, not what the system allows.
  if (!isRelease && process.env.BUNGEE_TEST_PERMISSIONS === 'granted') p = { ...p, accessibility: 'granted', screenRecording: 'granted' };
  setView({ permissions: { accessibility: permissionWord(p.accessibility), screenRecording: permissionWord(p.screenRecording) } });
  pushSettings();
  // Allowed since the engine started: the talk key can now be heard in any app.
  if (!talkKeyGlobal && engine.ready && settings.get().talk && view.permissions?.accessibility === 'granted') void armTalkKey();
}

let askLog: AskLog | null = null;
function asks(): AskLog {
  askLog ??= new AskLog(join(dataDir(), 'permission-asks.json'), buildId(process.execPath) ?? app.getVersion());
  return askLog;
}

/**
 * Asking once is what puts Bungee in the system's list; the system's request
 * has its own button to the pane. So the first press for this build shows the
 * request and nothing else, and later presses ask again and open the pane. The person flips
 * the switch.
 */
async function openPermission(pane: Pane): Promise<void> {
  if (pane === 'screenRecording') sentToScreenRecording = true;
  if (process.platform === 'darwin' && asks().mark(pane)) {
    const asked = await engine.call('request-permission', { kind: pane }, 5000).then(
      () => true,
      () => false,
    );
    if (asked) return;
  } else if (process.platform === 'darwin') {
    // The system does not always list an app after one request. Asking again is silent when it did.
    await engine.call('request-permission', { kind: pane }, 5000).catch(() => undefined);
    // If it is still not listed, it has to be dragged in. Shown first, so the list opens on top.
    if (pane === 'screenRecording' && app.isPackaged) shell.showItemInFolder(join(process.execPath, '..', '..', '..'));
  }
  await engine.call('open-settings', { pane }, 5000);
}

/**
 * For a switch that is on in the list but means nothing, because it was turned
 * on for an older build. Removes only Bungee's own entry for each pane that is
 * still off, then shows the system's request again. It never turns anything on.
 */
async function resetPermissions(): Promise<{ ok: boolean; message: string }> {
  const id = process.platform === 'darwin' ? ownBundleId(process.execPath) : null;
  if (!id) return { ok: false, message: 'Only a Bungee app on a Mac has entries to reset.' };
  // Ask a fresh helper first: the running one can still say "off" for a switch that is on, and
  // resetting that would throw away what the person has just turned on.
  const now = await freshPermissions();
  if (now) setPermissions(now);
  const off = (['accessibility', 'screenRecording'] as const).filter((p) => !now || permissionWord(now[p]) !== 'granted');
  if (off.length === 0) return { ok: true, message: 'Both are on already. Nothing to reset.' };
  for (const pane of off) {
    const done = await new Promise<boolean>((resolve) => {
      execFile('/usr/bin/tccutil', ['reset', TCC_SERVICE[pane], id], { timeout: 10_000 }, (err) => resolve(!err));
    });
    if (!done) return { ok: false, message: 'The system did not remove the old entry. Remove Bungee from the list with the minus button instead.' };
    asks().forget(pane);
  }
  await openPermission(off[0] ?? 'accessibility');
  await refreshPermissions();
  return { ok: true, message: 'Removed the old entry. Turn Bungee on again when the system asks, or in the list.' };
}

/** What macOS says now. Screen Recording is seen only by a new process, so while it reads off the engine is started again. */
async function freshPermissions(): Promise<PermissionStatus | null> {
  const now = await engine.call<PermissionStatus>('permissions', {}, 5000).catch(() => null);
  // Not while anything else is waiting for the engine: a download, a model test or a key check would be lost.
  if (process.platform !== 'darwin' || !now || permissionWord(now.screenRecording) === 'granted' || view.busy || engine.waiting) return now;
  return (await engine.restart().catch(() => null))?.helper?.permissions ?? now;
}

/** The person is back from System Settings: look again, once for each time they were sent there. */
async function backFromSettings(): Promise<void> {
  if (!sentToScreenRecording || quitting || view.busy) return;
  sentToScreenRecording = false;
  const now = await freshPermissions();
  if (now) setPermissions(now);
}

async function refreshPermissions(): Promise<void> {
  try {
    setPermissions(await engine.call<PermissionStatus>('permissions', {}, 5000));
  } catch {
    // The engine reports its own problems.
  }
}

// ---------------------------------------------------------------------------
// Voice

function voiceView(): VoiceView {
  const s = settings.get();
  return { on: s.talk, ready: Boolean(speechState?.installed && !speechState.problem), speakReplies: s.spokenReplies, globalKey: s.talk && talkKeyGlobal };
}

/**
 * Asks the engine to hear the talk key in any app, or to stop when push-to-talk is off.
 * Until it can (the system has not allowed Bungee to watch the keyboard yet), the bar
 * listens for the key itself, while it has the keyboard.
 */
async function armTalkKey(): Promise<void> {
  const on = settings.get().talk;
  let global: boolean;
  if (testTalkKey) global = on && testTalkKey === 'any-app';
  else if (!on && !talkKeyGlobal) global = false;
  else global = (await engine.call<boolean>('talk-key', { on }, 5000).catch(() => false)) && on;
  if (global === talkKeyGlobal) return;
  talkKeyGlobal = global;
  if (!global) dropTalkHold();
  setView({ voice: voiceView() });
}

/** The engine stopped, and the helper with it: the bar listens for the key itself until the engine is back. */
function talkKeyLost(unexpected: boolean): void {
  dropTalkHold();
  if (talkKeyGlobal) {
    talkKeyGlobal = false;
    setView({ voice: voiceView() });
  }
  // People hold the key without asking anything else first, so the engine comes back by itself
  // for it. Not when it stopped soon after starting, so a broken one is not started over and over.
  if (unexpected && !testTalkKey && settings.get().talk && Date.now() - engineUpAt > 30_000) setTimeout(() => void armTalkKey(), 3000);
}

/**
 * Why holding the talk key can't become talk right now, from what Bungee last heard from the engine
 * (so it never waits), or null. Null too when that isn't known yet: starting to listen finds out.
 */
function talkBlocker(): string | null {
  if (!speechState) return null;
  return speechProblem(speechState) ?? (microphoneAccess() === 'denied' ? MIC_DENIED : null);
}

/** The current hold can't be talk, and this is why. Said only when the key is let go on its own. */
let talkRefused: string | null = null;

/** The talk key has been held on its own for a moment, in any app: listen, without taking the keyboard from that app. */
function talkStart(): void {
  if (!settings.get().talk) return;
  // Nothing shows yet: if another key or a click joins (⌥-click, ⌥←), it was a shortcut and stays quiet.
  talkRefused = talkBlocker();
  if (talkRefused) return;
  void bar.show(false);
  bar.talk('start');
}

/** Let go on its own: send what was heard, or say why there was nothing to hear. */
function talkRelease(): void {
  const why = talkRefused;
  talkRefused = null;
  if (why === null) return bar.talk('release');
  void bar.show(false);
  bar.talk({ refused: why });
}

/** Another key or a click joined the talk key: it was a shortcut, not talk. Nothing heard is kept. */
function talkCancel(): void {
  talkRefused = null;
  bar.talk('cancel');
  stopListening();
}

/** The key's reports stopped (the engine or helper went away, or talk was turned off): a hold in progress is dropped, never sent. */
function dropTalkHold(): void {
  talkHold.drop();
  talkRefused = null;
}

async function refreshSpeech(): Promise<SpeechStatus | null> {
  try {
    speechState = await engine.call<SpeechStatus>('speech-status', {}, 5000);
  } catch {
    // The engine reports its own problems.
  }
  setView({ voice: voiceView() });
  pushSettings();
  return speechState;
}

/** The system's microphone permission for Bungee. Reading it never asks. */
function microphoneAccess(): VoiceSettingsView['microphone'] {
  if (fakeMic) return 'granted';
  if (process.platform !== 'darwin' && process.platform !== 'win32') return 'not-needed';
  const st = systemPreferences.getMediaAccessStatus('microphone');
  return st === 'granted' ? 'granted' : st === 'not-determined' ? 'not-determined' : st === 'unknown' ? 'not-needed' : 'denied';
}

function openMicrophoneSettings(): void {
  const url =
    process.platform === 'darwin' ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone' : process.platform === 'win32' ? 'ms-settings:privacy-microphone' : null;
  if (url) void shell.openExternal(url).catch(() => undefined);
}

/** One sentence on who hears the person's voice with the current setup. */
function whoHears(s: Settings): string {
  if (!s.talk) return 'No one: push-to-talk is off, so Bungee never turns on the microphone.';
  const local = 'Only this computer: while you hold the key, your voice becomes text here and the recording is never saved or sent';
  const m = modelStatus;
  if (!m || m.where === 'none') return `${local}.`;
  if (m.where === 'this-computer') return `${local}, and the words stay here too.`;
  const who = m.where === 'local-network' ? `the model server at ${m.endpoint}` : kindInfo(s.model.kind).label;
  return `${local}; the words then go to ${who}, like anything you type.`;
}

function voiceSettings(s: Settings): VoiceSettingsView {
  const sp = speechState;
  return {
    talk: s.talk,
    afterSpeaking: s.afterSpeaking,
    spokenReplies: s.spokenReplies,
    speech: sp ? { ...sp.model, installed: sp.installed, presentBytes: sp.presentBytes, downloading: sp.downloading, problem: sp.problem } : null,
    whoHears: whoHears(s),
    microphone: microphoneAccess(),
    talkKey: TALK_KEY,
  };
}

const sizeWords = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);

const MIC_DENIED = 'Bungee isn’t allowed to use the microphone. Allow it in System Settings, under Privacy & Security, then try again.';

/** Why the speech model can't turn a recording into text yet, or null. */
function speechProblem(sp: SpeechStatus): string | null {
  if (sp.problem) return sp.problem;
  if (sp.downloading) return 'The speech model is still downloading. Settings shows how far it has got.';
  if (!sp.installed) return `Push-to-talk needs the speech model (${sizeWords(sp.model.bytes)}, once). Download it in Settings, under Voice.`;
  return null;
}

const HUSH_WAIT_MS = 250;
/** What was muted while the person talks. Kept here because the engine and its helper can stop in between; a new one puts it back. */
let soundWas: Record<string, unknown> | null = null;

/** Mutes what the computer is playing while the person talks, and puts it back after. */
async function hush(on: boolean): Promise<void> {
  // A test never touches the sound of the computer it runs on.
  if (fakeMic || testTalkKey) return;
  try {
    soundWas = await engine.call<Record<string, unknown> | null>('quiet-sound', { on, was: soundWas }, 3000);
  } catch (e) {
    console.error(`The sound could not be ${on ? 'muted' : 'put back'}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** The microphone is closed, or about to be: nothing more is heard, and the sound comes back. */
function stopListening(): void {
  if (listening) void hush(false);
  listening = false;
  micUntil = 0;
}

/** The person started holding the talk key or the microphone button in the bar. */
async function voiceBegin(): Promise<VoiceStart> {
  const s = settings.get();
  if (!s.talk) return { ok: false, message: 'Push-to-talk is off. Turn it on in Settings, under Voice.' };
  const sp = await refreshSpeech();
  if (!sp) return { ok: false, message: 'Bungee’s engine is still starting. Try again in a moment.' };
  const problem = speechProblem(sp);
  if (problem) return { ok: false, message: problem };
  const mic = microphoneAccess();
  if (mic === 'denied') return { ok: false, message: MIC_DENIED };
  if (mic === 'not-determined' && process.platform === 'darwin') {
    // The system asks once. By the time the person answers they have let go of the key.
    const yes = await systemPreferences.askForMediaAccess('microphone').catch(() => false);
    pushSettings();
    return { ok: false, message: yes ? `Microphone allowed. Hold ${TALK_KEY} again and speak.` : 'Without the microphone, push-to-talk can’t hear you. Typing still works.' };
  }
  listening = true;
  micUntil = Date.now() + 25_000;
  // Before the microphone opens, so what is playing is not taken for the person's words. Never waited for long.
  await Promise.race([hush(true), new Promise((r) => setTimeout(r, HUSH_WAIT_MS))]);
  // Loads the model while the person speaks, so the words come back sooner.
  void engine.call('speech-prepare', {}, 5000).catch(() => undefined);
  return { ok: true };
}

/** The recording, when the key is let go. Turned into text on this computer, then dropped. */
async function voiceEnd(raw: unknown): Promise<VoiceResult> {
  const was = listening;
  stopListening();
  const fail = (message: string): VoiceResult => ({ kind: 'error', heard: '', text: '', corrected: false, message });
  if (!was) return fail('Hold the key again and speak.');
  const a = check.audio(raw);
  if (!a) return fail('Bungee couldn’t use that recording. Try again, or type instead.');
  let t: Transcript;
  try {
    t = await engine.call<Transcript>('speech-transcribe', { samples: a.samples, sampleRate: a.sampleRate }, 60_000);
  } catch (e) {
    return fail((e as Error).message);
  }
  if (!t.heard) return { kind: 'nothing', heard: '', text: '', corrected: false, message: 'Bungee didn’t catch that. Hold the key while you speak, or type instead.' };
  const said = { heard: t.heard, text: t.text, corrected: t.corrected };
  // Trying out the voice in the guide: the words are shown there and start nothing.
  if (guideHears && onboardWin?.alive) {
    onboardWin.send(ONBOARD.heard, { text: t.text });
    return { kind: 'ran', ...said, message: '' };
  }
  if (answerInWords(t.text)) return { kind: 'ran', ...said, message: '' };
  if (t.run && settings.get().afterSpeaking === 'run') {
    submit(t.text, 'bar', { spoken: true }).catch((err: unknown) => setView({ message: (err as Error).message, tone: 'bad', busy: false }));
    return { kind: 'ran', ...said, message: '' };
  }
  const message = t.corrected && !t.run ? 'It sounds like this command. Press Enter if that’s right.' : 'Press Enter to start, or change the words first.';
  return { kind: 'fill', ...said, message };
}

/**
 * A yes or a no on its own, said or typed in the bar while Bungee is asking or offering something. True when it was
 * taken as the answer. A no refuses. A yes in words never approves a step: a video or someone else in the room could
 * have said it, so the prompt says to press Y. It does take up an offer to try again, which goes through the gate
 * like any request.
 */
function answerInWords(text: string): boolean {
  const said = plainAnswer(text);
  if (!said) return false;
  if (approvals.size) {
    for (const [id, w] of approvals) {
      if (said === 'yes') w.note('words');
      else {
        approvals.delete(id);
        engine.answer(id, 'no');
        w.close();
      }
    }
    return true;
  }
  // A question at the end of a task is answered with a new request, so its yes goes on as one.
  if (!offered || !view.offer || view.busy || view.asking) return false;
  if (said === 'yes') takeOffer();
  else {
    offered = null;
    setView({ offer: null });
  }
  return true;
}

/** Bungee was opened again while it runs. It has no Dock icon, so it must show something or it looks dead. */
function reopened(): void {
  // Still starting: it shows what it needs once it is ready.
  if (!bar) return;
  if (onboardWin?.alive) onboardWin.focus();
  else if (settingsWin?.alive) settingsWin.focus();
  else void showBar(true);
}

async function showBar(focus: boolean): Promise<void> {
  await bar.show(focus);
  if (focus && !view.busy) void refreshPermissions();
}

/**
 * Gives the keyboard back to the app the person was in, when the bar has it and should not keep it (bar-keyboard.ts):
 * a key Bungee presses can only reach an app that has the keyboard. True when the bar had it and let it go.
 */
function keyboardBack(moment: Moment): boolean {
  if (!bar || !givesBack(moment, { focused: bar.focused, usedAt: bar.usedAt }, Date.now())) return false;
  bar.release();
  return true;
}

function sentence(s: string): string {
  const t = s.trim();
  return t ? t[0]!.toUpperCase() + t.slice(1) : t;
}

// ---------------------------------------------------------------------------
// Engine events

// Bungee's input is not the person's, so the system does not count it as activity. Without
// this, a task left to run would be stopped part-way by the display sleeping and locking.
let awake: number | null = null;
function keepDisplayAwake(on: boolean): void {
  if (on && awake === null) awake = powerSaveBlocker.start('prevent-display-sleep');
  if (!on && awake !== null) {
    powerSaveBlocker.stop(awake);
    awake = null;
  }
}

/** Whether this task is past what the chosen model usually manages, in words, or empty. */
function tooLong(times: number): string {
  const { kind, model } = settings.get().model;
  return beyond(kind, model, (view.timeline?.rows.length ?? 0) / times) ?? '';
}

/** What the guide shows of a task: the same events, in the few words it needs. */
function guideTask(e: EngineEvent): GuideTask | null {
  switch (e.type) {
    case 'task-start':
      return { type: 'start', request: e.request };
    case 'acting':
      return { type: 'doing', text: e.doing };
    case 'step':
      // No answer in time is not a no: the person has not tried it yet.
      return e.status === 'declined' && e.reason === 'You said no.' ? { type: 'answered', yes: false } : null;
    case 'task-end':
      return { type: 'end', ok: e.result.status === 'done' || e.result.status === 'done-unconfirmed', text: e.result.summary };
    case 'snap-end':
      return { type: 'snapped', ok: e.result.ok, text: e.result.summary };
    default:
      return null;
  }
}

function onEvent(e: EngineEvent): void {
  control?.broadcast({ ev: 'engine', e });
  if (onboardWin?.alive) {
    const t = guideTask(e);
    if (t) onboardWin.send(ONBOARD.task, t);
  }
  switch (e.type) {
    case 'task-start': {
      const by = sent.starter(e.request);
      if (by) pendingFrom = by.from;
      // A task started some other way (a connected agent's single step), or one that stands
      // by itself (a practice task), is never offered again.
      lastRequest = by && !by.how.alone ? by : null;
      missed = false;
      setView({
        busy: true,
        paused: false,
        asking: false,
        hint: '',
        status: 'Starting',
        // What was heard or typed, until the first step: the person sees it was taken right.
        step: `“${e.request}”`,
        message: '',
        tone: 'neutral',
        mode: e.mode,
        from: pendingFrom ?? 'bar',
        timeline: { task: e.task, request: e.request, rows: [], canSnapBack: false, snapping: false, snapped: null },
      });
      keepDisplayAwake(true);
      void bar.show(false);
      keyboardBack('working');
      return;
    }
    case 'state':
      // While paused the last step is not shown: "Pressing enter" would look like where it is stuck.
      if (e.state === 'paused') setView({ paused: true, status: STATE_WORDS.paused!, step: '' });
      else setView({ status: STATE_WORDS[e.state] ?? e.state, ...(view.paused ? { paused: false, message: '' } : {}) });
      return;
    case 'acting':
      // The bar may have been left with the keyboard, by a question nobody answered there or a click on it.
      keyboardBack('working');
      setView({ step: missed ? `That didn’t work. ${e.doing}` : e.doing });
      missed = false;
      // The pointer goes only where there is something to point at: a key press has no place on the screen.
      if (e.points) overlays.point({ rect: e.target?.bounds ?? null, point: e.point ?? null, note: null });
      return;
    case 'step':
      if (e.status === 'previewed') {
        setView({ step: `Would ${e.described}` });
        overlays.point({ rect: e.target?.bounds ?? null, point: e.point ?? null, note: `Would ${e.described}` });
      } else if (e.status === 'refused' || e.status === 'declined') {
        setView({ step: e.status === 'declined' ? 'Skipped, as you said' : 'Bungee won’t do that step', ...(e.reason ? { message: e.reason } : {}) });
      } else if (e.status === 'failed') {
        // One step that did not work is not the end: the model looks again and goes on.
        missed = true;
        setView({ step: 'That didn’t work. Trying another way' });
      } else if (e.status === 'done') {
        setView({ step: e.label ?? sentence(e.described) });
      }
      if (e.step !== null && e.status === 'done' && view.timeline?.task === e.task) {
        const row: TimelineRow = { step: e.step, label: e.label ?? sentence(e.described), mark: e.reversibility ?? 'may-not', why: null, back: null };
        setView({ timeline: { ...view.timeline, rows: [...view.timeline.rows.filter((r) => r.step !== e.step), row] } });
        // Twice the length of a long practice task: by then it is a long one, or it is going badly.
        const hint = view.hint ? '' : tooLong(2);
        if (hint) setView({ hint });
      }
      return;
    case 'note':
      setView({ message: e.text });
      return;
    case 'thought':
      // The model's plan, under the step it is on, until the task ends.
      if (view.busy) setView({ message: e.text });
      return;
    case 'task-end': {
      const w = END_WORDS[e.result.status];
      // Another try is offered, never started: the person chooses it with a click, a key or a spoken yes.
      // Run again as asked the first time: words from the command line or an agent stay theirs, never the person's.
      offered = e.result.offer && lastRequest ? { request: lastRequest, by: e.result.offer } : null;
      const asker = offered?.request.from;
      const offer = offered
        ? { label: `${OFFER_WORDS[offered.by]}${asker === 'bar' ? '' : ` (asked from ${asker === 'command line' ? 'the command line' : 'a connected agent'})`}`, request: offered.request.text, tried: e.result.tried ?? [] }
        : null;
      // A question for the person: the bar opens for the answer, typed or spoken.
      const asking = e.result.status === 'needs-person' && Boolean(e.result.question);
      setView({ busy: false, paused: false, step: '', status: w.status, tone: w.tone, message: e.result.summary, offer, asking, hint: e.result.status === 'failed' || e.result.status === 'limit' ? tooLong(1) : '' });
      keepDisplayAwake(false);
      pendingFrom = null;
      if (modelStatus?.problem) void refreshModelStatus();
      void refreshTimeline();
      // Waiting for the person: an answer, or a yes to the real pointer. Both can be given with Y or N.
      if (asking || (offer && e.result.status === 'needs-person')) void showBar(true);
      return;
    }
    case 'snap-step': {
      const t = view.timeline;
      if (!t || t.task !== e.of) return;
      const r = e.result;
      setView({
        step: `${r.result === 'reversed' || r.result === 'already' || r.result === 'nothing' ? 'Put back' : 'Checked'}: ${r.described}`,
        timeline: { ...t, rows: t.rows.map((row) => (row.step === r.step ? { ...row, back: { result: r.result, reason: r.reason } } : row)) },
      });
      return;
    }
    case 'snap-end': {
      // The summary goes in the timeline when it is showing that task, otherwise under the status line.
      const inTimeline = Boolean(view.timeline && view.timeline.task === e.result.task);
      setView({
        message: inTimeline ? '' : e.result.summary,
        tone: e.result.ok ? 'good' : 'warn',
        status: e.result.ok ? 'Snapped back' : 'Snap back stopped',
        step: '',
        ...(view.timeline && view.timeline.task === e.result.task ? { timeline: { ...view.timeline, snapping: false, snapped: { ok: e.result.ok, summary: e.result.summary } } } : {}),
      });
      void refreshTimeline(true);
      return;
    }
    default:
      return;
  }
}

/** A task that could not be started or finished. When the engine itself went away, onProblem has said so in better words. */
function sayFailed(err: unknown): void {
  if (err instanceof EngineStopped) {
    if (view.busy || !view.message) onProblem(err.message);
    return;
  }
  setView({ message: (err as Error).message, tone: 'bad', busy: false });
}

function onProblem(text: string): void {
  // A step that was under way is not under way any more.
  setView({ message: text, tone: 'bad', ...(view.busy ? { status: 'Stopped', step: '' } : {}), busy: false });
  keepDisplayAwake(false);
  overlays.clear();
  for (const w of approvals.values()) w.close();
  approvals.clear();
  void bar.show(false);
}

async function submit(text: string, from: From, o: Sending = {}): Promise<SubmitOutcome> {
  const s = settings.get();
  if (!view.busy) {
    offered = null;
    if (view.offer) setView({ offer: null });
  }
  // What was typed or said in the bar is sent: the keyboard goes back to the app before anything is done there.
  const had = keyboardBack(from === 'bar' ? 'said' : 'working');
  // Who asked is settled when the task starts: of two requests sent together, only one starts it.
  const answered = sent.add(text, from, o);
  const options: SubmitOptions = {
    // Only words typed into Bungee's own bar are the person's own words.
    source: from === 'bar' ? 'person' : 'agent',
    mode: o.preview ? 'preview' : s.mode,
    level: s.level,
    screenshots: s.screenshots,
    excludedApps: s.excludedApps,
    maxCostUsd: s.maxCostUsd,
    ...(o.app ? { app: o.app } : {}),
    ...(o.instantOnly ? { instantOnly: true } : {}),
    ...(o.spoken ? { spoken: true } : {}),
    ...(o.alone ? { alone: true } : {}),
    ...(o.maxMs ? { maxMs: o.maxMs } : {}),
    ...(o.retry ? { retry: o.retry } : {}),
    ...(o.led ? { led: o.led } : {}),
  };
  try {
    const out = await engine.call<SubmitOutcome>('submit', { text, options }, TASK_CALL_MS);
    if (out.kind === 'refused') {
      setView({ message: out.message, tone: 'warn' });
      // Nothing was started, so the box is theirs again to put it another way.
      if (had && !view.busy) void showBar(true);
    } else if (out.kind === 'steered') setView({ step: `“${text}”` }); // the new words, so the person sees they were taken right
    else if (out.kind === 'carried-on') setView({ step: 'Carrying on.' });
    return out;
  } finally {
    answered();
  }
}

/** Reads the last task back from the journal, so the timeline is right after a restart and after a snap back. */
async function refreshTimeline(keepSnapped = false): Promise<void> {
  const t = await engine.call<Timeline | null>('timeline', {}, 3000).catch(() => undefined);
  if (t === undefined || view.busy) return;
  const snapped = keepSnapped && view.timeline && t && view.timeline.task === t.task ? view.timeline.snapped : null;
  setView({ timeline: t ? toTimelineView(t, snapped) : null });
  updateTray();
}

function toTimelineView(t: Timeline, snapped: TimelineView['snapped']): TimelineView {
  return { task: t.task, request: t.request, rows: t.steps.map((s) => ({ ...s })), canSnapBack: t.canSnapBack, snapping: false, snapped };
}

/** Snap back from the bar, the tray, the command line or a connected agent. It puts back only what Bungee did. */
async function snapBackNow(how: SnapBackHow, from: From): Promise<SubmitOutcome> {
  if (view.busy) return { kind: 'refused', message: 'Bungee is working. Stop it first, then snap back.' };
  pendingFrom = from;
  setView({
    busy: true,
    status: how.how === 'step' ? 'Undoing the last step' : how.how === 'to' ? `Snapping back to step ${how.step}` : 'Snapping back',
    step: '',
    message: '',
    tone: 'neutral',
    from,
    // It can still be tried again after a snap back, but what was tried is history.
    offer: view.offer && { ...view.offer, tried: [] },
    ...(view.timeline ? { timeline: { ...view.timeline, snapping: true, snapped: null } } : {}),
  });
  void bar.show(false);
  try {
    const out = await engine.call<SubmitOutcome>('snap-back', how, TASK_CALL_MS);
    if (out.kind === 'refused') setView({ busy: false, message: out.message, tone: 'warn', status: 'Ready', ...(view.timeline ? { timeline: { ...view.timeline, snapping: false } } : {}) });
    else setView({ busy: false });
    return out;
  } catch (err) {
    setView({ busy: false, message: (err as Error).message, tone: 'bad', ...(view.timeline ? { timeline: { ...view.timeline, snapping: false } } : {}) });
    throw err;
  } finally {
    pendingFrom = null;
    updateTray();
  }
}

async function stopAll(): Promise<void> {
  if (selftest) selftest.stopped = true;
  await engine.stopTask('person');
  overlays.clear();
}

// ---------------------------------------------------------------------------
// Approvals: only the person's own click or key in Bungee's own window counts.

function roleWords(role: string): string {
  return role.replace(/^AX/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
}

function onApproval(id: string, r: Omit<ApprovalRequest, 'picture'>): void {
  const v: ApprovalView = {
    id,
    action: sentence(r.words),
    app: r.app,
    target: r.target ? `${r.target.name || 'An unnamed control'} (${roleWords(r.target.role)})` : null,
    why: r.verdict.why,
    armMs: APPROVAL_ARM_MS,
    timeoutMs: APPROVAL_TIMEOUT_MS,
    speak: settings.get().spokenReplies,
  };
  const w = new ApprovalWindow(v, r.target?.bounds ?? null);
  approvals.set(id, w);
  // Closing the prompt any other way is a no.
  w.win.on('closed', () => {
    if (approvals.get(id) !== w) return;
    approvals.delete(id);
    engine.answer(id, 'no');
  });
}

function onApprovalPicture(id: string, p: TargetPicture | null): void {
  const w = approvals.get(id);
  if (w) w.showPicture(pictureView(id, p));
}

function onApprovalClosed(id: string): void {
  const w = approvals.get(id);
  approvals.delete(id);
  w?.close();
}

function onAnswer(e: IpcMainEvent, raw: unknown): void {
  const m = check.answer(raw);
  if (!m) return;
  const w = approvals.get(m.id);
  if (!w || w.win.isDestroyed()) return;
  const fromWindow = e.sender === w.win.webContents && e.senderFrame === w.win.webContents.mainFrame;
  if (!fromWindow) return;
  if (m.answer === 'yes' && !check.yesCounts({ fromWindow, trusted: m.trusted, sinceShownMs: Date.now() - w.shownAt, armMs: w.view.armMs, focused: w.win.isFocused() })) return;
  approvals.delete(m.id);
  engine.answer(m.id, m.answer);
  w.close();
}

/** Runs the offer to try again, as the person asked it the first time. */
function takeOffer(): void {
  const o = offered;
  if (!o || !view.offer || view.busy) return;
  offered = null;
  // The mode changes where the person can see it, in the bar's mode menu, and stays until they change it back.
  if (o.by === 'drive') settings.update({ mode: 'drive' });
  setView({ ...(o.by === 'drive' ? { mode: 'drive' as const } : {}), offer: null });
  const { text, from, how } = o.request;
  // The yes was the person's, in the bar, whoever asked the first time.
  keyboardBack('said');
  submit(text, from, { ...how, retry: o.by === 'another' ? 'another' : 'same' }).catch(sayFailed);
}

// ---------------------------------------------------------------------------
// Window messages

function registerIpc(): void {
  const fromBar = (e: IpcMainEvent | IpcMainInvokeEvent) => e.sender === bar.win.webContents && e.senderFrame === bar.win.webContents.mainFrame;
  ipcMain.handle(BAR.voiceBegin, (e): Promise<VoiceStart> => (fromBar(e) ? voiceBegin() : Promise.resolve({ ok: false, message: 'Not allowed.' })));
  ipcMain.handle(BAR.voiceEnd, (e, raw: unknown): Promise<VoiceResult> | VoiceResult =>
    fromBar(e) ? voiceEnd(raw) : { kind: 'error', heard: '', text: '', corrected: false, message: 'Not allowed.' },
  );
  ipcMain.on(BAR.voiceCancel, (e) => {
    if (!fromBar(e)) return;
    stopListening();
  });
  ipcMain.on(BAR.submit, (e, raw: unknown) => {
    const t = check.text(raw);
    if (!fromBar(e) || !t || answerInWords(t)) return;
    submit(t, 'bar').catch(sayFailed);
  });
  ipcMain.on(BAR.acceptOffer, (e) => {
    if (fromBar(e)) takeOffer();
  });
  ipcMain.on(BAR.stop, (e) => {
    if (fromBar(e)) void stopAll();
  });
  ipcMain.on(BAR.resume, (e) => {
    if (!fromBar(e) || !view.paused) return;
    keyboardBack('said');
    void engine.call('resume', {}, 3000).catch(() => undefined);
  });
  ipcMain.on(BAR.snapBack, (e, raw: unknown) => {
    const how = check.snapBack(raw);
    if (!fromBar(e) || !how) return;
    keyboardBack('said');
    snapBackNow(how, 'bar').catch(() => undefined);
  });
  ipcMain.on(BAR.hide, (e) => {
    if (fromBar(e)) collapseBar();
  });
  ipcMain.on(BAR.expand, (e) => {
    if (fromBar(e)) void showBar(true);
  });
  ipcMain.on(BAR.resize, (e, raw: unknown) => {
    const l = check.layout(raw);
    if (fromBar(e) && l) bar.setLayout(l);
  });
  ipcMain.on(BAR.setMode, (e, raw: unknown) => {
    const m = check.mode(raw);
    if (!fromBar(e) || !m) return;
    settings.update({ mode: m });
    setView({ mode: m });
  });
  ipcMain.on(BAR.openSettings, (e, raw: unknown) => {
    const p = check.pane(raw);
    if (fromBar(e) && p) void openPermission(p).catch(() => undefined);
  });
  ipcMain.on(BAR.painted, (e) => {
    if (!fromBar(e) || !shortcutAt) return;
    lastBarMs = Date.now() - shortcutAt;
    shortcutAt = 0;
  });
  ipcMain.on(BAR.showSettings, (e) => {
    if (!fromBar(e)) return;
    if (!view.busy) collapseBar();
    openSettingsWindow();
  });
  ipcMain.on(BAR.report, (e) => {
    if (!fromBar(e) || view.busy) return;
    collapseBar();
    void openReportWindow();
  });
  ipcMain.on(APPROVE.answer, onAnswer);
  registerSettingsIpc();
  registerReportIpc();
}

// ---------------------------------------------------------------------------
// Settings

/**
 * Whether keys can be encrypted at rest. On macOS and Windows there is always a store
 * (the Keychain, DPAPI); asking safeStorage there would touch the Keychain just to look,
 * so it is only asked when a key is saved. On Linux the backend says it.
 */
function secretStoreLikely(): boolean {
  if (process.platform !== 'linux') return true;
  try {
    return safeStorage.getSelectedStorageBackend() !== 'basic_text';
  } catch {
    return false;
  }
}

/**
 * The model in use, with what actually leaves: screenshots go only to a model that can
 * see, with Screen Recording on, and while the person has not turned them off.
 */
function whatLeaves(s: Settings): ModelStatus {
  const m = modelStatus ?? { label: s.model.model, where: 'none', endpoint: '', receives: { text: false, screenshots: false, audio: false }, problem: 'Bungee’s engine is starting.' };
  const shots = m.receives.screenshots && s.screenshots !== 'never' && view.permissions?.screenRecording === 'granted';
  return { ...m, receives: { ...m.receives, screenshots: shots } };
}

function settingsView(): SettingsView {
  const s = settings.get();
  const keyStates = Object.fromEntries(KINDS.map((k) => [k.kind, keys.status(k.kind)])) as Record<ModelKind, KeyStatus>;
  return {
    choice: s.model,
    model: whatLeaves(s),
    keys: keyStates,
    secureStorage: secretStoreLikely(),
    lockKeys: keys.isLocked(),
    mode: s.mode,
    level: s.level,
    screenshots: s.screenshots,
    shortcut: prettyShortcut(s.shortcut),
    shortcutKeys: s.shortcut,
    shortcutDefault: prettyShortcut(DEFAULT_SHORTCUT),
    shortcutProblem: shortcutPaused ? null : view.shortcutProblem,
    platform: process.platform,
    permissions: view.permissions,
    version: app.getVersion(),
    dataDir: dataDir(),
    fileFolders: s.fileFolders,
    binAvailable: process.platform === 'darwin' || process.platform === 'linux',
    vaultDays: s.vaultDays,
    vaultGb: s.vaultGb,
    excludedApps: s.excludedApps,
    alwaysExcluded: DEFAULT_EXCLUDED_APPS.map((a) => a.name),
    maxCostUsd: s.maxCostUsd,
    voice: voiceSettings(s),
  };
}

function pushSettings(): void {
  if (!settingsWin && !onboardWin) return;
  const v = settingsView();
  settingsWin?.push(v);
  onboardWin?.send(SETTINGS.changed, v);
}

/** What the guide is open for, and whether what the person says goes to it. */
let guideFor: GuideFor = 'setup';
let guideHears = false;

/**
 * The set-up guide. Closing it part-way is putting it off: Bungee works as far as it is set up, and
 * the guide opens at the same step the next time Bungee starts. The menu-bar menu opens it too.
 */
function openOnboarding(why: GuideFor = 'setup'): void {
  if (onboardWin?.alive) {
    onboardWin.focus();
    return;
  }
  guideFor = why;
  const w = new OnboardingWindow();
  onboardWin = w;
  w.win.on('focus', () => void backFromSettings());
  w.win.on('closed', () => {
    if (onboardWin === w) onboardWin = null;
    guideHears = false;
    // macOS itself offers "Quit & Reopen" half way through the guide.
    if (quitting) return;
    void engine.call('cancel-pull', {}, 2000).catch(() => undefined);
    void engine.call('speech-cancel-download', {}, 3000).catch(() => undefined);
    // The pill takes its place at the bottom of the screen.
    if (settings.get().showPill) void bar.show(false);
  });
  void refreshPermissions();
}

async function localServer(): Promise<LocalServerView> {
  const found = await probeLocal().catch(() => null);
  const suggested = kindInfo('ollama').defaultModel;
  if (!found) return { running: false, server: null, baseUrl: null, version: null, models: [], seeing: [], suggested };
  const server = found.name === 'LM Studio' ? 'lmstudio' : 'ollama';
  return { running: true, server, baseUrl: found.baseUrl ?? null, version: found.version === '?' ? null : found.version, models: found.models, seeing: found.seeing, suggested };
}

function openSettingsWindow(): void {
  if (settingsWin?.alive) {
    settingsWin.focus();
    return;
  }
  const w = new SettingsWindow();
  settingsWin = w;
  w.win.on('focus', () => void backFromSettings());
  w.win.on('closed', () => {
    if (settingsWin === w) settingsWin = null;
    // A window closed while listening for keys must not leave Bungee without its shortcut.
    pauseShortcut(false);
  });
  w.win.on('blur', () => pauseShortcut(false));
  void refreshPermissions().then(pushSettings);
}

/** Opens "Report a bad run" on the newest task. If it is already open on that task, the note stays. */
async function openReportWindow(): Promise<void> {
  if (view.busy) return;
  const open = reportWin;
  if (open?.alive) {
    const another = await reportDesk.take().catch(() => false);
    if (another && open.alive) open.win.webContents.reload();
    open.focus();
    return;
  }
  reportDesk.clear();
  const w = new ReportWindow();
  reportWin = w;
  w.win.on('closed', () => {
    if (reportWin !== w) return;
    reportWin = null;
    reportDesk.clear();
  });
}

function registerReportIpc(): void {
  const own = (e: IpcMainInvokeEvent) => Boolean(reportWin?.owns(e.sender, e.senderFrame));
  ipcMain.handle(REPORT.show, (e, raw: unknown): Promise<ReportView | null> => {
    const note = check.note(raw);
    return own(e) && note !== null ? reportDesk.show(note) : Promise.reject(new Error('Not allowed.'));
  });
  ipcMain.handle(REPORT.save, async (e): Promise<ReportSaved> => {
    if (!own(e) || !reportWin) return Promise.reject(new Error('Not allowed.'));
    const r = await dialog.showOpenDialog(reportWin.win, { title: 'Choose a folder for the report', buttonLabel: 'Save here', properties: ['openDirectory', 'createDirectory'] });
    const folder = r.canceled ? undefined : r.filePaths[0];
    if (!folder) return { cancelled: true };
    try {
      return { path: reportDesk.save(folder) };
    } catch (err) {
      return { problem: `Couldn't save it there: ${(err as Error).message}` };
    }
  });
}

/** Saves the key, encrypted, then hands it to the engine if this provider is in use. The key is never returned. */
async function saveKey(m: check.KeyMsg): Promise<{ ok: boolean; message: string; view: SettingsView }> {
  try {
    if (m.session) keys.setForSession(m.kind, m.key);
    else keys.set(m.kind, m.key);
  } catch (e) {
    const message = e instanceof NoSecretStore ? e.message : 'Bungee could not save the key.';
    return { ok: false, message, view: settingsView() };
  }
  let message = m.session ? 'Key kept until Bungee quits.' : keys.isLocked() ? 'Key saved, locked by your system’s keychain.' : 'Key saved.';
  if (settings.get().model.kind === m.kind) {
    try {
      await applyModel();
    } catch (e) {
      message += ` It will be used from the next task: ${(e as Error).message}`;
    }
  }
  pushSettings();
  return { ok: true, message, view: settingsView() };
}

function registerSettingsIpc(): void {
  // The onboarding window sets the model, its key and permissions through the same channels.
  const own = (e: IpcMainInvokeEvent | IpcMainEvent) => Boolean(settingsWin?.owns(e.sender, e.senderFrame) || onboardWin?.owns(e.sender, e.senderFrame));
  const guide = (e: IpcMainInvokeEvent | IpcMainEvent) => Boolean(onboardWin?.owns(e.sender, e.senderFrame));
  const refuse = () => Promise.reject(new Error('Not allowed.'));
  ipcMain.handle(ONBOARD.local, (e) => (guide(e) ? localServer() : refuse()));
  ipcMain.handle(ONBOARD.pull, async (e, raw: unknown) => {
    const model = (raw as { model?: unknown } | null)?.model;
    if (!guide(e) || !pullable(model)) return refuse();
    const w = onboardWin;
    const off = (m: string, fraction: number, status: string) => w?.send(ONBOARD.progress, { model: m, fraction, status });
    pullListener = off;
    try {
      await engine.call('pull-model', { model }, 6 * 60 * 60 * 1000);
      return { ok: true, message: `${model} is ready.` };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    } finally {
      if (pullListener === off) pullListener = null;
    }
  });
  ipcMain.on(ONBOARD.cancelPull, (e) => {
    if (guide(e)) void engine.call('cancel-pull', {}, 2000).catch(() => undefined);
  });
  ipcMain.handle(ONBOARD.permissions, async (e) => {
    if (!guide(e)) return refuse();
    await refreshPermissions();
    return view.permissions;
  });
  ipcMain.handle(ONBOARD.state, (e): GuideState | Promise<never> => (guide(e) ? { for: guideFor, at: settings.get().guideAt } : refuse()));
  ipcMain.on(ONBOARD.at, (e, raw: unknown) => {
    const at = (raw as { at?: unknown } | null)?.at;
    if (guide(e) && guideFor === 'setup' && typeof at === 'number' && Number.isInteger(at) && at >= 0 && at <= 5) settings.update({ guideAt: at });
  });
  ipcMain.on(ONBOARD.reveal, (e) => {
    // The app itself: three folders up from the program inside it.
    if (guide(e)) shell.showItemInFolder(process.platform === 'darwin' ? resolve(process.execPath, '..', '..', '..') : process.execPath);
  });
  ipcMain.on(ONBOARD.listen, (e, raw: unknown) => {
    const on = (raw as { on?: unknown } | null)?.on;
    if (guide(e) && typeof on === 'boolean') guideHears = on;
  });
  ipcMain.handle(ONBOARD.microphone, async (e) => {
    if (!guide(e)) return refuse();
    const mic = microphoneAccess();
    if (mic === 'not-determined' && process.platform === 'darwin') await systemPreferences.askForMediaAccess('microphone').catch(() => false);
    else if (mic === 'denied') openMicrophoneSettings();
    await refreshSpeech();
    return settingsView();
  });
  ipcMain.handle(ONBOARD.practice, async (e, raw: unknown) => {
    const what = (raw as { what?: unknown } | null)?.what;
    if (!guide(e) || !PRACTICE.includes(what as Practice)) return refuse();
    return practise(what as Practice);
  });
  ipcMain.handle(ONBOARD.finish, async (e, raw: unknown) => {
    if (!guide(e)) return refuse();
    settings.update({ onboarded: true, guideAt: 0 });
    onboardWin?.win.close();
    if ((raw as { show?: unknown } | null)?.show === true) await showBar(true);
    return true;
  });
  ipcMain.handle(SETTINGS.get, (e) => (own(e) ? settingsView() : refuse()));
  ipcMain.handle(SETTINGS.setVoice, async (e, raw: unknown) => {
    const v = check.voice(raw);
    if (!own(e) || !v) return refuse();
    settings.update(v);
    await refreshSpeech();
    if (v.talk !== undefined) await armTalkKey();
    return settingsView();
  });
  ipcMain.handle(SETTINGS.speechDownload, async (e) => {
    if (!own(e)) return refuse();
    const call = engine.call('speech-download', {}, 6 * 60 * 60 * 1000);
    // The engine marks the download as started at once; show it.
    setTimeout(() => void refreshSpeech(), 100);
    try {
      await call;
      return { ok: true, message: `The speech model is ready. Hold ${TALK_KEY} in the bar, or the microphone button, and speak.` };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    } finally {
      await refreshSpeech();
    }
  });
  ipcMain.on(SETTINGS.speechCancel, (e) => {
    if (own(e)) void engine.call('speech-cancel-download', {}, 3000).catch(() => undefined);
  });
  ipcMain.handle(SETTINGS.speechRemove, async (e) => {
    if (!own(e)) return refuse();
    await engine.call('speech-remove', {}, 30_000);
    await refreshSpeech();
    return settingsView();
  });
  ipcMain.on(SETTINGS.openMicrophone, (e) => {
    if (own(e)) openMicrophoneSettings();
  });
  ipcMain.handle(SETTINGS.setShortcut, (e, raw: unknown) => {
    const m = check.shortcut(raw);
    if (!own(e) || !m) return refuse();
    const r = changeShortcut(m.keys);
    return { ...r, view: settingsView() };
  });
  ipcMain.on(SETTINGS.pauseShortcut, (e, raw: unknown) => {
    const paused = (raw as { paused?: unknown } | null)?.paused;
    if (own(e) && typeof paused === 'boolean') pauseShortcut(paused);
  });
  ipcMain.handle(SETTINGS.setModel, async (e, raw: unknown) => {
    const c = check.choice(raw);
    if (!own(e)) return refuse();
    if (!c) throw new Error(choiceProblem((raw as { choice?: unknown } | null)?.choice) ?? 'That model can’t be used. Check its name and address.');
    if (view.busy) throw new Error('Stop the current task before changing the model.');
    settings.update({ model: c });
    await applyModel();
    return settingsView();
  });
  ipcMain.handle(SETTINGS.setKey, (e, raw: unknown) => {
    const k = check.key(raw);
    if (!own(e)) return refuse();
    if (!k) return { ok: false, message: 'That doesn’t look like a key. Paste it again, without spaces or line breaks.', view: settingsView() };
    return saveKey(k);
  });
  ipcMain.handle(SETTINGS.setKeyLock, (e, raw: unknown) => {
    const m = check.keyLock(raw);
    if (!own(e) || !m) return refuse();
    try {
      const r = keys.setLocked(m.on);
      settings.update({ lockKeys: keys.isLocked() });
      const lost = r.dropped > 0 ? ` ${r.dropped === 1 ? 'One key' : `${r.dropped} keys`} could not be unlocked; paste ${r.dropped === 1 ? 'it' : 'them'} again.` : '';
      const message = m.on ? 'Saved keys are now locked by your system’s keychain.' : `Saved keys are now kept in Bungee’s folder, readable only by your account.${lost}`;
      pushSettings();
      return { ok: r.dropped === 0, message, view: settingsView() };
    } catch (err) {
      const message = err instanceof NoSecretStore ? err.message : 'Bungee could not change where keys are kept.';
      return { ok: false, message, view: settingsView() };
    }
  });
  ipcMain.handle(SETTINGS.clearKey, async (e, raw: unknown) => {
    const k = check.kind(raw);
    if (!own(e) || !k) return refuse();
    keys.clear(k);
    if (settings.get().model.kind === k && !view.busy) await applyModel().catch(() => undefined);
    pushSettings();
    return settingsView();
  });
  ipcMain.handle(SETTINGS.check, async (e) => {
    if (!own(e)) return refuse();
    return engine.call<KeyCheck>('check-model', {}, 95_000).catch((): KeyCheck => ({ ok: true, checked: false, message: 'The check did not finish.' }));
  });
  ipcMain.handle(SETTINGS.test, async (e) => {
    if (!own(e)) return refuse();
    const r = await engine.call<ProbeView>('probe-model', {}, 95_000);
    // The test learns whether the model can see, which changes what may leave.
    await refreshModelStatus();
    return r;
  });
  ipcMain.handle(SETTINGS.localModels, (e, raw: unknown) => {
    if (!own(e)) return refuse();
    const given = (raw as { baseUrl?: unknown } | null)?.baseUrl;
    const url = given ? cleanUrl(given) : null;
    if (given && !url) return [];
    return engine.call('local-models', url ? { baseUrl: url } : {}, 5000);
  });
  ipcMain.handle(SETTINGS.setBehaviour, (e, raw: unknown) => {
    if (!own(e)) return refuse();
    const m = check.mode(raw);
    const l = check.level(raw);
    const shots = check.screenshots(raw);
    if (m) {
      settings.update({ mode: m });
      setView({ mode: m });
    }
    if (l) settings.update({ level: l });
    if (shots) settings.update({ screenshots: shots });
    return settingsView();
  });
  ipcMain.on(SETTINGS.openPermission, (e, raw: unknown) => {
    const p = check.pane(raw);
    if (own(e) && p) void openPermission(p).catch(() => undefined);
  });
  ipcMain.handle(SETTINGS.resetPermissions, async (e) => {
    if (!own(e)) return { ok: false, message: '' };
    return resetPermissions().catch(() => ({ ok: false, message: 'Could not reach the helper. Try again in a moment.' }));
  });
  ipcMain.on(SETTINGS.report, (e) => {
    if (own(e)) void openReportWindow();
  });
  ipcMain.on(SETTINGS.openPlayground, (e) => {
    if (own(e)) launchPlayground();
  });
  // Only a folder the person picks in the system's own folder picker is approved.
  ipcMain.handle(SETTINGS.addFolder, async (e): Promise<FolderAnswer> => {
    if (!own(e) || !settingsWin) return refuse();
    const have = settings.get().fileFolders;
    if (have.length >= MAX_FILE_FOLDERS) return { ok: false, message: `Up to ${MAX_FILE_FOLDERS} folders. Remove one first.`, view: settingsView() };
    const r = await dialog.showOpenDialog(settingsWin.win, { title: 'Choose a folder Bungee may organise', buttonLabel: 'Approve folder', properties: ['openDirectory', 'createDirectory'] });
    const picked = r.canceled ? null : r.filePaths[0];
    if (!picked) return { ok: false, view: settingsView() };
    const problem = folderProblem(picked);
    if (problem) return { ok: false, message: problem, view: settingsView() };
    if (have.includes(picked)) return { ok: true, view: settingsView() };
    settings.update({ fileFolders: [...have, picked] });
    await applyFiles();
    return { ok: true, view: settingsView() };
  });
  ipcMain.handle(SETTINGS.removeFolder, async (e, raw: unknown) => {
    const path = (raw as { path?: unknown } | null)?.path;
    if (!own(e) || typeof path !== 'string') return refuse();
    settings.update({ fileFolders: settings.get().fileFolders.filter((f) => f !== path) });
    await applyFiles();
    return settingsView();
  });
  ipcMain.handle(SETTINGS.setExcluded, (e, raw: unknown): ExcludedAnswer => {
    const o = (raw ?? {}) as { add?: unknown; remove?: unknown };
    if (!own(e)) throw new Error('Not allowed.');
    const have = settings.get().excludedApps;
    if (o.remove !== undefined) {
      settings.update({ excludedApps: have.filter((a) => a !== o.remove) });
      return { ok: true, view: settingsView() };
    }
    const name = cleanAppName(o.add);
    if (!name) return { ok: false, message: 'Type an app’s name, like Banking, or its bundle id.', view: settingsView() };
    if (have.some((a) => a.toLowerCase() === name.toLowerCase())) return { ok: true, view: settingsView() };
    if (have.length >= MAX_EXCLUDED_APPS) return { ok: false, message: `Up to ${MAX_EXCLUDED_APPS} apps. Remove one first.`, view: settingsView() };
    settings.update({ excludedApps: [...have, name] });
    return { ok: true, view: settingsView() };
  });
  ipcMain.handle(SETTINGS.setCostCap, (e, raw: unknown) => {
    const usd = (raw as { usd?: unknown } | null)?.usd;
    if (!own(e)) return refuse();
    if (typeof usd === 'number' && Number.isFinite(usd)) settings.update({ maxCostUsd: Math.min(COST_CAP_RANGE.max, Math.max(COST_CAP_RANGE.min, usd)) });
    return settingsView();
  });
  ipcMain.handle(SETTINGS.agents, (e) => (own(e) ? codingAgents() : refuse()));
  ipcMain.handle(SETTINGS.connectAgent, (e, raw: unknown) => {
    const m = own(e) ? check.agent(raw) : null;
    return m ? codingAgents(m) : refuse();
  });
  ipcMain.handle(SETTINGS.diagnostics, (e) => (own(e) ? diagnostics() : refuse()));
  ipcMain.handle(SETTINGS.setStorage, async (e, raw: unknown) => {
    const o = (raw ?? {}) as { days?: unknown; gb?: unknown };
    if (!own(e)) return refuse();
    settings.update({ ...(typeof o.days === 'number' ? { vaultDays: o.days } : {}), ...(typeof o.gb === 'number' ? { vaultGb: o.gb } : {}) });
    await applyFiles();
    return settingsView();
  });
}

// ---------------------------------------------------------------------------
// Shortcut and menu-bar icon

/** The accelerator registered with the system now, if any. */
let shortcutHeld: string | null = null;
/** True while Settings listens for a new shortcut, so the current one doesn't fire. */
let shortcutPaused = false;

function tryRegister(acc: string): boolean {
  try {
    return globalShortcut.register(acc, onShortcut);
  } catch {
    return false;
  }
}

function takenMessage(acc: string): string {
  return `Bungee couldn't use ${prettyShortcut(acc)} because another app already uses it. You can open Bungee from its menu bar icon, or pick another shortcut in Settings.`;
}

function registerShortcut(acc: string): void {
  if (shortcutHeld) globalShortcut.unregister(shortcutHeld);
  shortcutHeld = null;
  const ok = tryRegister(acc);
  if (ok) shortcutHeld = acc;
  setView({ shortcut: prettyShortcut(acc), shortcutProblem: ok ? null : takenMessage(acc) });
}

/** Stops the shortcut while Settings listens for a new one, and brings it back afterwards. */
function pauseShortcut(paused: boolean): void {
  if (paused === shortcutPaused) return;
  shortcutPaused = paused;
  if (paused) {
    if (shortcutHeld) globalShortcut.unregister(shortcutHeld);
    shortcutHeld = null;
  } else if (!shortcutHeld) {
    registerShortcut(settings.get().shortcut);
  }
  pushSettings();
}

/**
 * A new shortcut for the bar, or the default for null. The new one is registered
 * before the old one is let go, so a refusal leaves the current shortcut working.
 */
function changeShortcut(keys: string | null): { ok: boolean; message: string } {
  const platform = process.platform;
  const wanted = keys ?? DEFAULT_SHORTCUT;
  const problem = shortcutProblem(wanted, platform, (a) => prettyShortcut(a, platform));
  if (problem) return { ok: false, message: problem };
  const stored = keys === null ? DEFAULT_SHORTCUT : (canonicalShortcut(wanted, platform) ?? wanted);
  const shown = prettyShortcut(stored, platform);
  const current = settings.get().shortcut;
  const same = canonicalShortcut(current, platform) === canonicalShortcut(stored, platform);
  if (same && shortcutHeld) return { ok: true, message: `The bar already opens with ${shown}.` };
  if (same && !shortcutPaused) {
    // The same keys, which couldn't be registered before: try again.
    registerShortcut(stored);
    return shortcutHeld ? { ok: true, message: `The bar opens with ${shown}.` } : { ok: false, message: takenMessage(stored) };
  }
  if (!tryRegister(stored)) return { ok: false, message: `${shown} is already used by another app. Pick another, or keep ${prettyShortcut(current, platform)}.` };
  if (shortcutHeld && shortcutHeld !== stored) globalShortcut.unregister(shortcutHeld);
  shortcutHeld = stored;
  shortcutPaused = false;
  settings.update({ shortcut: stored });
  setView({ shortcut: shown, shortcutProblem: null });
  updateTray();
  return { ok: true, message: `The bar now opens with ${shown}.` };
}

function onShortcut(): void {
  if (bar.visible && bar.win.isFocused() && bar.panel) {
    collapseBar();
    return;
  }
  shortcutAt = Date.now();
  void showBar(true);
}

/** The panel folds back into the pill, and the keyboard goes back to the app the person was in. */
function collapseBar(): void {
  if (!view.busy) {
    // Esc or a click away: what was shown has been seen, and an offer or a question not taken is let go.
    offered = null;
    setView({ message: '', step: '', status: 'Ready', tone: 'neutral', offer: null, asking: false, hint: '' });
  }
  bar.letGo();
}

/** The pill at the bottom of the screen, kept there or only shown when there is something to see. */
function setShowPill(on: boolean): void {
  settings.update({ showPill: on });
  bar.keepPill = on;
  if (on) void bar.show(false);
  else bar.letGo();
  updateTray();
}

function makeTray(): void {
  const mac = process.platform === 'darwin';
  // macOS tints its icon to suit the menu bar. Other systems show it as it is, so theirs has colours.
  const img = nativeImage.createFromPath(asset(mac ? 'trayTemplate.png' : 'tray.png'));
  if (mac) img.setTemplateImage(true);
  tray = new Tray(img);
  tray.setToolTip(appName);
  updateTray();
}

function updateTray(): void {
  if (!tray) return;
  const pane = (p: Pane) => () => void openPermission(p).catch(() => undefined);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: view.busy ? `Working: ${view.status}` : `${appName} is ready`, enabled: false },
      { type: 'separator' },
      { label: 'Show Bungee', accelerator: settings.get().shortcut, registerAccelerator: false, click: () => void showBar(true) },
      { label: 'Keep the pill on screen', type: 'checkbox', checked: settings.get().showPill, click: (item) => setShowPill(item.checked) },
      { label: 'Stop', enabled: view.busy, click: () => void stopAll() },
      { label: 'Snap back the last task', enabled: !view.busy && view.timeline?.canSnapBack !== false, click: () => void snapBackNow({ how: 'task' }, 'bar').catch(() => undefined) },
      { label: 'Undo the last step', enabled: !view.busy && view.timeline?.canSnapBack !== false, click: () => void snapBackNow({ how: 'step' }, 'bar').catch(() => undefined) },
      { label: 'Report a bad run…', enabled: !view.busy, click: () => void openReportWindow() },
      { type: 'separator' },
      { label: 'Settings…', accelerator: 'CommandOrControl+,', registerAccelerator: false, click: () => openSettingsWindow() },
      { label: settings.get().onboarded ? 'Set up Bungee again…' : 'Finish setting up Bungee…', click: () => openOnboarding('setup') },
      {
        label: 'Permissions',
        submenu: [
          { label: 'Accessibility…', click: pane('accessibility') },
          { label: 'Screen Recording…', click: pane('screenRecording') },
        ],
      },
      { type: 'separator' },
      { label: `Quit ${appName}`, click: () => app.quit() },
    ]),
  );
}

// ---------------------------------------------------------------------------
// The Playground: Bungee's own binary with a flag, as a separate process.

let practiceScene: string | null = null;

/** Opens the practice app at a scene, and waits until the scene is up. */
async function openPractice(scene: string): Promise<number> {
  const up = playground?.pid && playground.exitCode === null && playground.signalCode === null ? playground.pid : null;
  if (up && practiceScene === scene) return up;
  if (up) await playgroundGone();
  const since = Date.now();
  const { pid, stateLog } = launchPlayground(scene);
  practiceScene = scene;
  // The practice app writes down which scene it shows as soon as it shows it.
  while (Date.now() - since < 10_000) {
    const shown = await stat(stateLog).then((s) => s.mtimeMs >= since - 50, () => false);
    if (shown) {
      await new Promise((r) => setTimeout(r, 500));
      return pid;
    }
    if (playground?.pid !== pid) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  practiceScene = null;
  throw new Error('The practice app did not open.');
}

/** One practice job. The guide hears how it goes through the task's own events. */
async function practise(what: Practice): Promise<{ ok: boolean; message: string }> {
  if (view.busy) return { ok: false, message: 'Bungee is still busy with the last one.' };
  try {
    if (what === 'back') {
      const out = await snapBackNow({ how: 'task' }, 'bar');
      return out.kind === 'refused' ? { ok: false, message: out.message } : { ok: true, message: '' };
    }
    const { scene, words } = PRACTICE_JOBS[what];
    const pid = await openPractice(scene);
    const out = await submit(words, 'bar', { app: `pid:${pid}`, alone: true });
    return out.kind === 'refused' ? { ok: false, message: out.message } : { ok: true, message: '' };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}

function launchPlayground(scene?: string, page?: string): { pid: number; stateLog: string } {
  const stateLog = join(playgroundDataDir(), 'state.jsonl');
  if (playground?.pid && playground.exitCode === null && playground.signalCode === null) return { pid: playground.pid, stateLog };
  // Where Linux does not let Chromium build its sandbox, the AppImage starts Bungee without one. A second process without the switch would not start at all.
  const same = process.platform === 'linux' && process.argv.includes('--no-sandbox') ? ['--no-sandbox'] : [];
  const args = [...(process.defaultApp ? [app.getAppPath()] : []), ...same, '--playground', `--state-log=${stateLog}`, ...(scene ? [`--scene=${scene}`] : []), ...(page ? [`--page=${page}`] : [])];
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.execPath, args, { stdio: 'ignore', env });
  playground = child;
  child.once('exit', () => {
    if (playground === child) playground = null;
    void tellOwnPids();
  });
  void tellOwnPids();
  return { pid: child.pid ?? -1, stateLog };
}

function closePlayground(): void {
  if (playground && playground.exitCode === null) playground.kill();
  playground = null;
}

/** Closes the Playground and waits for its process to end, so the next one can start. */
async function playgroundGone(): Promise<void> {
  const child = playground;
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise<void>((r) => child.once('exit', () => r()));
  child.kill();
  const force = setTimeout(() => child.kill('SIGKILL'), 5000);
  await gone;
  clearTimeout(force);
}

/** The selftest now running, and whether the person has stopped it. */
let selftest: { stopped: boolean } | null = null;

/** Ten practice tasks with the person's own model and settings, judged by code. */
async function selftestNow(): Promise<SelftestReport & { text: string }> {
  if (selftest) throw new Error('A selftest is already running.');
  if (view.busy) throw new Error('Bungee is working on a task. Wait for it to finish, or stop it.');
  if (!modelStatus || modelStatus.problem) throw new Error(modelStatus?.problem ?? 'No model is set up yet.');
  if (settings.get().mode === 'preview') throw new Error('Bungee is set to preview, so it would only describe the practice tasks. Switch first: bungee mode background');
  const allowed = await engine.call<PermissionStatus>('permissions', {}, 5000).catch(() => null);
  if (allowed?.accessibility === 'denied') throw new Error('Bungee needs Accessibility before it can do anything. Turn it on with: bungee permissions open accessibility');
  const mine = { stopped: false };
  selftest = mine;
  try {
    const report = await runSelftest({
      model: modelStatus.label,
      open: async (url) => {
        await playgroundGone();
        const { pid } = launchPlayground(undefined, url);
        await tellOwnPids();
        return { pid };
      },
      close: playgroundGone,
      submit: (words, o) => submit(words, 'command line', { ...o, alone: true }),
      stopped: () => mine.stopped,
      tell: (e) => control?.broadcast({ ev: 'selftest', ...e }),
    });
    return { ...report, text: selftestWords(report) };
  } finally {
    selftest = null;
  }
}

async function tellOwnPids(): Promise<void> {
  if (!engine.ready) return;
  await engine.call('set-own-pids', { pids: [process.pid], playground: playground?.pid ? [playground.pid] : [] }).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// The local control channel, for the CLI, the MCP server and tests. It can never approve.

/** Test mode only: what the network guards in this process and the engine refused, or null when they are off. */
async function networkGuardReport(): Promise<{ refused: string[]; allowedHere: string[] } | null> {
  const s = engine.ready ? await engine.call<{ networkGuard?: { refused: string[] } | null }>('status', {}, 1000).catch(() => null) : null;
  const inEngine = s?.networkGuard ?? null;
  if (!inEngine && !mainGuard) return null;
  return { refused: [...(mainGuard?.refused ?? []), ...(inEngine?.refused ?? [])], allowedHere: [...new Set(mainGuard?.allowed ?? [])].slice(-20) };
}

/** What `bungee status` shows, and what the diagnostics page reads. */
async function statusReport(): Promise<Record<string, unknown>> {
  return {
  app: appName,
  version: app.getVersion(),
  pid: process.pid,
  engine: engine.pid,
  busy: view.busy,
  state: view.status,
  helper: engine.ready?.helper ?? null,
  problem: engine.ready?.problem ?? null,
  bar: { visible: bar.visible, lastShowMs: lastBarMs },
  startupMs,
  startup,
  shortcut: { keys: view.shortcut, problem: view.shortcutProblem },
  playground: playground?.pid ?? null,
  mode: settings.get().mode,
  level: settings.get().level,
  model: modelStatus,
  secureStorage: secretStoreLikely(),
  networkGuard: await networkGuardReport(),
  speech: speechState ? speechState.installed : null,
  // What is waiting for the person's answer. Seeing it is not answering it: nothing here can approve.
  asking: [...approvals.values()].map((w) => ({ action: w.view.action, target: w.view.target })),
  };
}

/** The same checks as `bungee doctor`, read from inside the app. */
async function diagnostics(): Promise<DiagnosticsView> {
  const dir = dataDir();
  const checks = await doctor({
    os: osKind(),
    osVersion: systemVersion(),
    arch: process.arch,
    dataDir: dir,
    defaultLocalModel: DEFAULT_LOCAL_MODEL,
    dataDirMode: () => folderMode(dir),
    hasToken: () => true,
    freeBytes: () => freeBytesAt(dir),
    app: async () => appReport(await statusReport(), await engine.call<AppReport['permissions']>('permissions', {}, 5000).catch(() => null)),
    localServer: () => probeLocal(),
    speech: async () => (await refreshSpeech())?.installed ?? null,
  });
  return { version: app.getVersion(), checks };
}

const handlers: Record<string, ControlHandler> = {
  status: () => statusReport(),
  run: async (p, ctx) => {
    const t = check.text(p);
    if (!t) throw new Error('Say what Bungee should do.');
    return submit(t, ctx.client === 'mcp' ? 'connected agent' : 'command line', {
      preview: p.preview === true,
      instantOnly: p.instantOnly === true,
      ...(typeof p.app === 'string' && p.app ? { app: p.app } : {}),
    });
  },
  stop: async () => {
    await stopAll();
    return true;
  },
  'snap-back': (p, ctx) => {
    const how = check.snapBack(p);
    if (!how) throw new Error('Say how far: the whole task, the last step, or back to a step number.');
    return snapBackNow(how, ctx.client === 'mcp' ? 'connected agent' : 'command line');
  },
  timeline: () => engine.call('timeline', {}, 3000),
  report: async (p, ctx) => {
    if (ctx.client === 'mcp') throw new Error('Only the person can report a bad run, with: bungee report');
    if (view.busy) throw new Error('Bungee is working. Try again when it has finished.');
    const note = check.note(p);
    if (note === null) throw new Error('That note is too long.');
    // Its own desk, so that this never changes what an open window is showing.
    return new ReportDesk(writeUp).show(note);
  },
  steer: (p) => {
    const t = check.text(p);
    if (!t) throw new Error('Say how to change course.');
    return engine.call('steer', { text: t, from: 'agent' });
  },
  subscribe: (_p, ctx) => {
    ctx.subscribe();
    return true;
  },
  look: (p) => engine.call('look', { ...(typeof p.app === 'string' ? { app: p.app } : {}), elements: p.elements === true, options: agentOptions() }, 10_000),
  /**
   * A job that a connected agent leads: it thinks, and Bungee looks, checks, asks the person and acts.
   * Answered with the first screen. The job itself goes on until the agent says it is finished.
   */
  begin: async (p, ctx) => {
    const t = check.text(p);
    if (!t) throw new Error('Say what the job is.');
    const job = randomUUID();
    const who = typeof p.who === 'string' && p.who.trim() ? p.who.trim().slice(0, 60) : 'A connected agent';
    const going = submit(t, 'connected agent', { preview: p.preview === true, ...(typeof p.app === 'string' && p.app ? { app: p.app } : {}), led: { job, who } });
    const leave = () => void engine.call('led-leave', { job }).catch(() => undefined);
    ctx.onClose(leave);
    going.catch(() => undefined);
    // The engine has the job by now: it takes calls in the order they were sent.
    return { job, ...(await engine.call<ShownToAgent>('led-look', { job }, TASK_CALL_MS)) };
  },
  /** The first screen of a job that Bungee gave to an agent, or the newest one again. */
  'led-look': (p) => engine.call('led-look', { job: String(p.job ?? '') }, TASK_CALL_MS),
  /** The agent's next steps, in the words of Bungee's own model. Answered with the screen after them, or the end of the job. */
  'led-reply': (p) => {
    if (typeof p.reply !== 'string' || !p.reply) throw new Error('Say which steps to take.');
    return engine.call('led-reply', { job: String(p.job ?? ''), reply: p.reply }, TASK_CALL_MS);
  },
  screenshot: (p) => engine.call('agent-screenshot', { ...(typeof p.app === 'string' ? { app: p.app } : {}), options: agentOptions() }, 15_000),
  apps: () => engine.call('agent-apps', { options: agentOptions() }, 5000),
  permissions: () => engine.call('permissions', {}, 5000),
  'permissions-open': async (p) => {
    const pane = check.pane(p);
    if (!pane) throw new Error('Name accessibility or screenRecording.');
    await openPermission(pane);
    return true;
  },
  mode: (p) => {
    const m = check.mode(p);
    if (m) {
      settings.update({ mode: m });
      setView({ mode: m });
    }
    return settings.get().mode;
  },
  /** The model choice (never a key). With kind and model, switches to it. */
  model: async (p) => {
    if (typeof p.kind === 'string') {
      const c = check.choice({ choice: p });
      if (!c) throw new Error('Name a provider (ollama, openai, anthropic, gemini or openai-compatible) and a model, or a coding agent (codex, claude-code or antigravity).');
      if (view.busy) throw new Error('Stop the current task before changing the model.');
      settings.update({ model: c });
      await applyModel();
    }
    return { choice: settings.get().model, status: modelStatus, key: keys.status(settings.get().model.kind) };
  },
  // `--timeout` on the command line reaches the test itself, a little short of the wait there, so the
  // answer (or "did not finish within…") comes from the test and not from the wait running out.
  'model-test': (p) => {
    const asked = typeof (p as { timeoutMs?: unknown } | null)?.timeoutMs === 'number' ? Math.max(1000, (p as { timeoutMs: number }).timeoutMs - 2000) : null;
    return engine.call('probe-model', asked ? { timeoutMs: asked } : {}, (asked ?? 90_000) + 5_000);
  },
  // A key from the command line (read from its keyboard or a pipe). The answer never contains it.
  key: async (p) => {
    if (p.remove === true) {
      const k = check.kind(p);
      if (!k) throw new Error('Name a provider: openai, anthropic, gemini or openai-compatible.');
      keys.clear(k);
      if (settings.get().model.kind === k && !view.busy) await applyModel().catch(() => undefined);
      pushSettings();
      return { message: 'Key removed.', key: keys.status(k) };
    }
    const m = check.key(p);
    if (!m) throw new Error('That doesn’t look like an API key, or the provider is not one of openai, anthropic, gemini or openai-compatible.');
    const r = await saveKey(m);
    if (!r.ok) throw new Error(r.message);
    return { message: r.message, key: keys.status(m.kind) };
  },
  playground: (p) => launchPlayground(typeof p.scene === 'string' ? p.scene : undefined),
  'playground-close': async () => {
    // Answered once it is really gone: a new one started before that finds the old one's lock and shows nothing.
    await playgroundGone();
    return true;
  },
  selftest: (_p, ctx) => {
    if (ctx.client === 'mcp') throw new Error('Only the person can start the selftest, with: bungee selftest');
    return selftestNow();
  },
  'show-bar': async () => {
    shortcutAt = Date.now();
    await showBar(true);
    return true;
  },
  'hide-bar': () => {
    bar.hide();
    return true;
  },

  'read-field': (p) => {
    if (typeof p.snapshotId !== 'string' || typeof p.ref !== 'string') throw new Error('read-field needs a snapshotId and a ref from bungee look.');
    return engine.call('read-field', { target: { snapshotId: p.snapshotId, ref: p.ref } });
  },
  quit: () => {
    setTimeout(() => app.quit(), 50);
    return true;
  },
};

// Tests only, in a development build started with BUNGEE_TEST_TALK_KEY=1: the talk key, as the helper would report it.
if (testTalkKey === 'any-app') {
  handlers['test-talk-key'] = (p) => {
    if (p.state !== 'down' && p.state !== 'up' && p.state !== 'cancel') throw new Error('test-talk-key needs a state: down, up or cancel.');
    talkHold.key(p.state);
    return true;
  };
}

/** The person's settings, for what a connected agent or the command line may see and do. Never the person's own words. */
function agentOptions(preview = false): SubmitOptions {
  const s = settings.get();
  return { source: 'agent', mode: preview ? 'preview' : s.mode, level: s.level, screenshots: s.screenshots, excludedApps: s.excludedApps, maxCostUsd: s.maxCostUsd };
}

async function startControl(): Promise<void> {
  const dir = dataDir();
  try {
    const token = writeToken(tokenPath(dir));
    const server = new ControlServer({ endpoint: controlEndpoint(dir), token, handlers });
    await server.listen();
    control = server;
  } catch (e) {
    setView({ message: `The command line can't reach Bungee: ${(e as Error).message}`, tone: 'warn' });
  }
}

// ---------------------------------------------------------------------------

async function cleanUp(): Promise<void> {
  globalShortcut.unregisterAll();
  keepDisplayAwake(false);
  for (const w of approvals.values()) w.close();
  approvals.clear();
  closePlayground();
  if (settingsWin?.alive) settingsWin.win.destroy();
  if (reportWin?.alive) reportWin.win.destroy();
  await control?.close().catch(() => undefined);
  await engine?.quit().catch(() => undefined);
  overlays?.destroy();
  tray?.destroy();
  tray = null;
}
