// Finding a command the person installed. An app opened from the Dock or the Start menu does not
// get the PATH their terminal has, so the places installers use are looked in too, and the person's
// own shell is asked once.

import { execFile } from 'node:child_process';
import { constants, accessSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

export interface Computer {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
}

export const thisComputer = (): Computer => ({ platform: process.platform, home: homedir(), env: process.env });

/** Where commands usually are, beyond PATH. */
function usualPlaces(c: Computer): string[] {
  if (c.platform === 'win32') {
    const local = c.env.LOCALAPPDATA ?? join(c.home, 'AppData', 'Local');
    return [join(c.home, '.local', 'bin'), join(c.env.APPDATA ?? join(c.home, 'AppData', 'Roaming'), 'npm'), join(local, 'Programs', 'OpenAI', 'Codex', 'bin'), join(local, 'agy', 'bin'), join(c.env.ProgramFiles ?? 'C:\\Program Files', 'nodejs')];
  }
  const nvm = join(c.home, '.nvm', 'versions', 'node');
  let versions: string[] = [];
  try {
    versions = readdirSync(nvm).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map((v) => join(nvm, v, 'bin'));
  } catch {
    // No nvm here.
  }
  // Some people have an agent only as an app, with its command inside.
  const inApps = c.platform === 'darwin' ? ['/Applications', join(c.home, 'Applications')].flatMap((d) => ['Codex.app', 'ChatGPT.app'].map((a) => join(d, a, 'Contents', 'Resources'))) : ['/usr/lib/chatgpt/resources'];
  return [join(c.home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', join(c.home, '.volta', 'bin'), join(c.home, '.npm-global', 'bin'), join(c.home, '.bun', 'bin'), ...versions, '/usr/bin', '/bin', ...inApps];
}

let asked: Promise<string[]> | null = null;

/** The PATH of the person's own shell. Asked once, and given up on after a moment: a shell's start-up files can do anything. */
function shellPath(c: Computer): Promise<string[]> {
  if (c.platform === 'win32') return Promise.resolve([]);
  asked ??= new Promise((done) => {
    const mark = '__bungee_path__';
    const child = execFile(c.env.SHELL || '/bin/sh', ['-ilc', `printf '${mark}%s${mark}' "$PATH"`], { timeout: 4000, env: c.env, maxBuffer: 1 << 20 }, (_e, out) => done(String(out).split(mark)[1]?.split(delimiter) ?? []));
    child.stdin?.end();
  });
  return asked;
}

/** Every folder a command of the person's may be in, in the order to look. */
export async function commandFolders(c: Computer = thisComputer()): Promise<string[]> {
  return [...new Set([...(c.env.PATH ?? '').split(delimiter), ...(await shellPath(c)), ...usualPlaces(c)].filter(Boolean))];
}

/** A command by its name, as a full path, or null. */
export function findCommand(name: string, folders: string[], platform: NodeJS.Platform = process.platform): string | null {
  // On Windows a plain name may be a script for another shell, so only what Windows itself can start counts.
  const names = platform === 'win32' ? [`${name}.exe`, `${name}.cmd`] : [name];
  for (const dir of folders) {
    for (const n of names) {
      const p = join(dir, n);
      try {
        accessSync(p, constants.X_OK);
        if (statSync(p).isFile()) return p;
      } catch {
        continue;
      }
    }
  }
  return null;
}
