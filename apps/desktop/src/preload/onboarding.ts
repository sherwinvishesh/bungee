// The set-up guide's bridge: the Settings channels it needs, and its own few.
// A key passes through here once, on its way to be encrypted, and is never sent back.

import { contextBridge, ipcRenderer } from 'electron';
import { ONBOARD, SETTINGS, type GuideState, type GuideTask, type ModeName, type PermissionView, type Practice } from '../shared/ipc';
import type { KeyCheck, LocalServerView, ModelChoice, ProbeView, PullProgress, SettingsView } from '../shared/models';

contextBridge.exposeInMainWorld('bungee', {
  get: (): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.get),
  local: (): Promise<LocalServerView> => ipcRenderer.invoke(ONBOARD.local),
  setModel: (choice: ModelChoice): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.setModel, { choice: { ...choice } }),
  setKey: (kind: string, key: string, session: boolean): Promise<{ ok: boolean; message: string; view: SettingsView }> =>
    ipcRenderer.invoke(SETTINGS.setKey, { kind: String(kind), key: String(key), session: session === true }),
  test: (): Promise<ProbeView> => ipcRenderer.invoke(SETTINGS.test),
  check: (): Promise<KeyCheck> => ipcRenderer.invoke(SETTINGS.check),
  pull: (model: string): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke(ONBOARD.pull, { model: String(model) }),
  cancelPull: () => ipcRenderer.send(ONBOARD.cancelPull),
  permissions: (): Promise<PermissionView | null> => ipcRenderer.invoke(ONBOARD.permissions),
  openPermission: (pane: string) => ipcRenderer.send(SETTINGS.openPermission, { pane: String(pane) }),
  resetPermissions: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke(SETTINGS.resetPermissions),
  state: (): Promise<GuideState> => ipcRenderer.invoke(ONBOARD.state),
  at: (step: number) => ipcRenderer.send(ONBOARD.at, { at: Number(step) }),
  reveal: () => ipcRenderer.send(ONBOARD.reveal),
  speechDownload: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke(SETTINGS.speechDownload),
  speechCancel: () => ipcRenderer.send(SETTINGS.speechCancel),
  microphone: (): Promise<SettingsView> => ipcRenderer.invoke(ONBOARD.microphone),
  listen: (on: boolean) => ipcRenderer.send(ONBOARD.listen, { on: on === true }),
  practice: (what: Practice): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke(ONBOARD.practice, { what: String(what) }),
  setMode: (mode: ModeName): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.setBehaviour, { mode: String(mode) }),
  finish: (show: boolean): Promise<boolean> => ipcRenderer.invoke(ONBOARD.finish, { show: show === true }),
  later: () => window.close(),
  onHeard: (cb: (text: string) => void) => {
    ipcRenderer.on(ONBOARD.heard, (_e, v: { text: string }) => cb(v.text));
  },
  onTask: (cb: (t: GuideTask) => void) => {
    ipcRenderer.on(ONBOARD.task, (_e, t: GuideTask) => cb(t));
  },
  onSpeechProgress: (cb: (p: { fraction: number }) => void) => {
    ipcRenderer.on(SETTINGS.speechProgress, (_e, p: { fraction: number }) => cb(p));
  },
  onProgress: (cb: (p: PullProgress) => void) => {
    ipcRenderer.on(ONBOARD.progress, (_e, p: PullProgress) => cb(p));
  },
  onChanged: (cb: (v: SettingsView) => void) => {
    ipcRenderer.on(SETTINGS.changed, (_e, v: SettingsView) => cb(v));
  },
});
