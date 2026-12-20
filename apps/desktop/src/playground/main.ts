// The Playground: a practice app with known right answers. It is Bungee's own
// binary started with --playground, so to the engine it is just another app.
// Every page event is appended to a JSON-lines state log that tests read.

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { app, BrowserWindow, ipcMain, Menu, type MenuItemConstructorOptions } from 'electron';
import { pageUrl, practicePage } from '../main/page-path';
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
  /** For `bungee selftest`: one practice page that the app itself serves, instead of a scene. */
  const practice = practicePage(arg('page'));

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
    hardenSessions(undefined, practice);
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
    // Window changes are logged here, where they happen, not by the page.
    win.on('minimize', () => write('window', { change: 'minimised' }));
    win.on('restore', () => write('window', { change: 'restored' }));
    win.on('enter-full-screen', () => write('window', { change: 'full-screen' }));
    win.on('leave-full-screen', () => write('window', { change: 'windowed' }));
    win.on('focus', () => write('window', { change: 'focused' }));
    win.on('blur', () => write('window', { change: 'blurred' }));
    Menu.setApplicationMenu(Menu.buildFromTemplate(menu(() => win, write)));
    write('start', { pid: process.pid, scene });
    void win.loadURL(practice ?? pageUrl('playground', scene));
  });
}

/**
 * The usual app commands, each logged when chosen, so a test can tell that a shortcut
 * reached the app. They act on the Playground's one window even when it is in the
 * background, which ordinary apps do not always do; the edit commands are the system's
 * own and behave as in any app.
 */
function menu(win: () => BrowserWindow | null, write: (event: string, data: Record<string, unknown>) => void): MenuItemConstructorOptions[] {
  const item = (label: string, accelerator: string, id: string, act?: (w: BrowserWindow) => void): MenuItemConstructorOptions => ({
    label,
    accelerator,
    click: () => {
      const w = win();
      if (w && act) act(w);
      write('menu', { item: id, ...(w ? { zoom: w.webContents.getZoomLevel() } : {}) });
    },
  });
  const zoom = (by: number | null) => (w: BrowserWindow) => w.webContents.setZoomLevel(by === null ? 0 : w.webContents.getZoomLevel() + by);
  const go = (dir: 'back' | 'forward') => (w: BrowserWindow) => {
    const h = w.webContents.navigationHistory;
    if (dir === 'back' && h.canGoBack()) h.goBack();
    if (dir === 'forward' && h.canGoForward()) h.goForward();
  };
  return [
    { role: 'appMenu' },
    {
      label: 'File',
      submenu: [
        item('New Window', 'CmdOrCtrl+N', 'new-window'),
        item('New Tab', 'CmdOrCtrl+T', 'new-tab'),
        item('Reopen Closed Tab', 'CmdOrCtrl+Shift+T', 'reopen-tab'),
        item('Close Tab', 'CmdOrCtrl+W', 'close-tab'),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        item('Find', 'CmdOrCtrl+F', 'find'),
      ],
    },
    {
      label: 'View',
      submenu: [
        item('Reload', 'CmdOrCtrl+R', 'reload', (w) => w.webContents.reload()),
        { type: 'separator' },
        item('Actual Size', 'CmdOrCtrl+0', 'zoom-reset', zoom(null)),
        item('Zoom In', 'CmdOrCtrl+=', 'zoom-in', zoom(0.5)),
        item('Zoom Out', 'CmdOrCtrl+-', 'zoom-out', zoom(-0.5)),
        { type: 'separator' },
        item('Full Screen', process.platform === 'darwin' ? 'Ctrl+Cmd+F' : 'F11', 'fullscreen', (w) => w.setFullScreen(!w.isFullScreen())),
      ],
    },
    {
      label: 'Go',
      submenu: [
        item('Back', 'CmdOrCtrl+[', 'back', go('back')),
        item('Forward', 'CmdOrCtrl+]', 'forward', go('forward')),
        { type: 'separator' },
        item('Next Tab', 'Ctrl+Tab', 'next-tab'),
        item('Previous Tab', 'Ctrl+Shift+Tab', 'previous-tab'),
      ],
    },
    { label: 'Window', submenu: [item('Minimise', 'CmdOrCtrl+M', 'minimise', (w) => w.minimize())] },
  ];
}
