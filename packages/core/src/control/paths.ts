// Where Bungee keeps its per-user files, and where its control channel lives.
// The app, the CLI and the MCP server all use these, so whichever starts first
// creates the folder with user-only permissions (brief section 10.8).

import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

/** "Bungee" for releases, "Bungee Dev" for development builds. */
export type AppName = 'Bungee' | 'Bungee Dev';

export function appDataDir(name: AppName = 'Bungee', env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.BUNGEE_HOME) return env.BUNGEE_HOME;
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', name);
  if (platform === 'win32') return join(env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), name);
  return join(env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), name);
}

/** Unix socket paths are limited to about 104 bytes on macOS. */
const MAX_SOCKET_PATH = 100;

/**
 * A Unix socket inside the private folder, or a named pipe on Windows. Never a
 * TCP port. If the folder path is too long for a socket, a private folder
 * under the temp directory is used instead.
 */
export function controlEndpoint(dir: string, platform: NodeJS.Platform = process.platform): string {
  const tag = createHash('sha256').update(dir).digest('hex').slice(0, 12);
  if (platform === 'win32') return `\\\\.\\pipe\\bungee-${tag}`;
  const inside = join(dir, 'control.sock');
  if (Buffer.byteLength(inside) <= MAX_SOCKET_PATH) return inside;
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  return join(tmpdir(), `bungee-${uid}-${tag}`, 'control.sock');
}

export function tokenPath(dir: string): string {
  return join(dir, 'control.token');
}

/** Creates `dir` (and parents) if needed and makes sure only this user can enter it. */
export function ensurePrivateDir(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    const mode = statSync(dir).mode & 0o777;
    if (mode !== 0o700) chmodSync(dir, 0o700);
  }
  return dir;
}
