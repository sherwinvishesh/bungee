// Where a coding agent finds Bungee: a copy of the bungee command in Bungee's own folder, and the
// Node to run it with. npx keeps its copies in a cache that may be emptied at any time, and an agent
// opened from the Dock may not have npx or node on its path at all, so agents are given these two full
// paths instead. The command line writes them; the app reads them when it starts an agent itself.

import { chmodSync, copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensurePrivateDir } from './paths';

export interface Door {
  node: string;
  program: string;
}

const folder = (dataDir: string): string => join(dataDir, 'command');
/** The copy that agents run. */
export const keptProgram = (dataDir: string): string => join(folder(dataDir), 'bungee.cjs');
const listed = (dataDir: string): string => join(folder(dataDir), 'door.json');

/** Keeps this copy of the command for agents, in place of an older one. */
export function writeDoor(dataDir: string, node: string, program: string): Door {
  ensurePrivateDir(dataDir);
  ensurePrivateDir(folder(dataDir));
  const kept = keptProgram(dataDir);
  const same = existsSync(kept) && readFileSync(kept).equals(readFileSync(program));
  if (!same) {
    // Beside it and then into place: an agent may be starting the old one at this moment.
    const next = `${kept}.${process.pid}`;
    copyFileSync(program, next);
    chmodSync(next, 0o600);
    renameSync(next, kept);
  }
  const door = { node, program: kept };
  writeFileSync(listed(dataDir), `${JSON.stringify(door, null, 2)}\n`, { mode: 0o600 });
  return door;
}

/** The way in, or null when there is none or its Node has gone. */
export function readDoor(dataDir: string): Door | null {
  try {
    const d = JSON.parse(readFileSync(listed(dataDir), 'utf8')) as Partial<Door>;
    return typeof d.node === 'string' && typeof d.program === 'string' && existsSync(d.node) && existsSync(d.program) ? { node: d.node, program: d.program } : null;
  } catch {
    return null;
  }
}
