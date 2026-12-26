// The Settings window's bridge: only its own channels, with plain values only.
// A key passes through here once, on its way to be saved, and is never sent back.

import { contextBridge, ipcRenderer } from 'electron';
import { SETTINGS } from '../shared/ipc';
import type { AgentsAnswer, DiagnosticsView, ExcludedAnswer, FolderAnswer, KeyCheck, ModelChoice, ProbeView, SettingsView } from '../shared/models';

contextBridge.exposeInMainWorld('bungee', {
  get: (): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.get),
  setModel: (choice: ModelChoice): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.setModel, { choice: { ...choice } }),
  setKey: (kind: string, key: string, session: boolean): Promise<{ ok: boolean; message: string; view: SettingsView }> =>
    ipcRenderer.invoke(SETTINGS.setKey, { kind: String(kind), key: String(key), session: session === true }),
  clearKey: (kind: string): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.clearKey, { kind: String(kind) }),
  setKeyLock: (on: boolean): Promise<{ ok: boolean; message: string; view: SettingsView }> => ipcRenderer.invoke(SETTINGS.setKeyLock, { on: on === true }),
  test: (): Promise<ProbeView> => ipcRenderer.invoke(SETTINGS.test),
  check: (): Promise<KeyCheck> => ipcRenderer.invoke(SETTINGS.check),
  localModels: (baseUrl: string): Promise<{ name: string; bytes: number }[]> => ipcRenderer.invoke(SETTINGS.localModels, { baseUrl: String(baseUrl ?? '') }),
  setBehaviour: (b: { mode?: string; level?: string; screenshots?: string }): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.setBehaviour, { mode: b.mode, level: b.level, screenshots: b.screenshots }),
  openPermission: (pane: string) => ipcRenderer.send(SETTINGS.openPermission, { pane: String(pane) }),
  resetPermissions: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke(SETTINGS.resetPermissions),
  openPlayground: () => ipcRenderer.send(SETTINGS.openPlayground),
  report: () => ipcRenderer.send(SETTINGS.report),
  addFolder: (): Promise<FolderAnswer> => ipcRenderer.invoke(SETTINGS.addFolder),
  removeFolder: (path: string): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.removeFolder, { path: String(path) }),
  setStorage: (s: { days: number; gb: number }): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.setStorage, { days: Number(s.days), gb: Number(s.gb) }),
  excludeApp: (name: string): Promise<ExcludedAnswer> => ipcRenderer.invoke(SETTINGS.setExcluded, { add: String(name ?? '') }),
  includeApp: (name: string): Promise<ExcludedAnswer> => ipcRenderer.invoke(SETTINGS.setExcluded, { remove: String(name ?? '') }),
  setCostCap: (usd: number): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.setCostCap, { usd: Number(usd) }),
  agents: (): Promise<AgentsAnswer> => ipcRenderer.invoke(SETTINGS.agents),
  connectAgent: (agent: string, on: boolean): Promise<AgentsAnswer> => ipcRenderer.invoke(SETTINGS.connectAgent, { agent: String(agent), on: on === true }),
  diagnostics: (): Promise<DiagnosticsView> => ipcRenderer.invoke(SETTINGS.diagnostics),
  setVoice: (v: { talk?: boolean; afterSpeaking?: string; spokenReplies?: boolean }): Promise<SettingsView> =>
    ipcRenderer.invoke(SETTINGS.setVoice, {
      ...(typeof v.talk === 'boolean' ? { talk: v.talk } : {}),
      ...(typeof v.afterSpeaking === 'string' ? { afterSpeaking: v.afterSpeaking } : {}),
      ...(typeof v.spokenReplies === 'boolean' ? { spokenReplies: v.spokenReplies } : {}),
    }),
  speechDownload: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke(SETTINGS.speechDownload),
  speechCancel: () => ipcRenderer.send(SETTINGS.speechCancel),
  speechRemove: (): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.speechRemove),
  openMicrophone: () => ipcRenderer.send(SETTINGS.openMicrophone),
  setShortcut: (keys: string | null): Promise<{ ok: boolean; message: string; view: SettingsView }> =>
    ipcRenderer.invoke(SETTINGS.setShortcut, { keys: keys === null ? null : String(keys) }),
  pauseShortcut: (paused: boolean) => ipcRenderer.send(SETTINGS.pauseShortcut, { paused: paused === true }),
  onSpeechProgress: (cb: (p: { doneBytes: number; totalBytes: number; fraction: number }) => void) => {
    ipcRenderer.on(SETTINGS.speechProgress, (_e, p: { doneBytes: number; totalBytes: number; fraction: number }) => cb(p));
  },
  onChanged: (cb: (v: SettingsView) => void) => {
    ipcRenderer.on(SETTINGS.changed, (_e, v: SettingsView) => cb(v));
  },
});
