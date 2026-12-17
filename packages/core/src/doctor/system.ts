// Facts about this computer that `bungee doctor` and the Settings diagnostics page both read.

import { existsSync, readFileSync, statfsSync, statSync } from 'node:fs';
import { release } from 'node:os';
import { dirname } from 'node:path';

/** The product version people know: "26.3" on a Mac, not the kernel's number. */
export function systemVersion(platform: NodeJS.Platform = process.platform): string {
  try {
    if (platform === 'darwin') {
      const plist = readFileSync('/System/Library/CoreServices/SystemVersion.plist', 'utf8');
      const m = /<key>ProductVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
      if (m) return m[1]!;
    }
    if (platform === 'linux') {
      const m = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(readFileSync('/etc/os-release', 'utf8'));
      if (m) return m[1]!;
    }
  } catch {
    // Fall back to the kernel's version below.
  }
  return release();
}

export function osKind(platform: NodeJS.Platform = process.platform): 'mac' | 'win' | 'linux' {
  return platform === 'darwin' ? 'mac' : platform === 'win32' ? 'win' : 'linux';
}

/** A folder's mode bits, or null when it does not exist yet. */
export function folderMode(dir: string): number | null {
  try {
    return statSync(dir).mode;
  } catch {
    return null;
  }
}

/** Free space where the folder lives, read from the nearest folder that exists. */
export function freeBytesAt(dir: string): number | null {
  let d = dir;
  while (!existsSync(d) && dirname(d) !== d) d = dirname(d);
  try {
    const s = statfsSync(d);
    return s.bavail * s.bsize;
  } catch {
    return null;
  }
}
