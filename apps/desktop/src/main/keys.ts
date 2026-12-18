// API keys. Each is encrypted with the operating system's secret store (the
// macOS Keychain, Windows DPAPI, or the Linux secret service) through Electron's
// safeStorage, and only the ciphertext is written to Bungee's own data folder.
// If there is no secret store, a key is never written in plain text: it can be
// kept in memory until Bungee quits, if the person chooses that.
// Keys never go to logs, error messages, the bar, or the control channel.

import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { KeyStatus, ModelKind } from '../shared/models';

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
    super('This computer has no secret store that Bungee can use to protect the key, so it was not saved to disk. You can keep it until Bungee quits instead.');
    this.name = 'NoSecretStore';
  }
}

/** Environment names a development build may read keys from, when started with BUNGEE_DEV_ENV_KEYS=1. */
export const ENV_NAMES: Record<ModelKind, string[]> = {
  ollama: [],
  openai: ['OPENAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  'openai-compatible': ['BUNGEE_COMPATIBLE_API_KEY'],
};

export class KeyStore {
  private readonly path: string;
  private readonly session = new Map<ModelKind, string>();

  constructor(
    dir: string,
    private readonly cipher: Cipher,
    /** Only for development builds: keys from the environment, never written anywhere. */
    private readonly env: Record<string, string | undefined> | null = null,
  ) {
    this.path = join(dir, 'keys.json');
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
    if (this.readFile()[kind]) return { saved: true, where: 'keychain' };
    if (this.fromEnv(kind)) return { saved: true, where: 'environment' };
    return { saved: false, where: null };
  }

  /** The key, or null. A key that can no longer be decrypted (the secret store was reset) counts as missing. */
  get(kind: ModelKind): string | null {
    const s = this.session.get(kind);
    if (s) return s;
    const enc = this.readFile()[kind];
    if (enc) {
      try {
        return this.cipher.decryptString(Buffer.from(enc, 'base64'));
      } catch {
        return null;
      }
    }
    return this.fromEnv(kind);
  }

  /**
   * Opens the secret store once, if a key is saved. On macOS the first use after an update
   * can wait on a Keychain prompt, and that wait blocks the app. Doing it at start, before
   * any helper process exists, means nothing else is waiting while the person answers it.
   */
  unlock(): void {
    const enc = Object.values(this.readFile()).find((v) => typeof v === 'string' && v.length > 0);
    if (!enc) return;
    try {
      this.cipher.decryptString(Buffer.from(enc, 'base64'));
    } catch {
      // A key that can no longer be read counts as missing; get() says so when it is needed.
    }
  }

  /** Saves the key encrypted, or throws NoSecretStore. */
  set(kind: ModelKind, key: string): void {
    if (!this.secure()) throw new NoSecretStore();
    const all = this.readFile();
    all[kind] = this.cipher.encryptString(key).toString('base64');
    this.writeFile(all);
    this.session.delete(kind);
  }

  /** Keeps the key in memory only, until Bungee quits. */
  setForSession(kind: ModelKind, key: string): void {
    this.session.set(kind, key);
  }

  clear(kind: ModelKind): void {
    this.session.delete(kind);
    const all = this.readFile();
    if (!(kind in all)) return;
    delete all[kind];
    this.writeFile(all);
  }

  private fromEnv(kind: ModelKind): string | null {
    if (!this.env) return null;
    for (const name of ENV_NAMES[kind]) {
      const v = this.env[name]?.trim();
      if (v) return v;
    }
    return null;
  }

  private readFile(): Partial<Record<ModelKind, string>> {
    try {
      const raw = JSON.parse(readFileSync(this.path, 'utf8')) as unknown;
      if (!raw || typeof raw !== 'object') return {};
      const out: Partial<Record<ModelKind, string>> = {};
      for (const [k, v] of Object.entries(raw)) if (typeof v === 'string' && Object.hasOwn(ENV_NAMES, k)) out[k as ModelKind] = v;
      return out;
    } catch {
      return {};
    }
  }

  private writeFile(all: Partial<Record<ModelKind, string>>): void {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600); // a leftover temporary file keeps its old mode otherwise
    renameSync(tmp, this.path);
  }
}
