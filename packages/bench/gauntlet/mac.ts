// Small questions about this Mac, and the housekeeping a sweep owes its owner.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

const sh = (cmd: string, args: string[]): string => spawnSync(cmd, args, { encoding: 'utf8' }).stdout ?? '';

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function until<T>(what: string, check: () => T | null | false | undefined | Promise<T | null | false | undefined>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(60);
  }
}

export const locked = (): boolean => /CGSSessionScreenIsLocked/.test(sh('ioreg', ['-n', 'Root', '-d1', '-a']));

export function idleSeconds(): number {
  const m = sh('ioreg', ['-c', 'IOHIDSystem']).match(/"HIDIdleTime" = (\d+)/);
  return m ? Number(m[1]) / 1e9 : 0;
}

export function frontBundle(): string {
  const asn = sh('lsappinfo', ['front']).trim();
  return /"([^"]+)"\s*$/.exec(sh('lsappinfo', ['info', '-only', 'bundleid', asn]).trim())?.[1] ?? '';
}

/** Whether a copy of the installed Bungee is running: its hotkeys and pill would be in the way. */
export const ownersBungeeRuns = (): boolean => sh('pgrep', ['-f', '/Bungee.app/Contents/MacOS/Bungee']).trim() !== '';

/** Keeps the Mac awake and quiet for a sweep, and puts everything back. */
export class Housekeeping {
  private awake: ChildProcess | null = null;
  private front = '';
  private wasMuted: boolean | null = null;

  begin(): void {
    this.front = frontBundle();
    this.awake = spawn('caffeinate', ['-dims', '-w', String(process.pid)], { stdio: 'ignore' });
    const said = sh('osascript', ['-e', 'output muted of (get volume settings)']).trim();
    this.wasMuted = said === 'true' ? true : said === 'false' ? false : null;
    if (this.wasMuted === false) sh('osascript', ['-e', 'set volume with output muted']);
  }

  end(): void {
    this.awake?.kill();
    this.awake = null;
    if (this.wasMuted === false) sh('osascript', ['-e', 'set volume without output muted']);
    this.wasMuted = null;
    if (this.front && this.front !== 'com.apple.loginwindow') spawnSync('open', ['-b', this.front]);
    this.front = '';
  }
}
