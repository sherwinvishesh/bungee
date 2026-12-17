// The Settings window's bridge: only its own channels, with plain values only.
// A key passes through here once, on its way to be encrypted, and is never sent back.

import { contextBridge, ipcRenderer } from 'electron';
import { SETTINGS } from '../shared/ipc';
import type { DiagnosticsView, ExcludedAnswer, FolderAnswer, ModelChoice, ProbeView, SettingsView } from '../shared/models';

contextBridge.exposeInMainWorld('bungee', {
  get: (): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.get),
  setModel: (choice: ModelChoice): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.setModel, { choice: { ...choice } }),
  setKey: (kind: string, key: string, session: boolean): Promise<{ ok: boolean; message: string; view: SettingsView }> =>
    ipcRenderer.invoke(SETTINGS.setKey, { kind: String(kind), key: String(key), session: session === true }),
  clearKey: (kind: string): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.clearKey, { kind: String(kind) }),
  test: (): Promise<ProbeView> => ipcRenderer.invoke(SETTINGS.test),
  localModels: (baseUrl: string): Promise<{ name: string; bytes: number }[]> => ipcRenderer.invoke(SETTINGS.localModels, { baseUrl: String(baseUrl ?? '') }),
  setBehaviour: (b: { mode?: string; level?: string; screenshots?: string }): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.setBehaviour, { mode: b.mode, level: b.level, screenshots: b.screenshots }),
  openPermission: (pane: string) => ipcRenderer.send(SETTINGS.openPermission, { pane: String(pane) }),
  openPlayground: () => ipcRenderer.send(SETTINGS.openPlayground),
  addFolder: (): Promise<FolderAnswer> => ipcRenderer.invoke(SETTINGS.addFolder),
  removeFolder: (path: string): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.removeFolder, { path: String(path) }),
  setStorage: (s: { days: number; gb: number }): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.setStorage, { days: Number(s.days), gb: Number(s.gb) }),
  excludeApp: (name: string): Promise<ExcludedAnswer> => ipcRenderer.invoke(SETTINGS.setExcluded, { add: String(name ?? '') }),
  includeApp: (name: string): Promise<ExcludedAnswer> => ipcRenderer.invoke(SETTINGS.setExcluded, { remove: String(name ?? '') }),
  setCostCap: (usd: number): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.setCostCap, { usd: Number(usd) }),
  diagnostics: (): Promise<DiagnosticsView> => ipcRenderer.invoke(SETTINGS.diagnostics),
  onChanged: (cb: (v: SettingsView) => void) => {
    ipcRenderer.on(SETTINGS.changed, (_e, v: SettingsView) => cb(v));
  },
});
