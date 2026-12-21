// The report window's bridge: show the write-up, and save exactly what was shown.

import { contextBridge, ipcRenderer } from 'electron';
import { REPORT, type ReportSaved, type ReportView } from '../shared/ipc';

contextBridge.exposeInMainWorld('bungee', {
  show: (note: string): Promise<ReportView | null> => ipcRenderer.invoke(REPORT.show, { note: String(note ?? '') }),
  save: (): Promise<ReportSaved> => ipcRenderer.invoke(REPORT.save),
});
