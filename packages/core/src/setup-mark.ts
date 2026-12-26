// A note the installer leaves for the app: this is a new install, so start with the set-up guide,
// also when an earlier Bungee left its settings behind. The app takes the note away when it reads it.

import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MARK = 'set-up-again';

/** Leaves the note, if Bungee has a data folder. Without one the guide opens anyway. */
export function leaveSetupMark(dataDir: string): void {
  if (existsSync(dataDir)) writeFileSync(join(dataDir, MARK), '', { mode: 0o600 });
}

/** Whether the note was there. It is gone afterwards. */
export function takeSetupMark(dataDir: string): boolean {
  const at = join(dataDir, MARK);
  if (!existsSync(at)) return false;
  rmSync(at, { force: true });
  return true;
}
