// A plain Electron window around a Zoo scene: shell.mjs <address> <x> <y> <width> <height> <profile>
import { app, BrowserWindow } from 'electron';
const [url, x, y, width, height, profile] = process.argv.slice(-6);
app.setPath('userData', profile);
app.whenReady().then(() => new BrowserWindow({ x: +x, y: +y, width: +width, height: +height, webPreferences: { sandbox: true, contextIsolation: true } }).loadURL(url));
app.on('window-all-closed', () => app.quit());
