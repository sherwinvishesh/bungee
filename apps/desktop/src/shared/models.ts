// The model choice, as the settings file stores it and the Settings window shows
// it. Plain data only, so the window can use it without loading any provider code.

import type { DoctorCheck } from '@bungee/core';

export type AgentKind = 'codex' | 'claude-code' | 'antigravity';
export type ModelKind = 'ollama' | 'openai' | 'openai-compatible' | 'anthropic' | 'gemini' | AgentKind;

export interface ModelChoice {
  kind: ModelKind;
  model: string;
  /** For Ollama on another port, a compatible server, or a proxy. */
  baseUrl?: string;
  /** For local models: how many tokens the model is loaded with. */
  contextTokens?: number;
}

export interface KindInfo {
  kind: ModelKind;
  /** What the person picks. */
  label: string;
  /** One line under the choice. */
  blurb: string;
  needsKey: boolean;
  /** Can take a base address. */
  takesUrl: boolean;
  /** A coding agent of the person's own: it has its own sign-in and its own model. */
  agent?: true;
  defaultModel: string;
  /** Offered in the model field; the person can type any other. */
  suggestions: string[];
  /** Where to get a key, in words. */
  keyHelp: string;
}

export const KINDS: readonly KindInfo[] = [
  {
    kind: 'ollama',
    label: 'On this computer (Ollama)',
    blurb: 'Free and private. Nothing leaves this computer. Slower, and less able on long tasks.',
    needsKey: false,
    takesUrl: true,
    defaultModel: 'qwen3-vl:2b-instruct',
    suggestions: ['qwen3-vl:2b-instruct', 'qwen3-vl:4b-instruct', 'qwen3-vl:8b-instruct'],
    keyHelp: '',
  },
  {
    kind: 'openai',
    label: 'OpenAI',
    blurb: 'Fast and able. Uses your OpenAI API key and is billed to it.',
    needsKey: true,
    takesUrl: false,
    defaultModel: 'gpt-6-luna',
    suggestions: ['gpt-6-luna', 'gpt-6.1-terra'],
    keyHelp: 'Create a key at platform.openai.com, under API keys.',
  },
  {
    kind: 'anthropic',
    label: 'Anthropic',
    blurb: 'Uses your Anthropic API key and is billed to it.',
    needsKey: true,
    takesUrl: false,
    defaultModel: 'claude-haiku-5-5',
    suggestions: ['claude-haiku-5-5', 'claude-sonnet-5-6'],
    keyHelp: 'Create a key at console.anthropic.com, under API keys.',
  },
  {
    kind: 'gemini',
    label: 'Google Gemini',
    blurb: 'Uses your Gemini API key and is billed to it.',
    needsKey: true,
    takesUrl: false,
    // Google offers the 2.5 models only to accounts that used them before, so a new key would fail with one.
    defaultModel: 'gemini-3.5-flash-lite',
    suggestions: ['gemini-3.5-flash-lite', 'gemini-3.8-flash'],
    keyHelp: 'Create a key in Google AI Studio.',
  },
  {
    kind: 'openai-compatible',
    label: 'My own server',
    blurb: 'Any server that speaks the OpenAI Chat Completions format: LM Studio, vLLM, llama.cpp, a gateway.',
    needsKey: false,
    takesUrl: true,
    defaultModel: '',
    suggestions: [],
    keyHelp: 'Only if your server asks for one.',
  },
  {
    kind: 'codex',
    label: 'Codex',
    blurb: 'Bungee gives each job to the Codex you have, with your own sign-in. No key needed here.',
    needsKey: false,
    takesUrl: false,
    agent: true,
    defaultModel: '',
    suggestions: [],
    keyHelp: '',
  },
  {
    kind: 'claude-code',
    label: 'Claude Code',
    blurb: 'Bungee gives each job to the Claude Code you have. It runs on an Anthropic API key or your company’s cloud account, not on a Claude plan.',
    needsKey: false,
    takesUrl: false,
    agent: true,
    defaultModel: '',
    suggestions: ['haiku', 'sonnet', 'opus'],
    keyHelp: '',
  },
  {
    kind: 'antigravity',
    label: 'Antigravity',
    blurb: 'Bungee gives each job to Antigravity’s command line, agy, with your own sign-in. No key needed here.',
    needsKey: false,
    takesUrl: false,
    agent: true,
    defaultModel: '',
    suggestions: [],
    keyHelp: '',
  },
];

/**
 * For a coding agent, the other way round: the agent asks and Bungee does it. The words to show beside
 * the choice, and the command that sets it up. For Claude Code they say first why a Claude plan cannot
 * do the thinking for Bungee, since that is where most people with a plan find out.
 */
export function otherWay(kind: ModelKind): { words: string; command: string } | null {
  const k = KINDS.find((x) => x.kind === kind);
  if (!k?.agent) return null;
  const command = `npx bungee-irci connect ${kind}`;
  return kind === 'claude-code'
    ? { words: 'On a Claude plan this cannot work: Anthropic does not let other apps run on a plan. It does work the other way round. Paste this into Terminal, then ask Claude Code to use Bungee:', command }
    : { words: `It works the other way round too. Paste this into Terminal, then ask ${k.label} to use Bungee:`, command };
}

export function kindInfo(kind: ModelKind): KindInfo {
  return KINDS.find((k) => k.kind === kind)!;
}

export const DEFAULT_CHOICE: ModelChoice = { kind: 'ollama', model: kindInfo('ollama').defaultModel };

/** Onboarding may only download the local models Bungee suggests, never a name a page made up. */
export function pullable(model: unknown): model is string {
  return typeof model === 'string' && kindInfo('ollama').suggestions.includes(model);
}

const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;

/** A base address Bungee will send requests to: http or https, no credentials in it. */
export function cleanUrl(v: unknown): string | null {
  if (typeof v !== 'string' || v.length === 0 || v.length > 300) return null;
  let u: URL;
  try {
    u = new URL(v.trim());
  } catch {
    return null;
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.search || u.hash) return null;
  return u.toString().replace(/\/+$/, '');
}

/**
 * An address as people type it, with the scheme they left out: http for this computer and the home
 * network, https for anything else, so a key never goes over the open internet unprotected by accident.
 */
export function typedUrl(v: string): string {
  const s = v.trim();
  if (!s || /^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
  const host = (/^\[[^\]]*\]|^[^/:?#]*/.exec(s)?.[0] ?? '').toLowerCase();
  // The same places whereIs() in the providers package counts as this computer or the local network.
  const near = host.startsWith('[')
    ? /^\[(?:::1\]|f[cd]|fe80)/.test(host)
    : host === 'localhost' || !host.includes('.') || /\.(?:local|lan|home\.arpa|localhost)$/.test(host) || /^(?:127\.|10\.|0\.0\.0\.0$|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host);
  return `${near ? 'http' : 'https'}://${s}`;
}

/** What is wrong with a model choice, in words that say what to change; null when nothing is. */
export function choiceProblem(raw: unknown): string | null {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const info = KINDS.find((k) => k.kind === o.kind);
  if (!info) return 'Choose where the model runs first.';
  if (info.agent && (o.model === undefined || o.model === '')) return null;
  if (typeof o.model !== 'string' || !o.model.trim()) return 'Type the model’s name.';
  if (!nameOk(info.kind, o.model.trim())) return 'That model name can’t be used. Copy it exactly as the server lists it: no spaces, and at most 128 characters.';
  if (o.baseUrl !== undefined && o.baseUrl !== '' && info.takesUrl && !cleanUrl(o.baseUrl)) return 'That address can’t be used. It should look like http://localhost:1234/v1, with nothing after a ? or #, and no name or password in it.';
  return null;
}

/** Some servers name a model by the folder it was loaded from. Only a name sent inside a request may start with a slash. */
function nameOk(kind: ModelKind, model: string): boolean {
  return MODEL_NAME.test(kind === 'openai-compatible' ? model.replace(/^\//, '') : model) && model.length <= 128;
}

/** Anything unreadable falls back to the default choice; a bad optional value is dropped. */
export function parseChoice(raw: unknown): ModelChoice {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const info = KINDS.find((k) => k.kind === o.kind);
  if (!info) return { ...DEFAULT_CHOICE };
  const model = typeof o.model === 'string' && nameOk(info.kind, o.model.trim()) ? o.model.trim() : info.defaultModel;
  const out: ModelChoice = { kind: info.kind, model };
  const url = info.takesUrl ? cleanUrl(o.baseUrl) : null;
  if (url) out.baseUrl = url;
  if (typeof o.contextTokens === 'number' && Number.isInteger(o.contextTokens) && o.contextTokens >= 2048 && o.contextTokens <= 1_048_576) out.contextTokens = o.contextTokens;
  return out;
}

/** A key as pasted: trimmed, one line, printable, and a sensible length. Never echoed back. */
export function cleanKey(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const k = v.trim();
  if (k.length < 8 || k.length > 512) return null;
  return /^[\x21-\x7e]+$/.test(k) ? k : null;
}

// ---------------------------------------------------------------------------
// What the Settings window shows.

export interface ModelStatus {
  /** "gpt-6-luna on OpenAI" */
  label: string;
  where: 'this-computer' | 'local-network' | 'cloud' | 'none';
  endpoint: string;
  receives: { text: boolean; screenshots: boolean; audio: boolean };
  /** Why the model can't be used yet, in plain words, or null when it can. */
  problem: string | null;
}

export interface KeyStatus {
  /** Saved for this provider. */
  saved: boolean;
  /**
   * 'file' when saved in Bungee's folder, readable only by this user; 'keychain' when the
   * person turned on the Keychain lock; 'session' when kept in memory only until Bungee
   * quits; 'environment' in a development build.
   */
  where: 'file' | 'keychain' | 'session' | 'environment' | null;
}

/**
 * One tiny request with the key just saved. `checked` is false when the provider
 * could not be reached (offline, a firewall, its servers down): the key is neither
 * good nor bad yet, and `message` says why.
 */
export interface KeyCheck {
  ok: boolean;
  checked: boolean;
  message: string;
  /** The key itself is wrong, so pasting it again is the fix. An account with no credit needs something else. */
  paste?: boolean;
}

export interface ProbeView {
  ok: boolean;
  message: string;
  vision?: boolean | 'unknown';
  tools?: boolean | 'unknown';
  structuredOutput?: string;
  firstTokenMs?: number | null;
  tokensPerSecond?: number | null;
  contextWindow?: number | null;
  notes?: string[];
}

/** Whether a picture of the window may go to the model when the list of elements is too thin. */
export type ScreenshotSetting = 'when-needed' | 'never';

export interface SettingsView {
  choice: ModelChoice;
  model: ModelStatus;
  keys: Record<ModelKind, KeyStatus>;
  /** False when the system has no secret store to encrypt keys with. */
  secureStorage: boolean;
  /** The person turned on the Keychain lock: saved keys are encrypted with the system's secret store. Off by default. */
  lockKeys: boolean;
  mode: 'preview' | 'background' | 'drive';
  level: 'every-step' | 'smart' | 'free-run';
  screenshots: ScreenshotSetting;
  /** The bar's shortcut as people read it (⌘⇧Space). */
  shortcut: string;
  /** The same shortcut as stored (CommandOrControl+Shift+Space). */
  shortcutKeys: string;
  /** The default, as people read it, for "Use the default". */
  shortcutDefault: string;
  /** Set when the shortcut couldn't be registered, usually because another app has it. */
  shortcutProblem: string | null;
  /** process.platform, so Settings words keys the way this system does. */
  platform: string;
  permissions: { accessibility: string; screenRecording: string } | null;
  version: string;
  dataDir: string;
  /** Folders approved for the file tools. */
  fileFolders: string[];
  /** Whether moving to the bin works on this system. */
  binAvailable: boolean;
  vaultDays: number;
  vaultGb: number;
  /** The person's own excluded apps, and the built-in ones that can't be removed. */
  excludedApps: string[];
  alwaysExcluded: string[];
  maxCostUsd: number;
  voice: VoiceSettingsView;
}

/** The speech model on this computer, as Settings shows it. */
export interface SpeechModelView {
  id: string;
  label: string;
  licence: string;
  credit: string;
  page: string;
  bytes: number;
  installed: boolean;
  presentBytes: number;
  downloading: boolean;
  /** Why push-to-talk can't work in this build, or null. */
  problem: string | null;
}

export interface VoiceSettingsView {
  talk: boolean;
  afterSpeaking: 'run' | 'fill';
  spokenReplies: boolean;
  /** Null while the engine is starting. */
  speech: SpeechModelView | null;
  /** One sentence: who hears the person's voice with the current setup. */
  whoHears: string;
  /** The system's microphone permission for Bungee: granted, denied, not asked yet, or not needed on this system. */
  microphone: 'granted' | 'denied' | 'not-determined' | 'not-needed';
  /** The key to hold in the bar, in this system's words. */
  talkKey: string;
}

/** What onboarding found about the local model server. */
export interface LocalServerView {
  running: boolean;
  /** Which server answered: Ollama first, then LM Studio. */
  server: 'ollama' | 'lmstudio' | null;
  /** LM Studio's OpenAI-style address; null for Ollama. */
  baseUrl: string | null;
  version: string | null;
  models: string[];
  /** The downloaded models that can see pictures, which Bungee needs. */
  seeing: string[];
  suggested: string;
}

/** A coding agent on this computer, and whether it can use Bungee. */
export interface AgentView {
  agent: AgentKind;
  name: string;
  found: boolean;
  connected: boolean;
}

export interface AgentsAnswer {
  ok: boolean;
  message: string;
  agents: AgentView[];
}

export interface PullProgress {
  model: string;
  fraction: number;
  status: string;
}

/** The diagnostics page: the same checks as `bungee doctor`. */
export interface DiagnosticsView {
  version: string;
  checks: DoctorCheck[];
}

export interface ExcludedAnswer {
  ok: boolean;
  message?: string;
  view: SettingsView;
}

export interface FolderAnswer {
  ok: boolean;
  message?: string;
  view: SettingsView;
}
