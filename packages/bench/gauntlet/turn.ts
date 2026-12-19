// One Gauntlet job at a time. Two copies of the test browser confuse everything that tells
// apps apart, so a second job waits for its turn rather than spoiling the first.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** Takes the turn, or says who has it. Returns the function that gives it back. */
export function takeTurn(file = resolve('sandbox', 'gauntlet.pid')): () => void {
  mkdirSync(dirname(file), { recursive: true });
  for (let tries = 0; tries < 2; tries++) {
    try {
      writeFileSync(file, String(process.pid), { flag: 'wx' });
      return () => rmSync(file, { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const holder = Number(readFileSync(file, 'utf8'));
      if (holder && alive(holder)) throw new Error(`Another Gauntlet job is running (process ${holder}). Wait for it to finish.`, { cause: e });
      rmSync(file, { force: true });
    }
  }
  throw new Error('Could not take the turn.');
}
