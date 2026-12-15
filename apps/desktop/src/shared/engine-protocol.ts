// Messages between the main process and the engine's utility process.
// The main process never calls the OS layer or a model itself; it asks the
// engine, which owns the driver helper and the model.

import type { ApprovalLevel, ApprovalRequest, EngineEvent, TaskResult } from '@bungee/core';
import type { InputMode, PermissionStatus } from '@bungee/driver';

export type PermissionKind = 'accessibility' | 'screenRecording' | 'inputMonitoring' | 'microphone';

export interface EngineConfig {
  helperPath: string;
  dataDir: string;
  ownPids: number[];
  os: 'mac' | 'win' | 'linux';
  homeDir: string;
}

export interface SubmitOptions {
  mode?: InputMode;
  level?: ApprovalLevel;
  /** 'person' only for words typed or spoken into Bungee's own bar. */
  source: 'person' | 'agent';
  /** Run in this app ("pid:123", a bundle id or a name) instead of the front app. */
  app?: string;
}

export type SubmitOutcome =
  | { kind: 'instant' | 'model'; result: TaskResult }
  | { kind: 'steered' }
  | { kind: 'stopped' }
  | { kind: 'refused'; message: string };

export type ToEngine =
  | { t: 'start'; config: EngineConfig }
  | { t: 'call'; id: number; m: EngineMethod; p: Record<string, unknown> }
  | { t: 'approval-answer'; id: string; answer: 'yes' | 'no' | 'timeout' }
  | { t: 'shutdown' };

export type EngineMethod = 'submit' | 'stop' | 'steer' | 'status' | 'permissions' | 'request-permission' | 'open-settings' | 'set-own-pids' | 'look' | 'read-field' | 'helper-call';

export type FromEngine =
  | { t: 'ready'; helper: { version: number; pid: number; permissions: PermissionStatus } | null; problem?: string }
  | { t: 'reply'; id: number; ok: true; r: unknown }
  | { t: 'reply'; id: number; ok: false; msg: string }
  | { t: 'event'; e: EngineEvent }
  | { t: 'approval'; id: string; request: ApprovalRequest }
  | { t: 'approval-closed'; id: string }
  | { t: 'helper-died'; why: string };

