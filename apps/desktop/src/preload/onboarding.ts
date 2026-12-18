// The first-run guide's bridge: the Settings channels it needs, and its own few.
// A key passes through here once, on its way to be encrypted, and is never sent back.

import { contextBridge, ipcRenderer } from 'electron';
import { ONBOARD, SETTINGS, type PermissionView } from '../shared/ipc';
import type { LocalServerView, ModelChoice, ProbeView, PullProgress, SettingsView } from '../shared/models';

contextBridge.exposeInMainWorld('bungee', {
  get: (): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.get),
  local: (): Promise<LocalServerView> => ipcRenderer.invoke(ONBOARD.local),
  setModel: (choice: ModelChoice): Promise<SettingsView> => ipcRenderer.invoke(SETTINGS.setModel, { choice: { ...choice } }),
  setKey: (kind: string, key: string, session: boolean): Promise<{ ok: boolean; message: string; view: SettingsView }> =>
    ipcRenderer.invoke(SETTINGS.setKey, { kind: String(kind), key: String(key), session: session === true }),
  test: (): Promise<ProbeView> => ipcRenderer.invoke(SETTINGS.test),
  check: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke(SETTINGS.check),
  pull: (model: string): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke(ONBOARD.pull, { model: String(model) }),
  cancelPull: () => ipcRenderer.send(ONBOARD.cancelPull),
  permissions: (): Promise<PermissionView | null> => ipcRenderer.invoke(ONBOARD.permissions),
  openPermission: (pane: string) => ipcRenderer.send(SETTINGS.openPermission, { pane: String(pane) }),
  resetPermissions: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke(SETTINGS.resetPermissions),
  openPlayground: () => ipcRenderer.send(SETTINGS.openPlayground),
  finish: (show: boolean): Promise<boolean> => ipcRenderer.invoke(ONBOARD.finish, { show: show === true }),
  onProgress: (cb: (p: PullProgress) => void) => {
    ipcRenderer.on(ONBOARD.progress, (_e, p: PullProgress) => cb(p));
  },
  onChanged: (cb: (v: SettingsView) => void) => {
    ipcRenderer.on(SETTINGS.changed, (_e, v: SettingsView) => cb(v));
  },
});
