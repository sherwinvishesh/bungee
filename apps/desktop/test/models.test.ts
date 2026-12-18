import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KeyStore, NoSecretStore, type Cipher } from '../src/main/keys';
import { dataFolderProblem, DEFAULTS, parseSettings, SettingsStore } from '../src/main/settings';
import * as check from '../src/main/validate';
import { cleanKey, cleanUrl, DEFAULT_CHOICE, kindInfo, KINDS, parseChoice, pullable } from '../src/shared/models';

/** Stands in for Electron's safeStorage: reversible, and visibly not plain text. */
function fakeCipher(opts: { available?: boolean; backend?: string; broken?: boolean } = {}): Cipher & { calls: number } {
  const c = {
    calls: 0,
    isEncryptionAvailable: () => {
      c.calls++;
      return opts.available ?? true;
    },
    encryptString: (plain: string) => Buffer.from(`enc:${[...plain].reverse().join('')}`),
    decryptString: (enc: Buffer) => {
      if (opts.broken) throw new Error('the secret store was reset');
      return [...enc.toString().slice(4)].reverse().join('');
    },
    ...(opts.backend ? { getSelectedStorageBackend: () => opts.backend! } : {}),
  };
  return c;
}

const KEY = 'sk-test-0123456789abcdef';

describe('keys', () => {
  let dir = '';
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });
  const fresh = () => (dir = mkdtempSync(join(tmpdir(), 'bungee-keys-')));

  it('writes only ciphertext, private to this user, and reads it back after a restart', () => {
    fresh();
    new KeyStore(dir, fakeCipher()).set('openai', KEY);
    const file = join(dir, 'keys.json');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const raw = readFileSync(file, 'utf8');
    expect(raw).not.toContain(KEY);
    const again = new KeyStore(dir, fakeCipher());
    expect(again.get('openai')).toBe(KEY);
    expect(again.status('openai')).toEqual({ saved: true, where: 'keychain' });
    expect(again.status('anthropic')).toEqual({ saved: false, where: null });
  });

  it('never falls back to plain text when there is no secret store', () => {
    fresh();
    for (const cipher of [fakeCipher({ available: false }), fakeCipher({ backend: 'basic_text' })]) {
      const store = new KeyStore(dir, cipher);
      expect(store.secure()).toBe(false);
      expect(() => store.set('openai', KEY)).toThrow(NoSecretStore);
    }
    expect(() => statSync(join(dir, 'keys.json'))).toThrow();
  });

  it('keeps a session key in memory only, and it wins over a saved one until cleared', () => {
    fresh();
    const store = new KeyStore(dir, fakeCipher());
    store.set('openai', KEY);
    store.setForSession('openai', 'sk-session-key-000');
    expect(store.get('openai')).toBe('sk-session-key-000');
    expect(store.status('openai').where).toBe('session');
    expect(readFileSync(join(dir, 'keys.json'), 'utf8')).not.toContain('session');
    store.clear('openai');
    expect(store.get('openai')).toBeNull();
    expect(new KeyStore(dir, fakeCipher()).get('openai')).toBeNull();
  });

  it('only asks the secret store when a key is saved', () => {
    fresh();
    const cipher = fakeCipher();
    const store = new KeyStore(dir, cipher);
    store.status('openai');
    store.get('openai');
    store.setForSession('openai', KEY);
    expect(cipher.calls).toBe(0);
  });

  it('opens the secret store once at start only when a key is saved, and never throws', () => {
    fresh();
    let decrypts = 0;
    const counting = (broken = false): Cipher => {
      const c = fakeCipher({ broken });
      const inner = c.decryptString;
      return { ...c, decryptString: (b: Buffer) => (decrypts++, inner(b)) };
    };
    new KeyStore(dir, counting()).unlock();
    expect(decrypts).toBe(0);
    new KeyStore(dir, fakeCipher()).set('openai', KEY);
    new KeyStore(dir, counting()).unlock();
    expect(decrypts).toBe(1);
    expect(() => new KeyStore(dir, counting(true)).unlock()).not.toThrow();
    expect(decrypts).toBe(2);
  });

  it('treats a key that no longer decrypts as missing', () => {
    fresh();
    new KeyStore(dir, fakeCipher()).set('gemini', KEY);
    expect(new KeyStore(dir, fakeCipher({ broken: true })).get('gemini')).toBeNull();
  });

  it('reads the environment only when told to, and ignores odd entries in the file', () => {
    fresh();
    const env = { OPENAI_API_KEY: ` ${KEY} `, GOOGLE_API_KEY: 'g-key-123456789' };
    expect(new KeyStore(dir, fakeCipher()).get('openai')).toBeNull();
    const store = new KeyStore(dir, fakeCipher(), env);
    expect(store.get('openai')).toBe(KEY);
    expect(store.get('gemini')).toBe('g-key-123456789');
    expect(store.status('openai').where).toBe('environment');
    expect(store.get('ollama')).toBeNull();
    writeFileSync(join(dir, 'keys.json'), JSON.stringify({ constructor: 'x', __proto__: 'y', anthropic: 5 }));
    expect(store.status('anthropic').saved).toBe(false);
    store.set('anthropic', KEY);
    expect(Object.keys(JSON.parse(readFileSync(join(dir, 'keys.json'), 'utf8')))).toEqual(['anthropic']);
  });
});

describe('model choices', () => {
  it('cleans server addresses', () => {
    expect(cleanUrl('http://127.0.0.1:11434/')).toBe('http://127.0.0.1:11434');
    expect(cleanUrl(' https://gateway.example/v1// ')).toBe('https://gateway.example/v1');
    expect(cleanUrl('ftp://example.com')).toBeNull();
    expect(cleanUrl('https://user:pass@example.com')).toBeNull();
    expect(cleanUrl('https://example.com/?key=1')).toBeNull();
    expect(cleanUrl('not a url')).toBeNull();
    expect(cleanUrl(42)).toBeNull();
    expect(cleanUrl(`https://example.com/${'a'.repeat(300)}`)).toBeNull();
  });

  it('reads a choice, falling back to the default for anything unknown', () => {
    expect(parseChoice(null)).toEqual(DEFAULT_CHOICE);
    expect(parseChoice({ kind: 'skynet', model: 'x' })).toEqual(DEFAULT_CHOICE);
    expect(parseChoice({ kind: 'openai', model: ' gpt-6-luna ' })).toEqual({ kind: 'openai', model: 'gpt-6-luna' });
    expect(parseChoice({ kind: 'openai', model: 'bad name; rm' }).model).toBe(KINDS.find((k) => k.kind === 'openai')!.defaultModel);
    expect(parseChoice({ kind: 'openai', model: 'm', baseUrl: 'http://evil.example' }).baseUrl).toBeUndefined();
    expect(parseChoice({ kind: 'openai-compatible', model: 'llama3', baseUrl: 'http://127.0.0.1:1234/v1/' })).toEqual({
      kind: 'openai-compatible',
      model: 'llama3',
      baseUrl: 'http://127.0.0.1:1234/v1',
    });
    expect(parseChoice({ kind: 'ollama', model: 'qwen3-vl:2b', contextTokens: 32768 }).contextTokens).toBe(32768);
    expect(parseChoice({ kind: 'ollama', model: 'qwen3-vl:2b', contextTokens: 12 }).contextTokens).toBeUndefined();
  });

  it('accepts a pasted key but nothing odd', () => {
    expect(cleanKey(`  ${KEY}\n`)).toBe(KEY);
    expect(cleanKey('short')).toBeNull();
    expect(cleanKey('two words here')).toBeNull();
    expect(cleanKey('line\nbreak-123456')).toBeNull();
    expect(cleanKey('x'.repeat(600))).toBeNull();
    expect(cleanKey(undefined)).toBeNull();
  });

  it('refuses a choice from a window that does not parse exactly as sent', () => {
    expect(check.choice({ choice: { kind: 'openai', model: 'gpt-6-luna' } })).toEqual({ kind: 'openai', model: 'gpt-6-luna' });
    expect(check.choice({ choice: { kind: 'openai', model: 'bad name' } })).toBeNull();
    expect(check.choice({ choice: { kind: 'nope', model: 'x' } })).toBeNull();
    expect(check.choice({ choice: { kind: 'openai-compatible', model: 'm', baseUrl: 'javascript:alert(1)' } })).toBeNull();
    expect(check.choice({ choice: { kind: 'openai-compatible', model: 'm', baseUrl: '' } })).toEqual({ kind: 'openai-compatible', model: 'm' });
    expect(check.choice(null)).toBeNull();
  });

  it('reads key messages strictly', () => {
    expect(check.key({ kind: 'openai', key: KEY })).toEqual({ kind: 'openai', key: KEY, session: false });
    expect(check.key({ kind: 'openai', key: KEY, session: 'yes' })).toEqual({ kind: 'openai', key: KEY, session: false });
    expect(check.key({ kind: 'openai', key: KEY, session: true })?.session).toBe(true);
    expect(check.key({ kind: 'openai', key: 'short' })).toBeNull();
    expect(check.key({ kind: 'mystery', key: KEY })).toBeNull();
    expect(check.kind({ kind: 'gemini' })).toBe('gemini');
    expect(check.level({ level: 'free-run' })).toBe('free-run');
    expect(check.level({ level: 'yolo' })).toBeNull();
  });

  it('keeps the model in settings across a restart, and drops a broken one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bungee-settings-'));
    try {
      expect(DEFAULTS.model).toEqual(DEFAULT_CHOICE);
      new SettingsStore(dir).update({ model: { kind: 'openai', model: 'gpt-6-luna' } });
      expect(new SettingsStore(dir).get().model).toEqual({ kind: 'openai', model: 'gpt-6-luna' });
      expect(parseSettings({ model: { kind: 'warp-drive' } }).model).toEqual(DEFAULT_CHOICE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the screenshot choice, sends them only when needed by default, and reads the setting strictly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bungee-settings-'));
    try {
      expect(DEFAULTS.screenshots).toBe('when-needed');
      // A settings file from before this choice existed.
      expect(parseSettings({ mode: 'drive' }).screenshots).toBe('when-needed');
      expect(parseSettings({ screenshots: 'always' }).screenshots).toBe('when-needed');
      new SettingsStore(dir).update({ screenshots: 'never' });
      expect(new SettingsStore(dir).get().screenshots).toBe('never');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(check.screenshots({ screenshots: 'never' })).toBe('never');
    expect(check.screenshots({ screenshots: 'when-needed' })).toBe('when-needed');
    // 'every-turn' is for measuring only; the Settings window cannot choose it.
    expect(check.screenshots({ screenshots: 'every-turn' })).toBeNull();
    expect(check.screenshots({})).toBeNull();
    expect(check.screenshots(null)).toBeNull();
  });
});

describe('first run', () => {
  it('shows the guide once: not finished by default, and a finished guide stays finished', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bungee-settings-'));
    try {
      expect(DEFAULTS.onboarded).toBe(false);
      // A settings file from before the guide existed, and a tampered value.
      expect(parseSettings({ mode: 'drive' }).onboarded).toBe(false);
      expect(parseSettings({ onboarded: 'yes' }).onboarded).toBe(false);
      new SettingsStore(dir).update({ onboarded: true });
      expect(new SettingsStore(dir).get().onboarded).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('downloads only the local models Bungee suggests', () => {
    for (const m of kindInfo('ollama').suggestions) expect(pullable(m)).toBe(true);
    expect(pullable(kindInfo('ollama').defaultModel)).toBe(true);
    for (const m of ['llama3.1:405b', 'qwen3-vl:2b-instruct ', '../qwen3-vl:2b-instruct', '', null, 42, ['qwen3-vl:2b-instruct']]) expect(pullable(m)).toBe(false);
  });

  it('explains a data folder it cannot use instead of quitting without a word', () => {
    const err = (code: string) => Object.assign(new Error(code), { code });
    expect(dataFolderProblem('/x/Bungee', err('EPERM'))).toMatch(/belongs to another user[\s\S]*Move the folder aside/);
    expect(dataFolderProblem('/x/Bungee', err('EACCES'))).toMatch(/“\/x\/Bungee”/);
    expect(dataFolderProblem('/x/Bungee', err('ENOTDIR'))).toMatch(/is a file, not a folder/);
    expect(dataFolderProblem('/x/Bungee', new Error('disk on fire'))).toMatch(/disk on fire/);
  });
});
