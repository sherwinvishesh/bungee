// The Playground: a practice app with known right answers. It is Bungee's own
// binary started with --playground, so to the engine it is just another app.
// Every page event is appended to a JSON-lines state log that tests read.

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { pageUrl } from '../main/page-path';
import { registerScheme } from '../main/pages';
import { playgroundDataDir } from '../main/paths';
import { hardenSessions, lockDown, secure } from '../main/windows';
import { checkLog, PLAYGROUND_LOG, SCENES } from '../shared/playground';

function arg(name: string): string | null {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : null;
}

export function startPlayground(): void {
  const stateLog = arg('state-log') ?? join(playgroundDataDir(), 'state.jsonl');
  const sceneArg = arg('scene');
  const scene = sceneArg && (SCENES as readonly string[]).includes(sceneArg) ? sceneArg : 'grid';

  app.setName('Bungee Playground');
  app.setPath('userData', playgroundDataDir());
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.enableSandbox();
  registerScheme();

  const write = (event: string, data: Record<string, unknown>) => {
    try {
      mkdirSync(dirname(stateLog), { recursive: true, mode: 0o700 });
      appendFileSync(stateLog, JSON.stringify({ t: Date.now(), event, ...data }) + '\n', { mode: 0o600 });
    } catch {
      // A test that needs the log will notice it is missing.
    }
  };

  let win: BrowserWindow | null = null;
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => write('quit', { pid: process.pid }));

  void app.whenReady().then(() => {
    // Chromium builds its accessibility tree only when asked; Bungee reads it.
    app.setAccessibilitySupportEnabled(true);
    // Bungee itself has no Dock icon; the Playground is an ordinary app and has one.
    if (process.platform === 'darwin') void app.dock?.show();
    hardenSessions();
    ipcMain.on(PLAYGROUND_LOG, (e, raw: unknown) => {
      if (!win || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) return;
      const m = checkLog(raw);
      if (m) write(m.event, m.data);
    });
    win = new BrowserWindow({
      width: 960,
      height: 700,
      minWidth: 720,
      minHeight: 520,
      title: 'Bungee Playground',
      show: false,
      backgroundColor: '#fffcf7',
      webPreferences: secure('playground'),
    });
    lockDown(win.webContents);
    win.once('ready-to-show', () => win?.show());
    win.on('closed', () => (win = null));
    write('start', { pid: process.pid, scene });
    void win.loadURL(pageUrl('playground', scene));
  });
}
