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

/** The language and region this Mac writes dates in, such as en-GB. */
export const macLocale = (): string => sh('defaults', ['read', '-g', 'AppleLocale']).trim().replace(/@.*/, '').replace('_', '-') || 'en-US';

export const locked = (): boolean => /CGSSessionScreenIsLocked/.test(sh('ioreg', ['-n', 'Root', '-d1', '-a']));

export function idleSeconds(): number {
  const m = sh('ioreg', ['-c', 'IOHIDSystem']).match(/"HIDIdleTime" = (\d+)/);
  return m ? Number(m[1]) / 1e9 : 0;
}

export function frontBundle(): string {
  const asn = sh('lsappinfo', ['front']).trim();
  return /"([^"]+)"\s*$/.exec(sh('lsappinfo', ['info', '-only', 'bundleid', asn]).trim())?.[1] ?? '';
}

/** The name and version of the app a process belongs to, read from the bundle its program lies in. */
export function appVersion(pid: number): [name: string, version: string] | null {
  const program = sh('ps', ['-o', 'comm=', '-p', String(pid)]).trim();
  const bundle = /^(.+?\.app)\/Contents\//.exec(program)?.[1];
  if (!bundle) return null;
  const version = sh('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', `${bundle}/Contents/Info.plist`]).trim();
  return /^[\w.+-]+$/.test(version) ? [bundle.slice(bundle.lastIndexOf('/') + 1, -4), version] : null;
}

/** Whether a copy of the installed Bungee is running: its hotkeys and pill would be in the way. */
export const ownersBungeeRuns = (): boolean => sh('pgrep', ['-f', '/Bungee.app/Contents/MacOS/Bungee']).trim() !== '';

const jxa = (board: string | null, script: string, input = ''): string =>
  spawnSync('osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit'); const pb = ${board ? `$.NSPasteboard.pasteboardWithName(${JSON.stringify(board)})` : '$.NSPasteboard.generalPasteboard'}; ${script}`], { encoding: 'utf8', input, maxBuffer: 512 << 20 }).stdout?.trim() ?? '';

/** Every item on the clipboard, in every form it is offered in. A password manager's entry is left unread. */
const TAKE = `
  const out = []; let secret = false;
  const items = pb.pasteboardItems;
  for (let i = 0; i < items.count; i++) {
    const it = items.objectAtIndex(i), forms = {};
    for (let k = 0; k < it.types.count; k++) {
      const t = it.types.objectAtIndex(k);
      if (/Concealed|Transient/.test(t.js)) secret = true;
    }
    for (let k = 0; !secret && k < it.types.count; k++) {
      const t = it.types.objectAtIndex(k), d = it.dataForType(t);
      if (!d.isNil()) forms[t.js] = d.base64EncodedStringWithOptions(0).js;
    }
    out.push(forms);
  }
  JSON.stringify(secret ? [] : out);`;

const GIVE = `
  const text = $.NSString.alloc.initWithDataEncoding($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile, 4).js;
  pb.clearContents;
  const items = JSON.parse(text).map((forms) => {
    const it = $.NSPasteboardItem.alloc.init;
    for (const t of Object.keys(forms)) it.setDataForType($.NSData.alloc.initWithBase64EncodedStringOptions(forms[t], 0), t);
    return it;
  });
  if (items.length) pb.writeObjects($(items));
  String(pb.pasteboardItems.count);`;

/**
 * Sets the owner's clipboard aside, in this process's memory only, so that no test can
 * paste it into a window a model then reads.
 */
export class Clipboard {
  private held: string | null = null;
  /** A board by name, for this class's own tests. The owner's is the default. */
  constructor(private readonly board: string | null = null) {}
  take(): void {
    if (this.held !== null) return;
    this.held = jxa(this.board, TAKE) || '[]';
    this.clear();
  }
  clear(): void {
    jxa(this.board, 'pb.clearContents; ""');
  }
  giveBack(): void {
    if (this.held !== null) jxa(this.board, GIVE, this.held);
    this.held = null;
  }
}

/** Runs `fn` once however this process ends, short of a forced kill. Returns a way to run it now. */
export function atAnyEnd(fn: () => void): () => void {
  let done = false;
  const once = (): void => {
    if (done) return;
    done = true;
    process.off('exit', once);
    for (const s of SIGNALS) process.off(s, leave);
    fn();
  };
  // A sweep has its own way of stopping between runs, and then this one stays out of it.
  const leave = (): void => {
    if (SIGNALS.every((s) => process.listeners(s).every((l) => l === leave))) process.exit(130);
  };
  process.on('exit', once);
  for (const s of SIGNALS) process.on(s, leave);
  return once;
}
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** Keeps the Mac awake and quiet for a sweep, and puts everything back. */
export class Housekeeping {
  private awake: ChildProcess | null = null;
  private front = '';
  private wasMuted: boolean | null = null;
  readonly clipboard = new Clipboard();

  private putBack: (() => void) | null = null;

  begin(): void {
    this.putBack = atAnyEnd(() => this.restore());
    this.front = frontBundle();
    this.clipboard.take();
    this.awake = spawn('caffeinate', ['-dims', '-w', String(process.pid)], { stdio: 'ignore' });
    const said = sh('osascript', ['-e', 'output muted of (get volume settings)']).trim();
    this.wasMuted = said === 'true' ? true : said === 'false' ? false : null;
    if (this.wasMuted === false) sh('osascript', ['-e', 'set volume with output muted']);
  }

  end(): void {
    this.putBack?.();
  }

  private restore(): void {
    this.clipboard.giveBack();
    this.awake?.kill();
    this.awake = null;
    if (this.wasMuted === false) sh('osascript', ['-e', 'set volume without output muted']);
    this.wasMuted = null;
    if (this.front && this.front !== 'com.apple.loginwindow') spawnSync('open', ['-b', this.front]);
    this.front = '';
  }
}
