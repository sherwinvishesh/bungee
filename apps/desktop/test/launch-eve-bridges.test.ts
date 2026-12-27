// Launch-eve checks for what crosses between Bungee's windows and its main
// process: every check in main/validate.ts against malformed messages, and every
// preload bridge, read as text and run against a stand-in Electron. Then
// push-to-talk from the bar's message to the words, the doctor's lines about
// permissions and the helper, and the pictures the README and the packages need.
// Nothing here opens a window, a microphone or a connection.

import { createHash, randomBytes } from 'node:crypto';
import dns from 'node:dns';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_IDS } from '@bungee/agents';
import {
  doctor,
  doctorText,
  folderMode,
  freeBytesAt,
  installNetworkGuard,
  isLoopback,
  NetworkRefused,
  probeLocal,
  type AppReport,
  type DoctorProbes,
  type NetworkGuard,
} from '@bungee/core';
import { MARKER, MAX_SECONDS, PARAKEET_TDT_V2, SAMPLE_RATE, type SherpaModule, type SpeechModel } from '@bungee/speech';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseArgs } from '../../../packages/cli/src/args';
import { SpeechService } from '../src/engine/speech';
import * as check from '../src/main/validate';
import { APPROVE, BAR, LIMITS, ONBOARD, OVERLAY, REPORT, SETTINGS } from '../src/shared/ipc';
import { KINDS } from '../src/shared/models';
import { PLAYGROUND_LOG } from '../src/shared/playground';

/** A stand-in for Electron in a preload: it keeps what a bridge exposes, sends and listens for. */
const fake = vi.hoisted(() => {
  const exposed: { key: string; api: Record<string, unknown> }[] = [];
  const sent: { how: 'send' | 'invoke'; channel: string; args: unknown[] }[] = [];
  const listeners: { channel: string; fn: (...a: unknown[]) => void }[] = [];
  const ipcRenderer = {
    send: (channel: string, ...args: unknown[]) => void sent.push({ how: 'send', channel, args }),
    invoke: (channel: string, ...args: unknown[]) => {
      sent.push({ how: 'invoke', channel, args });
      return Promise.resolve(null);
    },
    on: (channel: string, fn: (...a: unknown[]) => void) => void listeners.push({ channel, fn }),
  };
  const contextBridge = { exposeInMainWorld: (key: string, api: Record<string, unknown>) => void exposed.push({ key, api }) };
  return { exposed, sent, listeners, ipcRenderer, contextBridge };
});
vi.mock('electron', () => ({ contextBridge: fake.contextBridge, ipcRenderer: fake.ipcRenderer }));

const desktop = join(__dirname, '..');
const repo = join(desktop, '..', '..');

/** A short name for a value in a failure message, so a megabyte of text or audio is never printed. */
function show(v: unknown): string {
  if (ArrayBuffer.isView(v)) return `${v.constructor.name} of ${v.byteLength} bytes`;
  if (typeof v === 'string') return v.length > 60 ? `"${v.slice(0, 20)}…" (${v.length} characters)` : JSON.stringify(v);
  if (typeof v === 'function') return 'a function';
  if (typeof v !== 'object' || v === null) return String(v);
  if (Array.isArray(v)) return `[${v.slice(0, 4).map(show).join(', ')}${v.length > 4 ? ', …' : ''}]`;
  const name = Object.getPrototypeOf(v) === Object.prototype ? '' : `${(v as object).constructor?.name ?? 'bare object'} `;
  return `${name}{${Object.entries(v).map(([k, x]) => `${k}: ${show(x)}`).join(', ')}}`;
}

// ---------------------------------------------------------------------------
// Messages from a window

const KEY = 'test-key-0123456789';
const big = 'x'.repeat(1_000_000);
const second = new Float32Array(SAMPLE_RATE).fill(0.1);

interface Table {
  check: (v: unknown) => unknown;
  /** A message a window may send, and what the main process takes from it. */
  good: [unknown, unknown][];
  /** Messages of the right outline with something wrong in them. */
  bad: unknown[];
  /** What becomes of a good message with fields nobody asked for. */
  extras: 'dropped' | 'refused';
  /** The report's note is optional: a message with no note in it is an empty note, whatever else it is. */
  lenient?: true;
}

const CHECKS: Record<string, Table> = {
  text: {
    check: check.text,
    good: [
      [{ text: '  open Calculator ' }, 'open Calculator'],
      [{ text: 'x'.repeat(LIMITS.textMax) }, 'x'.repeat(LIMITS.textMax)],
      [{ text: `  ${'x'.repeat(LIMITS.textMax)}\n` }, 'x'.repeat(LIMITS.textMax)],
    ],
    bad: [{}, { text: '' }, { text: ' \n\t ' }, { text: 'x'.repeat(LIMITS.textMax + 1) }, { text: big }, { text: 42 }, { text: null }, { text: true }, { text: ['open Calculator'] }, { text: { toString: () => 'open Calculator' } }, { Text: 'open Calculator' }, { message: 'open Calculator' }],
    extras: 'dropped',
  },
  note: {
    check: check.note,
    good: [
      [{ note: '  wrong row ' }, 'wrong row'],
      [{ note: 'x'.repeat(LIMITS.textMax) }, 'x'.repeat(LIMITS.textMax)],
      [{ note: '' }, ''],
      [{ note: null }, ''],
      [{}, ''],
    ],
    bad: [{ note: 5 }, { note: true }, { note: ['wrong row'] }, { note: { toString: () => 'wrong row' } }, { note: 'x'.repeat(LIMITS.textMax + 1) }, { note: big }],
    extras: 'dropped',
    lenient: true,
  },
  layout: {
    check: check.layout,
    good: [
      [{ width: 52, height: 120, panel: false, resting: true }, { width: 52, height: 120, panel: false, resting: true }],
      // Any finite size passes here: the bar's window clamps it to LIMITS when it is placed.
      [{ width: 0.5, height: 1e9, panel: true, resting: false }, { width: 0.5, height: 1e9, panel: true, resting: false }],
    ],
    bad: [
      {},
      { height: 120, panel: false, resting: true },
      { width: 52, panel: false, resting: true },
      { width: 52, height: 120, resting: true },
      { width: 52, height: 120, panel: false },
      { width: '52', height: 120, panel: false, resting: true },
      { width: Number.NaN, height: 120, panel: false, resting: true },
      { width: 52, height: Number.POSITIVE_INFINITY, panel: false, resting: true },
      { width: Number.NEGATIVE_INFINITY, height: 120, panel: false, resting: true },
      { width: null, height: 120, panel: false, resting: true },
      { width: 52, height: [120], panel: false, resting: true },
      { width: 52, height: 120, panel: 'yes', resting: true },
      { width: 52, height: 120, panel: 1, resting: true },
      { width: 52, height: 120, panel: false, resting: null },
      { width: 52, height: 120, panel: false, resting: 'false' },
    ],
    extras: 'dropped',
  },
  mode: {
    check: check.mode,
    good: [
      [{ mode: 'preview' }, 'preview'],
      [{ mode: 'background' }, 'background'],
      [{ mode: 'drive' }, 'drive'],
    ],
    bad: [{}, { mode: 'free' }, { mode: 'Drive' }, { mode: 'drive ' }, { mode: ['drive'] }, { mode: 1 }, { mode: null }, { mode: true }, { mode: big }],
    extras: 'dropped',
  },
  snapBack: {
    check: check.snapBack,
    good: [
      [{ how: 'task' }, { how: 'task' }],
      [{ how: 'step' }, { how: 'step' }],
      [{ how: 'to', step: 0 }, { how: 'to', step: 0 }],
      [{ how: 'to', step: 99_999 }, { how: 'to', step: 99_999 }],
    ],
    bad: [{}, { how: 'redo' }, { how: 'TASK' }, { how: ['task'] }, { how: big }, { how: 'to' }, { how: 'to', step: -1 }, { how: 'to', step: 2.5 }, { how: 'to', step: '3' }, { how: 'to', step: 100_000 }, { how: 'to', step: Number.NaN }, { how: 'to', step: Number.POSITIVE_INFINITY }, { how: 'to', step: null }, { step: 3 }],
    extras: 'dropped',
  },
  pane: {
    check: check.pane,
    good: [
      [{ pane: 'accessibility' }, 'accessibility'],
      [{ pane: 'screenRecording' }, 'screenRecording'],
    ],
    bad: [{}, { pane: 'fullDiskAccess' }, { pane: 'microphone' }, { pane: 'Accessibility' }, { pane: 'screen-recording' }, { pane: ['accessibility'] }, { pane: 1 }, { pane: null }, { pane: big }],
    extras: 'dropped',
  },
  answer: {
    check: check.answer,
    good: [
      [{ id: 'a3', answer: 'yes', trusted: true }, { id: 'a3', answer: 'yes', trusted: true }],
      [{ id: 'a123456789', answer: 'no', trusted: false }, { id: 'a123456789', answer: 'no', trusted: false }],
    ],
    bad: [
      {},
      { answer: 'yes', trusted: true },
      { id: 'a3', trusted: true },
      { id: 'a3', answer: 'yes' },
      ...['a', 'a1234567890', 'b3', 'A3', ' a3', 'a3\n', 'a3 ', '../a3', 'a-3', 'a٣', big, 3, null, ['a3']].map((id) => ({ id, answer: 'yes', trusted: true })),
      ...['YES', 'Yes', 'maybe', '', true, 1, null, ['yes']].map((answer) => ({ id: 'a3', answer, trusted: true })),
      ...['true', 1, 0, null, undefined].map((trusted) => ({ id: 'a3', answer: 'yes', trusted })),
    ],
    extras: 'dropped',
  },
  level: {
    check: check.level,
    good: [
      [{ level: 'every-step' }, 'every-step'],
      [{ level: 'smart' }, 'smart'],
      [{ level: 'free-run' }, 'free-run'],
    ],
    bad: [{}, { level: 'yolo' }, { level: 'Smart' }, { level: 'free run' }, { level: ['smart'] }, { level: 1 }, { level: null }, { level: big }],
    extras: 'dropped',
  },
  screenshots: {
    check: check.screenshots,
    good: [
      [{ screenshots: 'when-needed' }, 'when-needed'],
      [{ screenshots: 'never' }, 'never'],
    ],
    bad: [{}, { screenshots: 'every-turn' }, { screenshots: 'always' }, { screenshots: 'Never' }, { screenshots: true }, { screenshots: false }, { screenshots: null }, { screenshots: ['never'] }],
    extras: 'dropped',
  },
  kind: {
    check: check.kind,
    good: KINDS.map((k): [unknown, unknown] => [{ kind: k.kind }, k.kind]),
    bad: [{}, { kind: 'mystery' }, { kind: 'OpenAI' }, { kind: 'openai ' }, { kind: 'constructor' }, { kind: '__proto__' }, { kind: 'toString' }, { kind: ['openai'] }, { kind: 1 }, { kind: null }, { kind: big }],
    extras: 'dropped',
  },
  agent: {
    check: check.agent,
    good: AGENT_IDS.flatMap((agent) => [true, false].map((on): [unknown, unknown] => [{ agent, on }, { agent, on }])),
    bad: [{}, { agent: 'codex' }, { on: true }, { agent: 'Codex', on: true }, { agent: 'cursor', on: true }, { agent: 'constructor', on: true }, { agent: ['codex'], on: true }, { agent: big, on: true }, { agent: 'codex', on: 'true' }, { agent: 'codex', on: 1 }, { agent: 'codex', on: null }],
    extras: 'dropped',
  },
  choice: {
    check: check.choice,
    good: [
      [{ choice: { kind: 'openai', model: 'gpt-6-luna' } }, { kind: 'openai', model: 'gpt-6-luna' }],
      [{ choice: { kind: 'openai', model: ' gpt-6-luna ' } }, { kind: 'openai', model: 'gpt-6-luna' }],
      [{ choice: { kind: 'ollama', model: 'qwen3-vl:2b-instruct', baseUrl: 'http://127.0.0.1:11434' } }, { kind: 'ollama', model: 'qwen3-vl:2b-instruct', baseUrl: 'http://127.0.0.1:11434' }],
      [{ choice: { kind: 'openai-compatible', model: 'm', baseUrl: '' } }, { kind: 'openai-compatible', model: 'm' }],
      [{ choice: { kind: 'codex', model: '' } }, { kind: 'codex', model: '' }],
    ],
    bad: [
      {},
      { choice: null },
      { choice: 'openai' },
      { choice: [] },
      { choice: {} },
      { choice: { kind: 'openai' } },
      { choice: { model: 'gpt-6-luna' } },
      { choice: { kind: 'nope', model: 'x' } },
      { choice: { kind: 'openai', model: 42 } },
      { choice: { kind: 'openai', model: 'bad name' } },
      { choice: { kind: 'openai', model: '-rf' } },
      { choice: { kind: 'openai', model: 'x'.repeat(129) } },
      { choice: { kind: 'openai', model: big } },
      // An address for a kind that takes none is refused, not quietly dropped.
      { choice: { kind: 'openai', model: 'gpt-6-luna', baseUrl: 'https://example.invalid/v1' } },
      ...['javascript:alert(1)', 'file:///etc/passwd', 'http://someone:secret@127.0.0.1:1234/v1', 'http://127.0.0.1:1234/v1?x=1', 'http://127.0.0.1:1234/v1#x', `http://127.0.0.1:1234/${'a'.repeat(300)}`, 'not an address', 42, ['http://127.0.0.1:1234']].map((baseUrl) => ({
        choice: { kind: 'openai-compatible', model: 'm', baseUrl },
      })),
    ],
    extras: 'dropped',
  },
  key: {
    check: check.key,
    good: [
      [{ kind: 'openai', key: KEY }, { kind: 'openai', key: KEY, session: false }],
      [{ kind: 'anthropic', key: `  ${KEY}\n`, session: true }, { kind: 'anthropic', key: KEY, session: true }],
      [{ kind: 'gemini', key: KEY, session: 'yes' }, { kind: 'gemini', key: KEY, session: false }],
    ],
    bad: [{}, { kind: 'openai' }, { key: KEY }, { kind: 'mystery', key: KEY }, ...['short', 'x'.repeat(513), big, 'a key with spaces in it', 'two-lines\nof-a-key', 'kéy-with-an-accent', 12_345_678, null, [KEY]].map((key) => ({ kind: 'openai', key }))],
    extras: 'dropped',
  },
  audio: {
    check: check.audio,
    good: [
      [{ samples: second, sampleRate: SAMPLE_RATE }, { samples: second, sampleRate: SAMPLE_RATE }],
      [{ samples: second.subarray(0, 1), sampleRate: SAMPLE_RATE }, { samples: second.subarray(0, 1), sampleRate: SAMPLE_RATE }],
    ],
    bad: [
      {},
      { samples: second },
      { sampleRate: SAMPLE_RATE },
      ...[8000, 44_100, 48_000, 16_000.5, -16_000, 0, Number.NaN, '16000', null, [16_000]].map((sampleRate) => ({ samples: second, sampleRate })),
      ...[Array.from(second), Float64Array.from(second), new Int16Array(SAMPLE_RATE), new Uint8Array(SAMPLE_RATE), Buffer.alloc(SAMPLE_RATE * 4), new ArrayBuffer(SAMPLE_RATE * 4), new DataView(new ArrayBuffer(64)), 'audio', { length: SAMPLE_RATE, 0: 0.1 }, null].map((samples) => ({
        samples,
        sampleRate: SAMPLE_RATE,
      })),
      { samples: new Float32Array(0), sampleRate: SAMPLE_RATE },
      { samples: new Float32Array(SAMPLE_RATE * MAX_SECONDS + 1), sampleRate: SAMPLE_RATE },
      { samples: new Float32Array(SAMPLE_RATE * 600), sampleRate: SAMPLE_RATE },
    ],
    extras: 'dropped',
  },
  keyLock: {
    check: check.keyLock,
    good: [
      [{ on: true }, { on: true }],
      [{ on: false }, { on: false }],
    ],
    bad: [{}, { on: 'true' }, { on: 1 }, { on: null }, { off: true }, [true]],
    extras: 'refused',
  },
  voice: {
    check: check.voice,
    good: [
      [{ talk: false }, { talk: false }],
      [{ afterSpeaking: 'fill', spokenReplies: true }, { afterSpeaking: 'fill', spokenReplies: true }],
      [{ talk: true, afterSpeaking: 'run', spokenReplies: false }, { talk: true, afterSpeaking: 'run', spokenReplies: false }],
    ],
    bad: [{}, { talk: 'yes' }, { talk: 1 }, { talk: undefined }, { afterSpeaking: 'send' }, { afterSpeaking: true }, { afterSpeaking: big }, { spokenReplies: 1 }, { talk: true, afterSpeaking: 'shout' }, [true]],
    extras: 'refused',
  },
  shortcut: {
    check: check.shortcut,
    good: [
      [{ keys: 'Command+Shift+K' }, { keys: 'Command+Shift+K' }],
      [{ keys: 'CommandOrControl+Alt+/' }, { keys: 'CommandOrControl+Alt+/' }],
      [{ keys: 'K'.repeat(80) }, { keys: 'K'.repeat(80) }],
      [{ keys: null }, { keys: null }],
    ],
    bad: [{}, { keys: '' }, { keys: 3 }, { keys: undefined }, { keys: ['K'] }, { keys: 'Command + K' }, { keys: 'Command+K<script>' }, { keys: 'Command+K\n' }, { keys: '⌘K' }, { keys: 'K'.repeat(81) }, { keys: big }],
    extras: 'refused',
  },
};

/** Things that are no message at all. A window cannot send some of them, and the checks must still not fall over. */
const NOT_MESSAGES: unknown[] = [
  undefined,
  null,
  0,
  1,
  -1,
  Number.NaN,
  true,
  false,
  '',
  'yes',
  big,
  10n,
  Symbol('message'),
  () => 'text',
  [],
  [null],
  [[]],
  ['mode', 'drive'],
  new Date(0),
  new Map([['text', 'hi']]),
  new Set(['drive']),
  /x/,
  new Error('text'),
  Object.create(null),
  new Float32Array(4),
  JSON.parse('{"__proto__":{"text":"hi","mode":"drive","on":true,"keys":null,"talk":true}}'),
  JSON.parse('{"constructor":{"prototype":{"text":"hi"}}}'),
];

/** The message as it would arrive carrying the keys used to reach into every object's prototype. */
function poisoned(input: unknown): unknown {
  if (typeof input !== 'object' || input === null || Object.getPrototypeOf(input) !== Object.prototype) return input;
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) o[k] = poisoned(v);
  // Own keys, as JSON or a message between processes carries them; setting them the usual way would change the prototype instead.
  for (const [key, value] of [['__proto__', { polluted: true }], ['constructor', { prototype: { polluted: true } }]] as const) Object.defineProperty(o, key, { value, enumerable: true, configurable: true, writable: true });
  return o;
}

describe('messages from a window: every check in main/validate.ts', () => {
  it('has a table here for each of them', () => {
    const exported = Object.entries(check)
      .filter(([, v]) => typeof v === 'function')
      .map(([name]) => name);
    // yesCounts is not a check of a message; main.test.ts covers it.
    expect([...Object.keys(CHECKS), 'yesCounts'].sort()).toEqual(exported.sort());
  });

  describe.each(Object.entries(CHECKS))('check.%s', (_name, t) => {
    it('accepts what a window may send', () => {
      expect(t.good.length).toBeGreaterThan(0);
      for (const [input, want] of t.good) expect(t.check(input), show(input)).toEqual(want);
    });

    it('drops a message with a wrong type, a missing field, an unknown value or a string that is too long', () => {
      expect(t.bad.length).toBeGreaterThan(0);
      for (const bad of t.bad) expect(t.check(bad), show(bad)).toBeNull();
    });

    it('does not fall over on something that is no message at all', () => {
      for (const junk of NOT_MESSAGES) {
        const got = t.check(junk);
        if (t.lenient) expect(got === '' || got === null, show(junk)).toBe(true);
        else expect(got, show(junk)).toBeNull();
      }
    });

    it(`gives back only the fields it names: extra fields are ${t.extras}`, () => {
      const extra = { admin: true, path: '/etc/passwd' };
      for (const [input, want] of t.good) {
        const inner = (input as { choice?: unknown }).choice;
        const got = t.check({ ...(input as object), ...extra, ...(typeof inner === 'object' && inner !== null ? { choice: { ...inner, ...extra } } : {}) });
        if (t.extras === 'refused') {
          expect(got, show(input)).toBeNull();
          continue;
        }
        expect(got, show(input)).toEqual(want);
        if (typeof got === 'object' && got !== null) {
          expect(Object.getPrototypeOf(got)).toBe(Object.prototype);
          expect(Object.keys(got)).not.toContain('admin');
          expect(Object.keys(got)).not.toContain('path');
        }
      }
    });

    it('is not reached through __proto__ or constructor keys in the message', () => {
      for (const [input, want] of t.good) {
        const got = t.check(poisoned(input));
        if (t.extras === 'refused' && typeof input === 'object' && input !== null) expect(got, show(input)).toBeNull();
        else expect(got, show(input)).toEqual(want);
        if (typeof got === 'object' && got !== null) {
          expect(Object.getPrototypeOf(got)).toBe(Object.prototype);
          expect(Object.keys(got).filter((k) => k === '__proto__' || k === 'constructor')).toEqual([]);
        }
      }
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(Object.keys(Object.prototype)).toEqual([]);
    });
  });

  it('holds push-to-talk audio to the same rate and length as the recogniser', () => {
    expect(check.SPEECH_RATE).toBe(SAMPLE_RATE);
    expect(check.SPEECH_MAX_SECONDS).toBe(MAX_SECONDS);
    const longest = { samples: new Float32Array(SAMPLE_RATE * MAX_SECONDS), sampleRate: SAMPLE_RATE };
    expect(check.audio(longest)).toEqual(longest);
  });
});

// ---------------------------------------------------------------------------
// The preload bridges

const GROUPS = { APPROVE, BAR, ONBOARD, OVERLAY, REPORT, SETTINGS } as const;
type Group = keyof typeof GROUPS;

/** The Settings channels the set-up guide may use as well as its own (shared/ipc.ts says it borrows them). */
const GUIDE_BORROWS = ['get', 'setModel', 'setKey', 'test', 'check', 'openPermission', 'resetPermissions', 'setBehaviour', 'speechDownload', 'speechCancel', 'speechProgress', 'changed'] as const;

interface Bridge {
  world: string;
  /** Channels by the name the source uses, such as BAR.submit, with the string each stands for. */
  channels: Record<string, string>;
  /** Functions that pass a value on as the page gave it. Main checks each again: check.choice, check.mode, check.level, check.screenshots, checkLog. */
  passesOn: string[];
  load: () => Promise<unknown>;
}

const named = (g: Group, only?: readonly string[]): Record<string, string> =>
  Object.fromEntries(
    Object.entries(GROUPS[g])
      .filter(([k]) => !only || only.includes(k))
      .map(([k, v]) => [`${g}.${k}`, v]),
  );

const BRIDGES: Record<string, Bridge> = {
  approve: { world: 'bungee', channels: named('APPROVE'), passesOn: [], load: () => import('../src/preload/approve') },
  bar: { world: 'bungee', channels: named('BAR'), passesOn: [], load: () => import('../src/preload/bar') },
  onboarding: { world: 'bungee', channels: { ...named('ONBOARD'), ...named('SETTINGS', GUIDE_BORROWS) }, passesOn: ['setModel'], load: () => import('../src/preload/onboarding') },
  overlay: { world: 'bungee', channels: named('OVERLAY'), passesOn: [], load: () => import('../src/preload/overlay') },
  playground: { world: 'playground', channels: { PLAYGROUND_LOG }, passesOn: ['log'], load: () => import('../src/preload/playground') },
  report: { world: 'bungee', channels: named('REPORT'), passesOn: [], load: () => import('../src/preload/report') },
  settings: { world: 'bungee', channels: named('SETTINGS'), passesOn: ['setBehaviour', 'setModel'], load: () => import('../src/preload/settings') },
};

const preloadDir = join(desktop, 'src', 'preload');
/** The source without its comments, which talk about "the main process" and the like. */
const code = (path: string) =>
  readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1');

interface Use {
  how: 'send' | 'invoke' | 'on';
  channel: string;
  /** What follows the channel: `)` when nothing does, or the first character of the next argument. */
  next: string;
}
const usesIn = (text: string): Use[] => [...text.matchAll(/ipcRenderer\.(send|invoke|on)\(\s*([A-Za-z_.]+)\s*(?:(\))|,\s*(\S))/g)].map((m) => ({ how: m[1] as Use['how'], channel: m[2]!, next: m[3] ?? m[4]! }));

/** Every way a preload's source breaks the rules of a bridge; empty when it keeps them all. */
function bridgeProblems(text: string, b: Pick<Bridge, 'world' | 'channels'>): string[] {
  const found: string[] = [];
  const count = (re: RegExp) => (text.match(re) ?? []).length;

  // Only Electron's bridge and the shared message shapes come in.
  const imports = [...text.matchAll(/^import\s+(?:type\s+)?(.+?)\s+from\s+'([^']+)';$/gm)].map((m) => ({ names: m[1]!, from: m[2]! }));
  if (count(/\bimport\b/g) !== imports.length) found.push('an import that is not a plain one-line import');
  for (const i of imports) if (!/^(electron|\.\.\/shared\/\w+)$/.test(i.from)) found.push(`imports ${i.from}`);
  if (imports.filter((i) => i.from === 'electron').map((i) => i.names).join() !== '{ contextBridge, ipcRenderer }') found.push('takes something other than contextBridge and ipcRenderer from Electron');
  const banned = /\b(require|process|fs|eval|Function|globalThis|webFrame|shell|remote|child_process|__dirname|module)\b/.exec(text);
  if (banned) found.push(`uses ${banned[1]}`);

  // One object goes to the page, under one name.
  if (count(/\bcontextBridge\b/g) !== 2 || /contextBridge\.exposeInMainWorld\('(\w+)', \{/.exec(text)?.[1] !== b.world) found.push(`does not expose exactly one object named ${b.world}`);

  // One mention of ipcRenderer is the import. Every other is a send, an invoke or an on: no sendSync, no postMessage, and never the object itself.
  const uses = usesIn(text);
  if (!uses.length) found.push('sends and hears nothing');
  if (count(/\bipcRenderer\b/g) !== uses.length + 1) found.push('uses ipcRenderer for more than send, invoke and on');
  for (const u of uses) {
    if (!Object.hasOwn(b.channels, u.channel)) found.push(`${u.how}(${u.channel}) is not a channel of its own`);
    // An outgoing message is nothing, or an object the bridge builds. An incoming one goes to a function written here.
    if (u.how === 'on' ? u.next !== '(' : u.next !== ')' && u.next !== '{') found.push(`${u.how}(${u.channel}) does not build its own message`);
  }

  // The event of an incoming message carries the sender, so a listener names it _e and never uses it.
  const firsts = [...text.matchAll(/ipcRenderer\.on\(\s*[A-Za-z_.]+\s*,\s*\(([^)]*)\)/g)].map((m) => m[1]!.split(',')[0]!.split(':')[0]!.trim());
  if (firsts.some((p) => p !== '' && p !== '_e') || count(/\b_e\b/g) !== firsts.filter((p) => p === '_e').length) found.push('a listener uses the event of a message');
  return found;
}

describe('the preload bridges, read as text', () => {
  it('are the seven this file knows', () => {
    expect(readdirSync(preloadDir).sort()).toEqual(Object.keys(BRIDGES).map((f) => `${f}.ts`));
  });

  it.each(Object.entries(BRIDGES))('preload/%s.ts exposes one object, on its own channels, and never ipcRenderer itself, require, process or fs', (file, b) => {
    expect(bridgeProblems(code(join(preloadDir, `${file}.ts`)), b)).toEqual([]);
    for (const [name, channel] of Object.entries(b.channels)) expect(typeof channel, name).toBe('string');
  });

  it('would have been caught: the same reading finds each rule broken in a bridge that breaks it', () => {
    const bar = code(join(preloadDir, 'bar.ts'));
    const b = BRIDGES.bar!;
    expect(bridgeProblems(bar, b)).toEqual([]);
    const broken: [string, string][] = [
      ['uses fs', `import { readFileSync } from 'node:fs';\n${bar}`],
      ['from Electron', bar.replace('{ contextBridge, ipcRenderer }', '{ contextBridge, ipcRenderer, shell }')],
      ['uses require', `${bar}\nconst os = require('os');`],
      ['uses process', `${bar}\nconst home = process.env.HOME;`],
      ['uses eval', bar.replace('String(text)', 'eval(text)')],
      ['not a plain one-line import', `${bar}\nvoid import('../shared/models');`],
      ['exactly one object', `${bar}\ncontextBridge.exposeInMainWorld('more', { ipc: ipcRenderer });`],
      ['exactly one object', bar.replace("exposeInMainWorld('bungee'", "exposeInMainWorld('electron'")],
      ['more than send, invoke and on', bar.replace('stop: () => ipcRenderer.send(BAR.stop)', 'stop: () => ipcRenderer.send(BAR.stop), raw: ipcRenderer')],
      ['more than send, invoke and on', bar.replace('ipcRenderer.send(BAR.stop)', 'ipcRenderer.sendSync(BAR.stop)')],
      ['is not a channel of its own', bar.replace('ipcRenderer.send(BAR.stop)', "ipcRenderer.send(SETTINGS.clearKey, { kind: 'openai' })")],
      // A channel written out as text is not read as a send at all, so it is caught as a stray ipcRenderer.
      ['more than send, invoke and on', bar.replace('ipcRenderer.send(BAR.stop)', "ipcRenderer.send('bar:stop')")],
      ['is not a channel of its own', bar.replace('stop: () => ipcRenderer.send(BAR.stop)', 'stop: (channel: string) => ipcRenderer.send(channel)')],
      ['does not build its own message', bar.replace('ipcRenderer.send(BAR.submit, { text: String(text) })', 'ipcRenderer.send(BAR.submit, text)')],
      ['does not build its own message', bar.replace('ipcRenderer.on(BAR.focus, () => cb())', 'ipcRenderer.on(BAR.focus, cb)')],
      ['uses the event', bar.replace('ipcRenderer.on(BAR.view, (_e, v: BarView) => cb(v))', 'ipcRenderer.on(BAR.view, (e, v: BarView) => cb(v))')],
      ['uses the event', bar.replace('(_e, v: BarView) => cb(v)', '(_e, v: BarView) => cb(Object.assign(v, { from: _e }))')],
    ];
    for (const [rule, text] of broken) {
      expect(text, rule).not.toBe(bar);
      expect(bridgeProblems(text, b).join('; '), rule).toContain(rule);
    }
  });

  it('ask the main process for exactly what it listens for, the same way, and hear exactly what it sends', () => {
    const mainText = [join(desktop, 'src', 'main'), join(desktop, 'src', 'playground')].flatMap((d) => readdirSync(d).filter((f) => f.endsWith('.ts')).map((f) => code(join(d, f)))).join('\n');
    const inMain = (re: RegExp) => [...new Set([...mainText.matchAll(re)].map((m) => m[1]!))].sort();
    const inPreloads = (how: Use['how']) => [...new Set(Object.keys(BRIDGES).flatMap((f) => usesIn(code(join(preloadDir, `${f}.ts`)))).filter((u) => u.how === how).map((u) => u.channel))].sort();
    for (const how of ['invoke', 'send', 'on'] as const) expect(inPreloads(how).length, how).toBeGreaterThan(10);
    // invoke needs a handle, send needs an on: the wrong pair leaves a window waiting for ever.
    expect(inPreloads('invoke')).toEqual(inMain(/ipcMain\.handle\(\s*([A-Za-z_.]+)/g));
    expect(inPreloads('send')).toEqual(inMain(/ipcMain\.on\(\s*([A-Za-z_.]+)/g));
    expect(inPreloads('on')).toEqual(inMain(/\.send\(\s*((?:APPROVE|BAR|ONBOARD|OVERLAY|REPORT|SETTINGS)\.\w+)/g));
    // And nothing in shared/ipc.ts is a channel no bridge carries.
    const carried = new Set((['invoke', 'send', 'on'] as const).flatMap(inPreloads));
    for (const g of Object.keys(GROUPS) as Group[]) for (const name of Object.keys(named(g))) expect(carried, name).toContain(name);
  });
});

describe('the preload bridges, run against a stand-in Electron', () => {
  const windowListeners: Record<string, ((e: unknown) => void)[]> = {};
  let closed = 0;

  beforeAll(() => {
    vi.stubGlobal('window', { addEventListener: (type: string, fn: (e: unknown) => void) => void (windowListeners[type] ??= []).push(fn), close: () => void closed++ });
    vi.stubGlobal('document', { hasFocus: () => true });
  });
  afterAll(() => vi.unstubAllGlobals());

  async function load(file: string): Promise<Record<string, (...a: unknown[]) => unknown>> {
    fake.exposed.length = fake.sent.length = fake.listeners.length = 0;
    for (const k of Object.keys(windowListeners)) delete windowListeners[k];
    vi.resetModules();
    await BRIDGES[file]!.load();
    expect(fake.exposed).toHaveLength(1);
    expect(fake.exposed[0]!.key).toBe(BRIDGES[file]!.world);
    return fake.exposed[0]!.api as Record<string, (...a: unknown[]) => unknown>;
  }

  /** What a page could pass that is nothing like what a bridge expects: every field of it is a function. */
  const evil = () => 'evil';
  const junk = (): unknown => new Proxy({ kind: evil }, { get: (_t, k) => (k === Symbol.toPrimitive ? undefined : k === 'toString' ? () => 'junk' : evil) });

  /** Where in a message something other than text, a number, a yes or no, nothing, or audio samples sits. */
  function notPlain(v: unknown, at = 'message'): string[] {
    if (v === null || ['string', 'number', 'boolean', 'undefined'].includes(typeof v) || v instanceof Float32Array) return [];
    if (typeof v !== 'object') return [at];
    return Object.entries(v).flatMap(([k, x]) => notPlain(x, `${at}.${k}`));
  }

  describe.each(Object.entries(BRIDGES))('preload/%s.ts', (file, b) => {
    it('exposes functions only, and each sends one message of its own on a channel of its own', async () => {
      const api = await load(file);
      const names = Object.keys(api);
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) expect(typeof api[name], name).toBe('function');

      const passedOn: string[] = [];
      for (const name of names.filter((n) => !/^on[A-Z]/.test(n))) {
        const before = fake.sent.length;
        const closedBefore = closed;
        api[name]!(junk(), junk(), junk(), junk());
        const sent = fake.sent.slice(before);
        // The guide's "later" only closes its own window.
        if (closed > closedBefore) expect(sent, name).toEqual([]);
        else expect(sent, name).toHaveLength(1);
        for (const m of sent) {
          expect(Object.values(b.channels), `${name} → ${m.channel}`).toContain(m.channel);
          expect(m.args.length, name).toBeLessThanOrEqual(1);
          if (m.args.length) expect(Object.getPrototypeOf(m.args[0]), name).toBe(Object.prototype);
          if (notPlain(m.args[0]).length) passedOn.push(name);
        }
      }
      // Everything else reaches main as text, numbers and yes or no, whatever the page handed over.
      expect(passedOn.sort()).toEqual(b.passesOn);
    });

    it('never hands the page the event of a message from main, which carries the sender', async () => {
      const api = await load(file);
      const callbacks = Object.keys(api)
        .filter((n) => /^on[A-Z]/.test(n))
        .map((name) => {
          const cb = vi.fn();
          api[name]!(cb);
          return { name, cb };
        });
      const event = { sender: fake.ipcRenderer, senderId: 1, ports: [] };
      for (const l of fake.listeners) {
        expect(Object.values(b.channels), `listens on ${l.channel}`).toContain(l.channel);
        for (const payload of ['start', { refused: 'not now' }, { text: 'hello', id: 'a1', armMs: 0, x: 1, y: 2, note: null, fraction: 0.5 }]) l.fn(event, payload);
      }
      for (const { name, cb } of callbacks) {
        expect(cb, name).toHaveBeenCalled();
        for (const args of cb.mock.calls as unknown[][]) {
          expect(args.length, name).toBeLessThanOrEqual(1);
          for (const a of args) {
            expect(a, name).not.toBe(event);
            expect(a, name).not.toBe(fake.ipcRenderer);
            if (typeof a === 'object' && a !== null) expect(Object.values(a), name).not.toContain(fake.ipcRenderer);
          }
        }
      }
    });
  });

  it('the approval prompt marks a yes as the person’s only after a real click on the Yes button', async () => {
    const api = await load('approve');
    const click = (e: { isTrusted: boolean; target: { id?: string } | null }) => windowListeners.click!.forEach((fn) => fn(e));
    const answer = (...a: unknown[]) => {
      api.answer!(...a);
      return fake.sent.at(-1)!;
    };
    // A script in the page calls answer on its own.
    expect(answer('a7', 'yes')).toEqual({ how: 'send', channel: APPROVE.answer, args: [{ id: 'a7', answer: 'yes', trusted: false }] });
    // A script makes a click on the button: the browser marks it as not trusted.
    click({ isTrusted: false, target: { id: 'yes' } });
    expect(answer('a7', 'yes').args).toEqual([{ id: 'a7', answer: 'yes', trusted: false }]);
    // The person clicks somewhere else, and a script answers yes on the back of it.
    click({ isTrusted: true, target: { id: 'details' } });
    expect(answer('a7', 'yes').args).toEqual([{ id: 'a7', answer: 'yes', trusted: false }]);
    click({ isTrusted: true, target: null });
    expect(answer('a7', 'yes').args).toEqual([{ id: 'a7', answer: 'yes', trusted: false }]);
    // The person clicks Yes.
    click({ isTrusted: true, target: { id: 'yes' } });
    expect(answer('a7', 'yes').args).toEqual([{ id: 'a7', answer: 'yes', trusted: true }]);
    // Anything that is not exactly yes is a no, and the id is always text.
    expect(answer(7, 'YES').args).toEqual([{ id: '7', answer: 'no', trusted: true }]);
    expect(answer('a7', junk()).args).toEqual([{ id: 'a7', answer: 'no', trusted: true }]);
    // What the bridge sends is what the main process reads.
    expect(check.answer(answer('a7', 'yes').args[0])).toEqual({ id: 'a7', answer: 'yes', trusted: true });
  });

  it('the bar sends audio only as samples, and passes on only the talk actions it knows', async () => {
    const api = await load('bar');
    api.voiceEnd!(Array.from(second), '16000');
    expect(fake.sent.at(-1)!.args).toEqual([{ samples: new Float32Array(0), sampleRate: 16_000 }]);
    expect(check.audio(fake.sent.at(-1)!.args[0])).toBeNull();
    api.voiceEnd!(second, SAMPLE_RATE);
    expect(check.audio(fake.sent.at(-1)!.args[0])).toEqual({ samples: second, sampleRate: SAMPLE_RATE });

    const heard = vi.fn();
    api.onTalk!(heard);
    const talk = fake.listeners.find((l) => l.channel === BAR.talk)!;
    for (const a of ['start', 'release', 'cancel', 'shout', '', null, 7, {}, { refused: 7 }, ['start'], { refused: 'x'.repeat(2000) }]) talk.fn({}, a);
    expect(heard.mock.calls).toEqual([['start'], ['release'], ['cancel'], [{ refused: 'x'.repeat(500) }]]);
  });
});

// ---------------------------------------------------------------------------
// Push-to-talk, from the bar's message to the words

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const modelFiles: Record<string, Buffer> = { 'encoder.int8.onnx': randomBytes(2000), 'decoder.int8.onnx': randomBytes(500), 'joiner.int8.onnx': randomBytes(300), 'tokens.txt': Buffer.from('a 0\nb 1\n') };
const speechModel: SpeechModel = { ...PARAKEET_TDT_V2, id: 'launch-eve-speech', revision: 'r1', files: Object.entries(modelFiles).map(([name, b]) => ({ name, bytes: b.length, sha256: sha(b) })) };

/** Puts the model in its folder the way a finished download leaves it, so no server is needed. */
async function installByHand(modelsDir: string): Promise<void> {
  const dir = join(modelsDir, speechModel.id);
  await mkdir(dir, { recursive: true });
  for (const [name, b] of Object.entries(modelFiles)) await writeFile(join(dir, name), b);
  await writeFile(join(dir, MARKER), JSON.stringify({ id: speechModel.id, revision: speechModel.revision, files: Object.fromEntries(speechModel.files.map((f) => [f.name, f.sha256])) }));
}

/** A stand-in for the speech library. `fails` makes that many loads fail first, the way the real library does. */
function standIn(heard = 'Scroll down.', fails = 0) {
  let loads = 0;
  const fed: Float32Array[] = [];
  const sherpa: SherpaModule = {
    OfflineRecognizer: {
      createAsync: (config) => {
        // The real library's own words, read from sherpa-onnx-node 2.0.4 with a damaged model file.
        if (++loads <= fails) return Promise.reject(new Error(`Failed to create offline recognizer. Config:\n${JSON.stringify(config, null, 2)}`));
        return Promise.resolve({ createStream: () => ({ acceptWaveform: (w) => void fed.push(w.samples) }), decodeAsync: () => Promise.resolve({ text: heard }) });
      },
    },
  };
  return { sherpa, loads: () => loads, fed };
}

const speech = (seconds: number, level = 0.2) => Float32Array.from({ length: Math.round(SAMPLE_RATE * seconds) }, (_, i) => level * Math.sin(i / 8));
const NO_MODEL = 'Push-to-talk needs the speech model. Download it in Settings, under Voice.';

describe('push-to-talk in the engine', () => {
  let modelsDir = '';
  let emptyDir = '';
  beforeAll(async () => {
    modelsDir = await mkdtemp(join(tmpdir(), 'bungee-launch-eve-voice-'));
    emptyDir = await mkdtemp(join(tmpdir(), 'bungee-launch-eve-voice-none-'));
    await installByHand(modelsDir);
  });
  afterAll(async () => {
    await rm(modelsDir, { recursive: true, force: true });
    await rm(emptyDir, { recursive: true, force: true });
  });

  const service = (o: { library?: ReturnType<typeof standIn>; modulesDir?: string | null; dir?: string } = {}) => {
    const library = o.library ?? standIn();
    const s = new SpeechService({ modulesDir: null, modelsDir: o.dir ?? modelsDir, os: 'mac', model: speechModel, onProgress: () => undefined, ...(o.modulesDir === undefined ? { sherpa: library.sherpa } : { modulesDir: o.modulesDir }) });
    return { s, library };
  };

  it('says where to get the speech model when it is not downloaded, and does not load the library', async () => {
    const { s, library } = service({ dir: emptyDir });
    await expect(s.prepare()).rejects.toThrow(NO_MODEL);
    await expect(s.transcribe(speech(1), SAMPLE_RATE)).rejects.toThrow(NO_MODEL);
    expect(await s.status()).toMatchObject({ installed: false, loaded: false, problem: null });
    expect(library.loads()).toBe(0);
    expect(await readdir(emptyDir)).toEqual([]);
  });

  it('says this build has no speech library, not that a module could not be found', async () => {
    const none = service({ modulesDir: null }).s;
    for (const attempt of [() => none.prepare(), () => none.transcribe(speech(1), SAMPLE_RATE)]) await expect(attempt()).rejects.toThrow(/^This build of Bungee has no speech library\.$/);
    // A build whose modules folder has no library for this kind of computer.
    const wrong = service({ modulesDir: emptyDir }).s;
    const forThis = new RegExp(`^This build of Bungee has no speech library for ${process.platform} ${process.arch}\\.$`);
    for (const attempt of [() => wrong.prepare(), () => wrong.transcribe(speech(1), SAMPLE_RATE)]) await expect(attempt()).rejects.toThrow(forThis);
    expect((await wrong.status()).problem).toMatch(forThis);
  });

  const hasLibrary = (() => {
    const req = createRequire(join(desktop, 'package.json'));
    try {
      req.resolve('sherpa-onnx-node');
      req.resolve(`sherpa-onnx-${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}/package.json`);
      return true;
    } catch {
      return false;
    }
  })();

  it.skipIf(!hasLibrary)('finds the speech library this checkout has, without loading it', async () => {
    const { s } = service({ modulesDir: desktop });
    expect(await s.status()).toMatchObject({ installed: true, loaded: false, problem: null });
  });

  it('tries again after a load that failed, and drops the problem once the model loads', async () => {
    const { s, library } = service({ library: standIn('Scroll down.', 1) });
    await expect(s.transcribe(speech(1), SAMPLE_RATE)).rejects.toThrow(/^The speech model could not be loaded/);
    expect((await s.status()).problem).toMatch(/^The speech model could not be loaded/);
    expect(await s.transcribe(speech(1), SAMPLE_RATE)).toMatchObject({ heard: 'Scroll down.', run: true });
    expect(library.loads()).toBe(2);
    expect(await s.status()).toMatchObject({ loaded: true, problem: null });
    s.close();
  });

  it('says a model would not load in a sentence a person can read, without the library’s settings', async () => {
    const { s } = service({ library: standIn('Scroll down.', 1) });
    const said = await s.transcribe(speech(1), SAMPLE_RATE).then(
      () => '',
      (e: Error) => e.message,
    );
    // This text is shown in the bar and in Settings as it is.
    for (const text of [said, (await s.status()).problem ?? '']) {
      expect(text).toMatch(/^The speech model could not be loaded/);
      expect(text).not.toMatch(/featConfig|modelConfig|\n/);
      expect(text.length).toBeLessThan(300);
    }
  });

  it('forgets that a model would not load once that model is removed, so it can be downloaded again', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bungee-launch-eve-voice-bad-'));
    try {
      await installByHand(dir);
      const { s } = service({ dir, library: standIn('Scroll down.', 99) });
      await expect(s.transcribe(speech(1), SAMPLE_RATE)).rejects.toThrow(/could not be loaded/);
      const gone = await s.remove();
      expect(gone.installed).toBe(false);
      // Settings hides Download while there is a problem, and the bar refuses to listen: only a model can clear this.
      expect(gone.problem).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  type Becomes = 'refused' | 'heard as nothing' | 'heard as words' | 'heard as nothing or as words';
  const recordings: { name: string; message: () => unknown; becomes: Becomes }[] = [
    { name: 'one second of speech', message: () => ({ samples: speech(1), sampleRate: SAMPLE_RATE }), becomes: 'heard as words' },
    { name: 'exactly twenty seconds', message: () => ({ samples: speech(MAX_SECONDS), sampleRate: SAMPLE_RATE }), becomes: 'heard as words' },
    { name: 'samples far outside -1 to 1', message: () => ({ samples: speech(1, 1e30), sampleRate: SAMPLE_RATE }), becomes: 'heard as words' },
    { name: 'silence', message: () => ({ samples: new Float32Array(SAMPLE_RATE * 2), sampleRate: SAMPLE_RATE }), becomes: 'heard as nothing' },
    { name: 'a tap of a tenth of a second', message: () => ({ samples: speech(0.1), sampleRate: SAMPLE_RATE }), becomes: 'heard as nothing' },
    { name: 'a whisper too quiet to be speech', message: () => ({ samples: speech(1, 0.001), sampleRate: SAMPLE_RATE }), becomes: 'heard as nothing' },
    { name: 'only NaN', message: () => ({ samples: new Float32Array(SAMPLE_RATE).fill(Number.NaN), sampleRate: SAMPLE_RATE }), becomes: 'heard as nothing' },
    { name: 'speech with NaN in it', message: () => ({ samples: speech(1).fill(Number.NaN, 100, 200), sampleRate: SAMPLE_RATE }), becomes: 'heard as nothing or as words' },
    { name: 'speech with Infinity in it', message: () => ({ samples: speech(1).fill(Number.POSITIVE_INFINITY, 100, 200), sampleRate: SAMPLE_RATE }), becomes: 'heard as nothing or as words' },
    { name: 'an empty recording', message: () => ({ samples: new Float32Array(0), sampleRate: SAMPLE_RATE }), becomes: 'refused' },
    { name: 'one sample over twenty seconds', message: () => ({ samples: new Float32Array(SAMPLE_RATE * MAX_SECONDS + 1), sampleRate: SAMPLE_RATE }), becomes: 'refused' },
    { name: 'ten minutes', message: () => ({ samples: new Float32Array(SAMPLE_RATE * 600), sampleRate: SAMPLE_RATE }), becomes: 'refused' },
    { name: 'speech at 44.1 kHz', message: () => ({ samples: speech(1), sampleRate: 44_100 }), becomes: 'refused' },
    { name: 'speech with no rate', message: () => ({ samples: speech(1) }), becomes: 'refused' },
    { name: 'a plain array of numbers', message: () => ({ samples: Array.from(speech(1)), sampleRate: SAMPLE_RATE }), becomes: 'refused' },
    { name: '64-bit samples', message: () => ({ samples: Float64Array.from(speech(1)), sampleRate: SAMPLE_RATE }), becomes: 'refused' },
    { name: 'raw bytes', message: () => ({ samples: Buffer.from(speech(1).buffer), sampleRate: SAMPLE_RATE }), becomes: 'refused' },
    { name: 'the samples themselves, with nothing around them', message: () => speech(1), becomes: 'refused' },
  ];

  it.each(recordings)('a recording from the bar that is $name is $becomes, and nothing falls over', async ({ message, becomes }) => {
    const { s, library } = service();
    const audio = check.audio(message());
    if (becomes === 'refused') return void expect(audio).toBeNull();
    expect(audio).not.toBeNull();
    const t = await s.transcribe(audio!.samples, audio!.sampleRate);
    if (becomes === 'heard as nothing') {
      // Nothing worth hearing never reaches the library, so the gigabyte model is not loaded for it.
      expect(t).toMatchObject({ heard: '', text: '', run: false });
      expect(library.loads()).toBe(0);
    } else if (becomes === 'heard as words') {
      expect(t).toMatchObject({ heard: 'Scroll down.', run: true });
      expect(library.fed.at(-1)).toBeInstanceOf(Float32Array);
    } else {
      expect(['', 'Scroll down.']).toContain(t.heard);
    }
    s.close();
  });
});

describe('push-to-talk opens no connection', () => {
  let guard: NetworkGuard;
  let lookups = 0;
  let modelsDir = '';

  beforeAll(async () => {
    modelsDir = await mkdtemp(join(tmpdir(), 'bungee-launch-eve-offline-'));
    await installByHand(modelsDir);
    guard = installNetworkGuard();
    // The guard watches sockets, UDP and fetch. A name looked up on its own would slip past it, so that is counted too.
    vi.spyOn(dns, 'lookup').mockImplementation((() => void lookups++) as unknown as typeof dns.lookup);
    vi.spyOn(dns.promises, 'lookup').mockImplementation((() => Promise.reject(new Error(`lookup ${++lookups}`))) as unknown as typeof dns.promises.lookup);
  });
  afterAll(async () => {
    guard.restore();
    vi.restoreAllMocks();
    await rm(modelsDir, { recursive: true, force: true });
  });

  it('checks the model, loads it, hears a command, a sentence and silence, and removes it, all without the network', async () => {
    const library = standIn('scrawl down');
    const s = new SpeechService({ modulesDir: null, modelsDir, os: 'mac', model: speechModel, sherpa: library.sherpa, onProgress: () => undefined });
    expect(await s.status()).toMatchObject({ installed: true, problem: null });
    await s.prepare();
    const audio = check.audio({ samples: speech(2), sampleRate: SAMPLE_RATE })!;
    expect(await s.transcribe(audio.samples, audio.sampleRate)).toMatchObject({ heard: 'scrawl down', text: 'scroll down', corrected: true, run: true });
    expect(await s.transcribe(speech(MAX_SECONDS), SAMPLE_RATE)).toMatchObject({ heard: 'scrawl down' });
    expect(await s.transcribe(new Float32Array(SAMPLE_RATE), SAMPLE_RATE)).toMatchObject({ heard: '' });
    expect(library.loads()).toBe(1);
    // The folder holds the model and nothing else: no recording was written.
    expect((await readdir(join(modelsDir, speechModel.id))).sort()).toEqual([MARKER, ...Object.keys(modelFiles)].sort());
    expect(await s.remove()).toMatchObject({ installed: false, presentBytes: 0 });
    s.close();

    expect(guard.refused).toEqual([]);
    // Not even this computer was called: nothing was let through, because nothing was asked.
    expect(guard.allowed).toEqual([]);
    expect(lookups).toBe(0);
  });

  it('would have been caught: the same guard refuses a request that leaves this computer', async () => {
    await expect(fetch('https://example.invalid/')).rejects.toBeInstanceOf(NetworkRefused);
    expect(guard.refused).toEqual(['https://example.invalid']);
  });
});

// ---------------------------------------------------------------------------
// The doctor

const GB = 1024 ** 3;
const healthy: AppReport = {
  name: 'Bungee',
  version: '0.1.0',
  helper: { version: '1' },
  problem: null,
  permissions: { accessibility: 'granted', screenRecording: 'granted' },
  model: { label: 'qwen3-vl:2b-instruct', where: 'this-computer', endpoint: 'http://127.0.0.1:11434', problem: null },
  shortcut: { keys: '⌘⇧Space', problem: null },
  secureStorage: true,
  networkGuard: { blocked: 0 },
};

function probes(o: Partial<DoctorProbes> = {}): DoctorProbes {
  return {
    os: 'mac',
    osVersion: '26.3',
    arch: 'arm64',
    dataDir: '/Users/x/Library/Application Support/Bungee',
    dataDirMode: () => 0o40700,
    hasToken: () => true,
    freeBytes: () => 100 * GB,
    app: () => Promise.resolve(healthy),
    localServer: () => Promise.resolve({ version: '0.30.11', models: ['qwen3-vl:2b-instruct'], seeing: ['qwen3-vl:2b-instruct'] }),
    defaultLocalModel: 'qwen3-vl:2b-instruct',
    ...o,
  };
}

const withApp = (patch: Partial<AppReport>, o: Partial<DoctorProbes> = {}) => doctor(probes({ app: () => Promise.resolve({ ...healthy, ...patch }), ...o }));
const byId = (cs: Awaited<ReturnType<typeof doctor>>) => Object.fromEntries(cs.map((c) => [c.id, c]));
/** A line of the report must be words a person can read, whatever went wrong behind it. */
const readable = (text: string) => expect(text).not.toMatch(/undefined|\bnull\b|NaN|\[object |Error:|\n\s+at /);

describe('the doctor on permissions', () => {
  it('says a granted permission is on, and has nothing to fix', async () => {
    const all = await withApp({});
    const cs = byId(all);
    expect(cs.accessibility).toMatchObject({ state: 'ok', detail: 'On: Bungee can read controls and act.' });
    expect(cs['screen-recording']!.state).toBe('ok');
    expect(cs['screen-recording']!.detail).toMatch(/^On: /);
    expect(doctorText(all)).not.toMatch(/Fix:/);
  });

  it.each(['denied', 'not-determined'])('says what a %s permission stops, and the command that opens the right page', async (state) => {
    const all = await withApp({ permissions: { accessibility: state, screenRecording: state } });
    const cs = byId(all);
    expect(cs.accessibility!.state).toBe('bad');
    expect(cs.accessibility!.detail).toBe('Off: Bungee can neither read the screen’s controls nor act.');
    expect(cs.accessibility!.fix).toMatch(/^bungee permissions open accessibility, then turn on Bungee\. Already on there\? .+ Reset under Permissions in Bungee’s Settings/);
    // Without Screen Recording Bungee still works, so it is something to look at, not a problem.
    expect(cs['screen-recording']!.state).toBe('warn');
    expect(cs['screen-recording']!.detail).toMatch(/^Off: Bungee works from the list of controls only/);
    expect(cs['screen-recording']!.fix).toBe('bungee permissions open screen-recording');
    const text = doctorText(all);
    expect(text).toContain('✗ Accessibility: Off');
    expect(text).toContain('    Fix: bungee permissions open accessibility');
    expect(text).toContain('! Screen Recording: Off');
    expect(text).toContain('    Fix: bungee permissions open screen-recording');
    expect(text).toMatch(/1 problem to fix, 1 to look at\.$/);
    readable(text);
  });

  it('names fixes that are commands the bungee command line takes', async () => {
    const cs = byId(await withApp({ permissions: { accessibility: 'denied', screenRecording: 'denied' } }));
    const command = (fix: string) => /^bungee ([a-z -]+)/.exec(fix)![1]!.trim().split(' ');
    expect(parseArgs(command(cs.accessibility!.fix!)).command).toEqual({ cmd: 'permissions-open', pane: 'accessibility' });
    expect(parseArgs(command(cs['screen-recording']!.fix!)).command).toEqual({ cmd: 'permissions-open', pane: 'screenRecording' });
  });

  it('looks at one permission at a time', async () => {
    const all = await withApp({ permissions: { accessibility: 'granted', screenRecording: 'denied' } });
    expect(byId(all).accessibility!.state).toBe('ok');
    expect(byId(all)['screen-recording']!.state).toBe('warn');
    expect(doctorText(all)).toMatch(/Nothing broken; 1 thing to look at\.$/);
  });

  it.each(['win', 'linux'] as const)('reports no permission problem on %s, where the helper says none is needed', async (os) => {
    const all = await withApp({ permissions: { accessibility: 'not-needed', screenRecording: 'not-needed' } }, { os });
    const cs = byId(all);
    expect(cs.accessibility).toBeUndefined();
    expect(cs['screen-recording']).toBeUndefined();
    expect(all.filter((c) => c.state === 'bad')).toEqual([]);
    readable(doctorText(all));
  });

  it.each([
    ['could not be read', null],
    ['came back as unknown', { accessibility: 'unknown', screenRecording: 'unknown' }],
  ])('never says a permission is on when it %s, and still says what to do', async (_what, permissions) => {
    const cs = byId(await withApp({ permissions }));
    for (const id of ['accessibility', 'screen-recording']) {
      expect(cs[id]!.state, id).not.toBe('ok');
      expect(cs[id]!.fix, id).toMatch(/^bungee permissions open /);
    }
  });

  it('does not say a permission is off when it could not be read, as when the helper is not running', async () => {
    // Off is a claim about a switch in System Settings, and here the doctor did not see that switch.
    for (const permissions of [null, { accessibility: 'unknown', screenRecording: 'unknown' }]) {
      const cs = byId(await withApp({ helper: null, problem: 'it exited', permissions }));
      expect(cs.helper!.state).toBe('bad');
      for (const id of ['accessibility', 'screen-recording']) expect(cs[id]?.detail ?? '', id).not.toMatch(/^Off\b/);
    }
  });

  it.each([
    ['with the reason the app gave', 'the helper is missing from this copy of Bungee', 'Not running: the helper is missing from this copy of Bungee.'],
    ['with no reason', null, 'Not running.'],
  ])('says the desktop helper is not running, %s, and what to do', async (_what, problem, detail) => {
    const all = await withApp({ helper: null, problem, permissions: null });
    const helper = byId(all).helper!;
    expect(helper).toEqual({ id: 'helper', title: 'Desktop helper', state: 'bad', detail, fix: 'Quit Bungee and open it again. If it keeps happening, reinstall it.' });
    const text = doctorText(all);
    expect(text).toContain(`✗ Desktop helper: ${detail}\n    Fix: Quit Bungee and open it again.`);
    readable(text);
  });

  it('says the helper is running, with its version when it gave one', async () => {
    expect(byId(await withApp({ helper: { version: '7' } })).helper).toMatchObject({ state: 'ok', detail: 'Running (7)' });
    expect(byId(await withApp({ helper: {} })).helper).toMatchObject({ state: 'ok', detail: 'Running' });
  });
});

describe('the doctor when a probe fails', () => {
  const boom = () => Promise.reject(new Error('boom'));

  it('still gives every line in plain words when nothing can be read', async () => {
    const all = await doctor(probes({ dataDirMode: () => null, freeBytes: () => null, hasToken: () => false, app: boom, localServer: boom, speech: boom }));
    const cs = byId(all);
    expect(Object.keys(cs)).toEqual(['system', 'data-folder', 'disk', 'app', 'local-model', 'speech']);
    expect(cs.disk).toMatchObject({ state: 'skip', detail: 'Could not read the free space.' });
    expect(cs.app).toMatchObject({ state: 'warn', fix: 'Open Bungee, then run bungee doctor again to check permissions and the model.' });
    expect(cs['local-model']!.fix).toBe('Install Ollama from ollama.com, then: ollama pull qwen3-vl:2b-instruct');
    expect(cs.speech).toMatchObject({ state: 'skip', detail: 'Not checked here. Typing always works.' });
    for (const c of all) {
      expect(c.title.length).toBeGreaterThan(0);
      expect(c.detail.length).toBeGreaterThan(0);
      if (c.state === 'bad' || c.state === 'warn') expect(c.fix ?? c.detail, c.id).toMatch(/\w/);
    }
    readable(doctorText(all));
  });

  it('does not let a speech probe that fails hide a healthy app', async () => {
    const all = await doctor(probes({ speech: boom }));
    expect(all.filter((c) => c.state === 'bad' || c.state === 'warn')).toEqual([]);
    expect(byId(all).speech!.state).toBe('skip');
  });

  it('reads the real folder facts without failing for a folder that is not there', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bungee-launch-eve-doctor-'));
    try {
      const missing = join(dir, 'not', 'made', 'yet');
      expect(folderMode(missing)).toBeNull();
      expect(folderMode(dir)! & 0o040000).toBe(0o040000);
      // Free space is read from the nearest folder that exists.
      expect(freeBytesAt(missing)).toBeGreaterThan(0);
      expect(freeBytesAt(dir)).toBeGreaterThan(0);
      expect(folderMode('a\0b')).toBeNull();
      expect(freeBytesAt('a\0b') === null || typeof freeBytesAt('a\0b') === 'number').toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  const waitsForever = ((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error)))) as unknown as typeof fetch;
  const answers = (body: string, status = 200) => (() => Promise.resolve(new Response(body, { status }))) as unknown as typeof fetch;
  const servers: [string, typeof fetch][] = [
    ['nothing listens', (() => Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch],
    ['asking fails at once', (() => {
      throw new Error('boom');
    }) as unknown as typeof fetch],
    ['every answer is an error page', answers('<html>no</html>', 500)],
    ['the answer is a web page, not JSON', answers('<html>hello</html>')],
    ['the answer is JSON of another shape', answers('{"version":[1],"models":"many","data":7}')],
    ['the answer is the word null', answers('null')],
    ['the list of models holds nothing but null', answers('{"models":[null],"data":[null]}')],
    ['nothing answers before the wait runs out', waitsForever],
  ];

  it.each(servers)('finds no local model server, without failing or leaving this computer, when %s', async (_what, fetchImpl) => {
    const asked: string[] = [];
    const counting = ((url: string, init?: RequestInit) => {
      asked.push(url);
      return fetchImpl(url, init);
    }) as unknown as typeof fetch;
    const found = await probeLocal(counting, 40);
    // Whatever answered, it is nothing or a server with lists of names. Never a throw.
    if (found !== null) {
      expect(found.models.every((m) => typeof m === 'string')).toBe(true);
      expect(found.seeing.every((m) => typeof m === 'string')).toBe(true);
    }
    expect(asked.length).toBeGreaterThan(0);
    for (const url of asked) expect(isLoopback(new URL(url).hostname), url).toBe(true);
    const all = await doctor(probes({ localServer: () => Promise.resolve(found) }));
    expect(byId(all)['local-model']!.state).toBe(found?.models.length ? 'ok' : 'warn');
    readable(doctorText(all));
  });
});

// ---------------------------------------------------------------------------
// The pictures

/** What is wrong with a piece of XML, or null when it is well formed. Small on purpose: tags, attributes, comments, entities. */
function xmlProblem(src: string): string | null {
  const TAG = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_:][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
  const bareAmpersand = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/;
  /** Comments, processing instructions and CDATA: skipped whole. */
  const ASIDES = [['<!--', '-->'], ['<?', '?>'], ['<![CDATA[', ']]>']] as const;
  const open: string[] = [];
  let roots = 0;
  let i = 0;
  while (i < src.length) {
    if (src[i] !== '<') {
      const next = src.indexOf('<', i);
      const text = src.slice(i, next < 0 ? src.length : next);
      if (!open.length && text.trim()) return `text outside the root at ${i}`;
      if (bareAmpersand.test(text)) return `an & that is not an entity after ${i}`;
      i += text.length;
      continue;
    }
    const aside = ASIDES.find(([start]) => src.startsWith(start, i));
    if (aside) {
      const [start, end] = aside;
      const stop = src.indexOf(end, i + start.length);
      if (stop < 0) return `${start} at ${i} never ends`;
      if (start === '<!--' && src.slice(i + 4, stop).includes('--')) return `two dashes inside the comment at ${i}`;
      i = stop + end.length;
      continue;
    }
    TAG.lastIndex = i;
    const m = TAG.exec(src);
    if (!m) return `a tag that is not well formed at ${i}: ${src.slice(i, i + 40)}`;
    const [, closing, name, attributes, empty] = m as unknown as [string, string, string, string, string];
    if (closing) {
      if (attributes || empty) return `</${name}> at ${i} has more than a name`;
      if (open.pop() !== name) return `</${name}> at ${i} closes something else`;
    } else {
      const names = [...attributes.matchAll(/\s+([A-Za-z_:][\w:.-]*)\s*=\s*(?:"[^"]*"|'[^']*')/g)].map((a) => a[1]!);
      if (new Set(names).size !== names.length) return `<${name}> at ${i} has an attribute twice`;
      if (bareAmpersand.test(attributes)) return `<${name}> at ${i} has an & that is not an entity`;
      if (!open.length && ++roots > 1) return `a second root, <${name}>, at ${i}`;
      if (!empty) open.push(name);
    }
    i = TAG.lastIndex;
  }
  if (open.length) return `<${open.at(-1)}> is never closed`;
  return roots === 1 ? null : 'no root element';
}

const NAMESPACES = ['http://www.w3.org/2000/svg', 'http://www.w3.org/1999/xlink'];

/** Everything in an SVG that could run or fetch something when the picture is shown. */
function svgDangers(src: string): string[] {
  const found: string[] = [];
  const rule = (what: string, re: RegExp) => {
    if (re.test(src)) found.push(what);
  };
  rule('a script', /<script\b/i);
  rule('an event handler', /\son[a-z]+\s*=/i);
  rule('a javascript: address', /javascript:/i);
  rule('a page inside the picture', /<(foreignObject|iframe|object|embed|audio|video)\b/i);
  rule('a document type or an entity', /<!(DOCTYPE|ENTITY)/i);
  rule('an imported style sheet', /@import/i);
  for (const m of src.matchAll(/url\(\s*(['"]?)([^'")]*)/g)) if (!/^(#|data:)/.test(m[2]!)) found.push(`url(${m[2]!.slice(0, 40)})`);
  for (const m of src.matchAll(/\s(?:xlink:)?(?:href|src)\s*=\s*(['"])(.*?)\1/g)) if (!/^(#|data:)/.test(m[2]!)) found.push(`a link to ${m[2]!.slice(0, 40)}`);
  for (const m of src.matchAll(/(?:https?|ftp|wss?):\/\/[^\s"'<>)]+/gi)) if (!NAMESPACES.includes(m[0])) found.push(`the address ${m[0].slice(0, 40)}`);
  for (const m of src.matchAll(/@font-face\s*\{[^}]*\}/g)) if (!/src:\s*url\(\s*['"]?data:font\//.test(m[0])) found.push('a font that is not inside the file');
  return found;
}

describe('the pictures', () => {
  it('the checks used here catch a broken or unsafe file', () => {
    expect(xmlProblem('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><g id="a" class=\'b\'/><text>a &amp; b &#x27;</text><!-- note --><![CDATA[ < & > ]]></svg>\n')).toBeNull();
    for (const broken of ['', 'svg', '<svg>', '<svg><g></svg>', '<svg></g></svg>', '<svg/><svg/>', '<svg></svg> more', '<svg a=1></svg>', '<svg a="1" a="2"></svg>', '<svg a="<"></svg>', '<svg>a & b</svg>', '<svg a="&nbsp"></svg>', '<svg><!-- a -- b --></svg>', '<svg><!-- never ends</svg>', '<svg></svg', '<svg></svg x="1">']) {
      expect(xmlProblem(broken), broken).not.toBeNull();
    }
    const svg = (inside: string, attributes = '') => `<svg xmlns="http://www.w3.org/2000/svg"${attributes}>${inside}</svg>`;
    expect(svgDangers(svg('<style>@font-face{font-family:"A";src:url(data:font/woff2;base64,AAAA) format("woff2")}</style><use href="#a"/><rect fill="url(#g)"/>', ' xmlns:xlink="http://www.w3.org/1999/xlink"'))).toEqual([]);
    for (const unsafe of [
      svg('<script>alert(1)</script>'),
      svg('', ' onload="alert(1)"'),
      svg('<a href="javascript:alert(1)">x</a>'),
      svg('<foreignObject><body/></foreignObject>'),
      svg('<image href="https://example.invalid/track.png"/>'),
      svg('<image xlink:href="//example.invalid/track.png"/>'),
      svg('<use href="other.svg#a"/>'),
      svg('<style>@import "https://example.invalid/font.css";</style>'),
      svg('<style>@font-face{font-family:"A";src:url(https://example.invalid/a.woff2)}</style>'),
      svg('<style>@font-face{font-family:"A";src:local("Arial")}</style>'),
      svg('<rect fill="url(http://example.invalid/g.svg#g)"/>'),
      `<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]>${svg('&x;')}`,
    ]) {
      expect(svgDangers(unsafe), unsafe).not.toEqual([]);
    }
  });

  const pictures: [string, string, { describedInside: boolean }][] = [
    ['docs/assets/banner.svg', join(repo, 'docs', 'assets', 'banner.svg'), { describedInside: true }],
    ['docs/assets/demo.svg', join(repo, 'docs', 'assets', 'demo.svg'), { describedInside: true }],
    ['apps/desktop/assets/mark.svg', join(desktop, 'assets', 'mark.svg'), { describedInside: false }],
  ];

  it.each(pictures)('%s is well-formed, runs nothing, fetches nothing and is under 100 KB', (_name, path, { describedInside }) => {
    expect(statSync(path).size).toBeGreaterThan(200);
    expect(statSync(path).size).toBeLessThan(100 * 1024);
    const src = readFileSync(path, 'utf8');
    expect(src).not.toContain('\uFFFD');
    expect(xmlProblem(src)).toBeNull();
    expect(svgDangers(src)).toEqual([]);
    const root = /^(?:<\?xml[^>]*\?>\s*)?<svg\s([^>]*)>/.exec(src)?.[1] ?? '';
    expect(root).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(root).toMatch(/viewBox="0 0 \d+ \d+"/);
    if (describedInside) {
      // GitHub and npm show these in an <img>, so the picture names itself for a screen reader.
      expect(root).toContain('role="img"');
      expect(src).toMatch(/<title id="t">[^<]{10,}<\/title>/);
      expect(src).toMatch(/<desc id="d">[^<]{10,}<\/desc>/);
    }
  });

  it('the README shows both pictures from docs/assets, where the npm package copies them from', () => {
    const readme = readFileSync(join(repo, 'README.md'), 'utf8');
    for (const f of ['banner.svg', 'demo.svg']) expect(readme).toContain(`src="docs/assets/${f}"`);
  });

  const png = (name: string) => {
    const b = readFileSync(join(desktop, 'assets', name));
    return { signature: b.subarray(0, 8).toString('hex'), header: b.subarray(12, 16).toString('latin1'), width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  };

  it('the app icon that packaging builds every size from is a 1024 pixel square PNG', () => {
    expect(png('icon.png')).toEqual({ signature: '89504e470d0a1a0a', header: 'IHDR', width: 1024, height: 1024 });
  });

  it('the Windows icon holds every size from 16 to 256 pixels, each one a whole image', () => {
    const b = readFileSync(join(desktop, 'assets', 'icon.ico'));
    expect([b.readUInt16LE(0), b.readUInt16LE(2)]).toEqual([0, 1]);
    const count = b.readUInt16LE(4);
    const sizes: number[] = [];
    for (let n = 0; n < count; n++) {
      const at = 6 + n * 16;
      const [width, height] = [b[at]! || 256, b[at + 1]! || 256];
      const [bytes, offset] = [b.readUInt32LE(at + 8), b.readUInt32LE(at + 12)];
      expect(width).toBe(height);
      expect(offset + bytes).toBeLessThanOrEqual(b.length);
      // Each is a PNG, or a bitmap with its 40-byte header.
      expect(['89504e47', '28000000']).toContain(b.subarray(offset, offset + 4).toString('hex'));
      sizes.push(width);
    }
    for (const needed of [16, 32, 48, 256]) expect(sizes).toContain(needed);
  });

  it.each([
    ['tray.png', 16],
    ['tray@2x.png', 32],
    ['trayTemplate.png', 16],
    ['trayTemplate@2x.png', 32],
  ])('the menu bar picture %s is a %d pixel square PNG', (name, size) => {
    expect(png(name)).toEqual({ signature: '89504e470d0a1a0a', header: 'IHDR', width: size, height: size });
  });
});
