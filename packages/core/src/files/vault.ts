// The vault: a copy of a file kept before Bungee replaces it, so snap back can
// put it back (brief section 14.2). It lives in Bungee's app data, readable
// only by the person, and is trimmed by age and size (section 14.3).

import { constants, promises as fs } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';

export interface VaultOptions {
  dir: string;
  /** Copies older than this are removed. Default 7 days. */
  maxAgeMs?: number;
  /** All copies together stay under this. Default 2 GB. */
  maxBytes?: number;
  /** One file bigger than this is not kept, so the step that would replace it is refused. Default: a quarter of maxBytes. */
  maxFileBytes?: number;
  now?: () => number;
}

export const VAULT_DEFAULTS = { maxAgeMs: 7 * 24 * 3600_000, maxBytes: 2 * 1024 ** 3 };

export interface Kept {
  id: string;
  hash: string;
  size: number;
}

const ID = /^(\d{13})-([0-9a-f]{16})$/;

export class Vault {
  readonly dir: string;
  maxAgeMs = VAULT_DEFAULTS.maxAgeMs;
  maxBytes = VAULT_DEFAULTS.maxBytes;
  maxFileBytes = Math.floor(VAULT_DEFAULTS.maxBytes / 4);
  private readonly now: () => number;

  constructor(o: VaultOptions) {
    this.dir = o.dir;
    this.now = o.now ?? Date.now;
    this.setLimits(o);
  }

  /** The person can change both limits in Settings; the next trim applies them. */
  setLimits(o: Pick<VaultOptions, 'maxAgeMs' | 'maxBytes' | 'maxFileBytes'>): void {
    this.maxAgeMs = o.maxAgeMs ?? VAULT_DEFAULTS.maxAgeMs;
    this.maxBytes = o.maxBytes ?? VAULT_DEFAULTS.maxBytes;
    this.maxFileBytes = Math.min(o.maxFileBytes ?? Math.floor(this.maxBytes / 4), this.maxBytes);
  }

  /** Room for a file of this size, without trimming copies a recent step may still need. */
  fits(size: number): boolean {
    return size <= this.maxFileBytes;
  }

  /** Keeps a copy of one file. Copy-on-write where the disk supports it. */
  async keep(path: string): Promise<Kept> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    await fs.chmod(this.dir, 0o700);
    const st = await fs.lstat(path);
    if (!st.isFile()) throw new Error('only files are kept in the vault');
    if (!this.fits(st.size)) throw new Error('too big for the vault');
    const id = `${String(this.now()).padStart(13, '0')}-${randomBytes(8).toString('hex')}`;
    const to = join(this.dir, id);
    await fs.copyFile(path, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    await fs.chmod(to, 0o600);
    const hash = await hashFile(to);
    await this.trim(id);
    return { id, hash, size: st.size };
  }

  /** Puts a kept copy at `to`, replacing what is there in one step. Returns the hash of what is now at `to`. */
  async restore(id: string, to: string): Promise<string> {
    if (!ID.test(id)) throw new Error('not a vault copy');
    const from = join(this.dir, id);
    const tmp = `${to}.bungee-${randomBytes(4).toString('hex')}`;
    await fs.copyFile(from, tmp, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    try {
      await fs.rename(tmp, to);
    } catch (e) {
      await fs.rm(tmp, { force: true });
      throw e;
    }
    return hashFile(to);
  }

  async has(id: string): Promise<boolean> {
    if (!ID.test(id)) return false;
    return fs.stat(join(this.dir, id)).then(
      () => true,
      () => false,
    );
  }

  /** Removes copies past the age limit, then the oldest until the total fits. `keepId` is never removed. */
  async trim(keepId?: string): Promise<{ removed: number; bytes: number }> {
    const names = await fs.readdir(this.dir).catch(() => [] as string[]);
    const items: { name: string; at: number; size: number }[] = [];
    for (const name of names) {
      const m = ID.exec(name);
      if (!m) continue;
      const st = await fs.stat(join(this.dir, name)).catch(() => null);
      if (st) items.push({ name, at: Number(m[1]), size: st.size });
    }
    items.sort((a, b) => a.at - b.at);
    const cutoff = this.now() - this.maxAgeMs;
    let total = items.reduce((n, i) => n + i.size, 0);
    let removed = 0;
    let bytes = 0;
    for (const i of items) {
      if (i.name === keepId) continue;
      if (i.at >= cutoff && total <= this.maxBytes) continue;
      await fs.rm(join(this.dir, i.name), { force: true });
      total -= i.size;
      removed += 1;
      bytes += i.size;
    }
    return { removed, bytes };
  }
}

export function hashFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}
