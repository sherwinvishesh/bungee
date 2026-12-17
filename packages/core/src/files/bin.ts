// The bin. Bungee never deletes a file: its only way to remove one is to move it
// to the system's bin, from which snap back (or the person) can take it out again.

import { promises as fs } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export interface Bin {
  /** Moves the item to the bin and says where it is now, when the system tells. */
  put(path: string): Promise<{ binPath: string | null }>;
  /** Moves an item from the bin back to `to`. Refuses if something is already at `to`. */
  restore(binPath: string, to: string): Promise<void>;
}

export async function exists(path: string): Promise<boolean> {
  return fs.lstat(path).then(
    () => true,
    () => false,
  );
}

/** A name not yet taken in `dir`: "a.txt", then "a 2.txt", "a 3.txt"… */
async function freeName(dir: string, name: string, taken: (n: string) => Promise<boolean>): Promise<string> {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 1; i < 10_000; i++) {
    const n = i === 1 ? name : `${stem} ${i}${ext}`;
    if (!(await exists(join(dir, n))) && !(await taken(n))) return n;
  }
  throw new Error('the bin has too many items with that name');
}

/** Linux and other freedesktop systems: the home trash (XDG trash specification 1.0). */
export class FreedesktopBin implements Bin {
  private readonly files: string;
  private readonly info: string;

  constructor(dataHome: string) {
    this.files = join(dataHome, 'Trash', 'files');
    this.info = join(dataHome, 'Trash', 'info');
  }

  async put(path: string): Promise<{ binPath: string | null }> {
    await fs.mkdir(this.files, { recursive: true, mode: 0o700 });
    await fs.mkdir(this.info, { recursive: true, mode: 0o700 });
    const name = await freeName(this.files, basename(path), (n) => exists(join(this.info, `${n}.trashinfo`)));
    const infoPath = join(this.info, `${name}.trashinfo`);
    const when = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const date = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}T${pad(when.getHours())}:${pad(when.getMinutes())}:${pad(when.getSeconds())}`;
    const encoded = path.split('/').map(encodeURIComponent).join('/');
    // The info file is written first and exclusively; it claims the name.
    await fs.writeFile(infoPath, `[Trash Info]\nPath=${encoded}\nDeletionDate=${date}\n`, { flag: 'wx', mode: 0o600 });
    try {
      await fs.rename(path, join(this.files, name));
    } catch (e) {
      await fs.rm(infoPath, { force: true });
      if ((e as NodeJS.ErrnoException).code === 'EXDEV') throw new Error('Bungee can only move items on your home drive to the bin.', { cause: e });
      throw e;
    }
    return { binPath: join(this.files, name) };
  }

  async restore(binPath: string, to: string): Promise<void> {
    if (dirname(binPath) !== this.files) throw new Error('That is not in the bin.');
    if (await exists(to)) throw new Error('Something is already at that place.');
    await fs.rename(binPath, to);
    await fs.rm(join(this.info, `${basename(binPath)}.trashinfo`), { force: true });
  }
}

/** A plain folder used as the bin. For tests. */
export class FolderBin implements Bin {
  constructor(readonly dir: string) {}

  async put(path: string): Promise<{ binPath: string | null }> {
    await fs.mkdir(this.dir, { recursive: true });
    const name = await freeName(this.dir, basename(path), async () => false);
    await fs.rename(path, join(this.dir, name));
    return { binPath: join(this.dir, name) };
  }

  async restore(binPath: string, to: string): Promise<void> {
    if (dirname(binPath) !== this.dir) throw new Error('That is not in the bin.');
    if (await exists(to)) throw new Error('Something is already at that place.');
    await fs.rename(binPath, to);
  }
}
