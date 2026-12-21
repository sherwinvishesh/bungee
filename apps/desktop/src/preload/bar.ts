// The bar's bridge: only the bar's own channels, with plain values only.

import { contextBridge, ipcRenderer } from 'electron';
import { BAR, type BarView, type TalkAction, type VoiceResult, type VoiceStart } from '../shared/ipc';

contextBridge.exposeInMainWorld('bungee', {
  submit: (text: string) => ipcRenderer.send(BAR.submit, { text: String(text) }),
  stop: () => ipcRenderer.send(BAR.stop),
  resume: () => ipcRenderer.send(BAR.resume),
  hide: () => ipcRenderer.send(BAR.hide),
  resize: (width: number, height: number, panel: boolean, resting: boolean) =>
    ipcRenderer.send(BAR.resize, { width: Number(width), height: Number(height), panel: panel === true, resting: resting === true }),
  expand: () => ipcRenderer.send(BAR.expand),
  setMode: (mode: string) => ipcRenderer.send(BAR.setMode, { mode: String(mode) }),
  openSettings: (pane: string) => ipcRenderer.send(BAR.openSettings, { pane: String(pane) }),
  showSettings: () => ipcRenderer.send(BAR.showSettings),
  report: () => ipcRenderer.send(BAR.report),
  painted: () => ipcRenderer.send(BAR.painted),
  acceptOffer: () => ipcRenderer.send(BAR.acceptOffer),
  snapBack: (how: string, step?: number) => ipcRenderer.send(BAR.snapBack, { how: String(how), ...(typeof step === 'number' ? { step: Number(step) } : {}) }),
  voiceBegin: (): Promise<VoiceStart> => ipcRenderer.invoke(BAR.voiceBegin),
  // Only a Float32Array of samples crosses, never anything else from the page.
  voiceEnd: (samples: Float32Array, sampleRate: number): Promise<VoiceResult> =>
    ipcRenderer.invoke(BAR.voiceEnd, { samples: samples instanceof Float32Array ? samples : new Float32Array(0), sampleRate: Number(sampleRate) }),
  voiceCancel: () => ipcRenderer.send(BAR.voiceCancel),
  onView: (cb: (v: BarView) => void) => {
    ipcRenderer.on(BAR.view, (_e, v: BarView) => cb(v));
  },
  onFocus: (cb: () => void) => {
    ipcRenderer.on(BAR.focus, () => cb());
  },
  onTalk: (cb: (a: TalkAction) => void) => {
    ipcRenderer.on(BAR.talk, (_e, a: unknown) => {
      if (a === 'start' || a === 'release' || a === 'cancel') cb(a);
      else if (typeof a === 'object' && a !== null && typeof (a as { refused?: unknown }).refused === 'string') cb({ refused: (a as { refused: string }).refused.slice(0, 500) });
    });
  },
});
