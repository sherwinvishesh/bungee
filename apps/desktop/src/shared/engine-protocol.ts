// Messages between the main process and the engine's utility process.
// The main process never calls the OS layer or a model itself; it asks the
// engine, which owns the driver helper and the model.

import type { ApprovalLevel, ApprovalRequest, BadRun, EngineEvent, SnapBackResult, TargetPicture, TaskResult } from '@bungee/core';
import type { InputMode, PermissionStatus } from '@bungee/driver';
import type { ModelChoice } from './models';

export type PermissionKind = 'accessibility' | 'screenRecording' | 'inputMonitoring' | 'microphone';

export interface EngineConfig {
  helperPath: string;
  dataDir: string;
  ownPids: number[];
  os: 'mac' | 'win' | 'linux';
  homeDir: string;
  model: EngineModel;
  files: FilesConfig;
  /** A folder whose node_modules holds the speech library; null when this build has none. */
  speechModules: string | null;
  /** Tests only, in a development build: where to download the speech model from instead of its real home. */
  speechUrlBase?: string;
}

/** Push-to-talk's speech model and library, for Settings and the bar. */
export interface SpeechStatus {
  model: { id: string; label: string; licence: string; credit: string; page: string; bytes: number };
  installed: boolean;
  /** Bytes already on disk, for a download that stopped part way. */
  presentBytes: number;
  downloading: boolean;
  loaded: boolean;
  /** Why push-to-talk cannot work in this build or on this computer, if it cannot. */
  problem: string | null;
}

/** What push-to-talk heard and what Bungee makes of it. */
export interface Transcript {
  /** The recogniser's words, unchanged. */
  heard: string;
  /** The words to use: what was heard, or the nearest command when the words were close to one. */
  text: string;
  corrected: boolean;
  /** False when the words should wait in the bar for the person to press Enter. */
  run: boolean;
  ms: number;
}

/** Bungee's file tools: the folders the person approved, and how much snap back keeps of replaced files. */
export interface FilesConfig {
  folders: string[];
  vaultDays: number;
  vaultGb: number;
}

/** The model to use. The key travels only over this private pipe and is never logged. */
export interface EngineModel {
  choice: ModelChoice;
  key: string | null;
  /** How a coding agent that Bungee starts reaches Bungee, or null when that way is not there. */
  door: { command: string; args: string[] } | null;
}

export interface SubmitOptions {
  mode?: InputMode;
  level?: ApprovalLevel;
  /** Whether a screenshot may go with the element list. */
  screenshots?: 'when-needed' | 'never';
  /** 'person' only for words typed or spoken into Bungee's own bar. */
  source: 'person' | 'agent';
  /** The words were spoken, so names in them may be misheard. */
  spoken?: boolean;
  /** Run in this app ("pid:123", a bundle id or a name) instead of the front app. */
  app?: string;
  /** Apps the person added to the built-in excluded list. */
  excludedApps?: string[];
  /** Stop the task when it has cost this many US dollars. */
  maxCostUsd?: number;
  /** Run it only if it is a short command (no model), and never steer a running task with it. */
  instantOnly?: boolean;
  /** A task that stands by itself: refused while another runs, and it neither sees nor leaves any memory of other tasks. */
  alone?: boolean;
  /** Stop the task after this long. */
  maxMs?: number;
  /** The person chose to have the request that was not finished tried again: by another way, or the same way. */
  retry?: 'another' | 'same';
  /** A coding agent thinks for this task, in the model's place. `job` is the name its replies come under. */
  led?: { job: string; who: string };
}

/** What a coding agent that leads a job is shown: the screen to decide on, or how the job ended. */
export interface ShownToAgent {
  say: string;
  png?: string;
  over?: { status: string; summary: string; question?: string };
}

export type SubmitOutcome =
  | { kind: 'instant' | 'model'; result: TaskResult }
  | { kind: 'snap-back'; result: SnapBackResult }
  | { kind: 'steered' }
  /** "Continue" while a task runs or is paused: it carries on as it was. */
  | { kind: 'carried-on' }
  | { kind: 'stopped' }
  | { kind: 'refused'; message: string };

export type ToEngine =
  | { t: 'start'; config: EngineConfig }
  | { t: 'call'; id: number; m: EngineMethod; p: Record<string, unknown> }
  | { t: 'approval-answer'; id: string; answer: 'yes' | 'no' | 'timeout' }
  | { t: 'shutdown' };

/** Snap back the last task, its last step ("undo that"), or back to just after a step. */
export type SnapBackHow = { how: 'task' } | { how: 'step' } | { how: 'to'; step: number };

/** What the `report` call answers: the newest task and its write-up. */
export interface TaskReport {
  task: string;
  report: BadRun;
}

export type EngineMethod = 'submit' | 'snap-back' | 'timeline' | 'report' | 'stop' | 'steer' | 'status' | 'permissions' | 'request-permission' | 'open-settings' | 'set-own-pids' | 'look' | 'read-field' | 'led-look' | 'led-reply' | 'led-leave' | 'agent-screenshot' | 'agent-apps' | 'set-files' | 'set-model' | 'model-status' | 'probe-model' | 'check-model' | 'local-models' | 'pull-model' | 'cancel-pull' | 'talk-key' | 'quiet-sound' | 'resume' | SpeechMethod;

export type SpeechMethod = 'speech-status' | 'speech-download' | 'speech-cancel-download' | 'speech-remove' | 'speech-prepare' | 'speech-transcribe';

export type FromEngine =
  | { t: 'ready'; helper: { version: number; pid: number; permissions: PermissionStatus; limits: string[] } | null; problem?: string }
  | { t: 'reply'; id: number; ok: true; r: unknown }
  | { t: 'reply'; id: number; ok: false; msg: string }
  | { t: 'event'; e: EngineEvent }
  /** The picture is taken separately (see approval-picture), so the prompt is not held up by it. */
  | { t: 'approval'; id: string; request: Omit<ApprovalRequest, 'picture'> }
  | { t: 'approval-picture'; id: string; picture: TargetPicture | null }
  | { t: 'approval-closed'; id: string }
  | { t: 'helper-died'; why: string }
  /** A local model download, as Ollama reports it. */
  | { t: 'pull-progress'; model: string; fraction: number; status: string }
  /** The speech model download, a few times a second at most. */
  | { t: 'speech-progress'; doneBytes: number; totalBytes: number; fraction: number }
  /** The Option key held or let go on its own, in any app, for push-to-talk. Never which other key was pressed. */
  | { t: 'talk-key'; state: 'down' | 'up' | 'cancel'; at: number };

