// Which permission requests this build of Bungee has already shown.
//
// The system's own request ("Bungee would like to control this computer")
// has a button that opens the right Settings pane. Showing it and opening the
// pane ourselves at the same moment stacks two windows on top of each other,
// so Bungee shows the request once per build and opens the pane after that.
//
// Unsigned builds are known to the system by a hash of their code signature,
// so every new build is a new app to it, and a switch that was turned on for
// the previous build stays on in the list while meaning nothing. The id below
// changes with the signature for the same reason.

import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type Pane = 'accessibility' | 'screenRecording';

/** The service names the system's `tccutil` uses for each pane. */
export const TCC_SERVICE: Record<Pane, string> = { accessibility: 'Accessibility', screenRecording: 'ScreenCapture' };

/** A short id that changes whenever the bundle is signed again. Null outside a bundle. */
export function buildId(execPath: string, read: (p: string) => Buffer = readFileSync): string | null {
  try {
    const seal = read(join(dirname(execPath), '..', '_CodeSignature', 'CodeResources'));
    return createHash('sha256').update(seal).digest('hex').slice(0, 16);
  } catch {
    return null;
  }
}

/** The bundle id from an Info.plist written as XML, or null. */
export function bundleIdFrom(plist: string): string | null {
  const m = /<key>CFBundleIdentifier<\/key>\s*<string>([A-Za-z0-9.-]+)<\/string>/.exec(plist);
  return m?.[1] ?? null;
}

/** The running bundle's id, read from its own Info.plist. Null outside a bundle. */
export function ownBundleId(execPath: string, read: (p: string) => string = (p) => readFileSync(p, 'utf8')): string | null {
  try {
    return bundleIdFrom(read(join(dirname(execPath), '..', 'Info.plist')));
  } catch {
    return null;
  }
}

/** A small file listing `pane@build` for every request already shown. */
export class AskLog {
  private asked: Set<string>;

  constructor(
    private readonly path: string,
    private readonly build: string,
  ) {
    this.asked = new Set(this.load());
  }

  private load(): string[] {
    try {
      const v: unknown = JSON.parse(readFileSync(this.path, 'utf8'));
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-20) : [];
    } catch {
      return [];
    }
  }

  private key(pane: Pane): string {
    return `${pane}@${this.build}`;
  }

  has(pane: Pane): boolean {
    return this.asked.has(this.key(pane));
  }

  /** Records that the request was shown. Returns false when it already had been. */
  mark(pane: Pane): boolean {
    if (this.has(pane)) return false;
    this.asked.add(this.key(pane));
    this.save();
    return true;
  }

  /** Forgets a pane, so the next press shows the system's request again. */
  forget(pane: Pane): void {
    if (this.asked.delete(this.key(pane))) this.save();
  }

  private save(): void {
    try {
      const tmp = `${this.path}.tmp`;
      writeFileSync(tmp, `${JSON.stringify([...this.asked].slice(-20))}\n`, { mode: 0o600 });
      renameSync(tmp, this.path);
    } catch {
      // Losing this only means the request may be shown once more.
    }
  }
}
