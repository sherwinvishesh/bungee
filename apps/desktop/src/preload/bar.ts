// The bar's bridge: only the bar's own channels, with plain values only.

import { contextBridge, ipcRenderer } from 'electron';
import { BAR, type BarView } from '../shared/ipc';

contextBridge.exposeInMainWorld('bungee', {
  submit: (text: string) => ipcRenderer.send(BAR.submit, { text: String(text) }),
  stop: () => ipcRenderer.send(BAR.stop),
  hide: () => ipcRenderer.send(BAR.hide),
  resize: (height: number) => ipcRenderer.send(BAR.resize, { height: Number(height) }),
  setMode: (mode: string) => ipcRenderer.send(BAR.setMode, { mode: String(mode) }),
  openSettings: (pane: string) => ipcRenderer.send(BAR.openSettings, { pane: String(pane) }),
  showSettings: () => ipcRenderer.send(BAR.showSettings),
  painted: () => ipcRenderer.send(BAR.painted),
  snapBack: (how: string, step?: number) => ipcRenderer.send(BAR.snapBack, { how: String(how), ...(typeof step === 'number' ? { step: Number(step) } : {}) }),
  onView: (cb: (v: BarView) => void) => {
    ipcRenderer.on(BAR.view, (_e, v: BarView) => cb(v));
  },
  onFocus: (cb: () => void) => {
    ipcRenderer.on(BAR.focus, () => cb());
  },
});
