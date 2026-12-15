// The Playground page's bridge: it can only append to its own state log.

import { contextBridge, ipcRenderer } from 'electron';
import { PLAYGROUND_LOG } from '../shared/playground';

contextBridge.exposeInMainWorld('playground', {
  log: (event: string, data: Record<string, unknown> = {}) => ipcRenderer.send(PLAYGROUND_LOG, { event: String(event), data }),
});
