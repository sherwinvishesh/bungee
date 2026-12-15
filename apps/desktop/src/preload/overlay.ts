// The overlay's bridge: it only listens.

import { contextBridge, ipcRenderer } from 'electron';
import { OVERLAY, type OverlayMark } from '../shared/ipc';

contextBridge.exposeInMainWorld('bungee', {
  onMark: (cb: (m: OverlayMark) => void) => {
    ipcRenderer.on(OVERLAY.mark, (_e, m: OverlayMark) => cb(m));
  },
  onClear: (cb: () => void) => {
    ipcRenderer.on(OVERLAY.clear, () => cb());
  },
});
