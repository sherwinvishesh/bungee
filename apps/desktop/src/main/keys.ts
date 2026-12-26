// API keys. By default they are saved in a small file in Bungee's own data folder,
// `keys.env`, readable only by the person's user account (mode 600), one
// `NAME=value` line per provider. No prompt, no password.
// The person can turn on the Keychain lock in Settings: keys are then encrypted with
// the operating system's secret store (the macOS Keychain, Windows DPAPI, or the Linux
// secret service) through Electron's safeStorage, and only the ciphertext is written,
// to `keys.json`. The secret store is touched only while the lock is on.
// Keys never go to logs, error messages, the bar, or the control channel.

import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanKey, type KeyStatus, type ModelKind } from '../shared/models';

/** The part of Electron's safeStorage that Bungee uses; a fake stands in for tests. */
export interface Cipher {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(enc: Buffer): string;
  /** Linux only: 'basic_text' means there is no real secret store. */
  getSelectedStorageBackend?(): string;
}

export class NoSecretStore extends Error {
  constructor() {
    super('This computer has no secret store that Bungee can lock keys with. Turn the Keychain lock off to save keys in Bungee’s folder, or keep the key until Bungee quits.');
    this.name = 'NoSecretStore';
  }
}

/**
 * The names a key goes by: the first is the one Bungee writes in `keys.env`; any of
 * them is read there, and a development build started with BUNGEE_DEV_ENV_KEYS=1 also
 * reads them from its environment.
 */
export const ENV_NAMES: Record<ModelKind, string[]> = {
  ollama: [],
  openai: ['OPENAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  'openai-compatible': ['BUNGEE_COMPATIBLE_API_KEY'],
  // These sign in by themselves. Claude Code works with the Anthropic key.
  codex: [],
  'claude-code': [],
  antigravity: [],
};

const KINDS = Object.keys(ENV_NAMES) as ModelKind[];

const HEADER = [
  '# Bungee’s API keys. This file is readable only by your user account.',
  '# You can edit it by hand: one NAME=value line per provider.',
  '# To encrypt the keys with the system keychain instead, turn on the Keychain lock in Bungee’s Settings.',
];

type Saved = Partial<Record<ModelKind, string>>;

/** Reads `NAME=value` lines; anything else, and any value that is not a plausible key, is skipped. */
export function parseKeyFile(text: string): Saved {
  const out: Saved = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, '');
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const name = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) value = value.slice(1, -1);
    const kind = KINDS.find((k) => ENV_NAMES[k].includes(name));
    const key = cleanKey(value);
    if (kind && key && !out[kind]) out[kind] = key;
  }
  return out;
}

export class KeyStore {
  private readonly plainPath: string;
  private readonly lockedPath: string;
  private readonly session = new Map<ModelKind, string>();

  constructor(
    dir: string,
    private readonly cipher: Cipher,
    /** Only for development builds: keys from the environment, never written anywhere. */
    private readonly env: Record<string, string | undefined> | null = null,
    /** True when the person turned on the Keychain lock. */
    private locked = false,
  ) {
    this.plainPath = join(dir, 'keys.env');
    this.lockedPath = join(dir, 'keys.json');
  }

  isLocked(): boolean {
    return this.locked;
  }

  /** True when keys can be encrypted at rest. Asking may touch the secret store, so it is only asked when needed. */
  secure(): boolean {
    try {
      if (!this.cipher.isEncryptionAvailable()) return false;
      return this.cipher.getSelectedStorageBackend?.() !== 'basic_text';
    } catch {
      return false;
    }
  }

  status(kind: ModelKind): KeyStatus {
    if (this.session.has(kind)) return { saved: true, where: 'session' };
    if (this.locked && this.readLocked()[kind]) return { saved: true, where: 'keychain' };
    if (this.readPlain()[kind]) return { saved: true, where: 'file' };
    if (this.fromEnv(kind)) return { saved: true, where: 'environment' };
    return { saved: false, where: null };
  }

  /** The key, or null. A locked key that can no longer be decrypted (the secret store was reset) counts as missing. */
  get(kind: ModelKind): string | null {
    const s = this.session.get(kind);
    if (s) return s;
    if (this.locked) {
      const enc = this.readLocked()[kind];
      if (enc) {
        const plain = this.decrypt(enc);
        if (plain) return plain;
      }
    }
    return this.readPlain()[kind] ?? this.fromEnv(kind);
  }

  /**
   * Run once at start, before any helper process exists, because a Keychain prompt blocks
   * the app while it waits (Electron stops a helper whose app stays blocked for about 15 s).
   * With the lock on, it opens the secret store once if a key is locked. With the lock off,
   * it moves keys an earlier version locked into the plain file, once; that may ask the
   * Keychain one last time. A key that cannot be decrypted is dropped and counts as missing.
   */
  prepare(): { moved: number; dropped: number } {
    const enc = this.readLocked();
    const kinds = KINDS.filter((k) => enc[k]);
    if (kinds.length === 0) return { moved: 0, dropped: 0 };
    if (this.locked) {
      this.decrypt(enc[kinds[0]!]!);
      return { moved: 0, dropped: 0 };
    }
    const plain = this.readPlain();
    let moved = 0;
    let dropped = 0;
    for (const k of kinds) {
      if (plain[k]) continue; // a key the person saved since wins
      const key = this.decrypt(enc[k]!);
      if (key) {
        plain[k] = key;
        moved++;
      } else dropped++;
    }
    this.writePlain(plain);
    rmSync(this.lockedPath, { force: true });
    return { moved, dropped };
  }

  /** Saves the key, in the plain file or, with the lock on, encrypted (throws NoSecretStore when there is no store). */
  set(kind: ModelKind, key: string): void {
    if (this.locked) {
      if (!this.secure()) throw new NoSecretStore();
      const all = this.readLocked();
      all[kind] = this.cipher.encryptString(key).toString('base64');
      this.writeLocked(all);
      this.removePlain(kind);
    } else {
      const all = this.readPlain();
      all[kind] = key;
      this.writePlain(all);
    }
    this.session.delete(kind);
  }

  /** Keeps the key in memory only, until Bungee quits. */
  setForSession(kind: ModelKind, key: string): void {
    this.session.set(kind, key);
  }

  clear(kind: ModelKind): void {
    this.session.delete(kind);
    this.removePlain(kind);
    const all = this.readLocked();
    if (!(kind in all)) return;
    delete all[kind];
    this.writeLocked(all);
  }

  /**
   * Turns the Keychain lock on or off and moves the saved keys across. Turning it on
   * throws NoSecretStore, and changes nothing, when there is no secret store. Turning it
   * off decrypts each locked key into the plain file; one that cannot be read is dropped.
   */
  setLocked(on: boolean): { moved: number; dropped: number } {
    if (on === this.locked) return { moved: 0, dropped: 0 };
    if (on) {
      if (!this.secure()) throw new NoSecretStore();
      const plain = this.readPlain();
      const all = this.readLocked();
      let moved = 0;
      for (const k of KINDS) {
        const key = plain[k];
        if (!key) continue;
        all[k] = this.cipher.encryptString(key).toString('base64');
        moved++;
      }
      this.writeLocked(all);
      rmSync(this.plainPath, { force: true });
      this.locked = true;
      return { moved, dropped: 0 };
    }
    this.locked = false;
    return this.prepare();
  }

  private decrypt(enc: string): string | null {
    try {
      return cleanKey(this.cipher.decryptString(Buffer.from(enc, 'base64')));
    } catch {
      return null;
    }
  }

  private fromEnv(kind: ModelKind): string | null {
    if (!this.env) return null;
    for (const name of ENV_NAMES[kind]) {
      const v = this.env[name]?.trim();
      if (v) return v;
    }
    return null;
  }

  private readPlain(): Saved {
    try {
      // A file someone else can read is made private again before it is used.
      if ((statSync(this.plainPath).mode & 0o077) !== 0) chmodSync(this.plainPath, 0o600);
      return parseKeyFile(readFileSync(this.plainPath, 'utf8'));
    } catch {
      return {};
    }
  }

  private writePlain(all: Saved): void {
    const lines = KINDS.filter((k) => all[k] && ENV_NAMES[k][0]).map((k) => `${ENV_NAMES[k][0]}=${all[k]}`);
    if (lines.length === 0) {
      rmSync(this.plainPath, { force: true });
      return;
    }
    this.writePrivate(this.plainPath, `${[...HEADER, ...lines].join('\n')}\n`);
  }

  private removePlain(kind: ModelKind): void {
    if (!existsSync(this.plainPath)) return;
    const all = this.readPlain();
    if (!(kind in all)) return;
    delete all[kind];
    this.writePlain(all);
  }

  private readLocked(): Saved {
    try {
      const raw = JSON.parse(readFileSync(this.lockedPath, 'utf8')) as unknown;
      if (!raw || typeof raw !== 'object') return {};
      const out: Saved = {};
      for (const [k, v] of Object.entries(raw)) if (typeof v === 'string' && v.length > 0 && Object.hasOwn(ENV_NAMES, k)) out[k as ModelKind] = v;
      return out;
    } catch {
      return {};
    }
  }

  private writeLocked(all: Saved): void {
    if (Object.keys(all).length === 0) {
      rmSync(this.lockedPath, { force: true });
      return;
    }
    this.writePrivate(this.lockedPath, `${JSON.stringify(all, null, 2)}\n`);
  }

  private writePrivate(path: string, text: string): void {
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, text, { mode: 0o600 });
    chmodSync(tmp, 0o600); // a leftover temporary file keeps its old mode otherwise
    renameSync(tmp, path);
  }
}
