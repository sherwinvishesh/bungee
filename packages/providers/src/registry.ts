// Turns a saved choice into an adapter. There is exactly one adapter per
// task: if it fails, the task stops and says why. Nothing here ever falls
// back to a different provider.

import type { ModelProvider, StructuredOutput } from '@bungee/core';
import { AgentProvider, type AgentHost, type AgentKind } from '@bungee/agents';
import { AnthropicProvider } from './anthropic';
import { GeminiProvider } from './gemini';
import { OllamaProvider } from './ollama';
import { CompatibleProvider, OpenAIProvider } from './openai';
import type { Timeouts } from './shared/http';

export type ProviderKind = 'ollama' | 'openai' | 'openai-compatible' | 'anthropic' | 'gemini' | AgentKind;

export interface ProviderConfig {
  kind: ProviderKind;
  model: string;
  /** For Ollama and compatible servers, or a proxy. */
  baseUrl?: string;
  /** Plain name for a compatible server. */
  label?: string;
  contextTokens?: number;
  structuredOutput?: StructuredOutput;
  timeouts?: Partial<Timeouts>;
  /** What a coding agent needs from the app that starts it. */
  host?: AgentHost;
}

export const KEY_NEEDED: Record<ProviderKind, boolean> = {
  ollama: false,
  openai: true,
  'openai-compatible': false,
  anthropic: true,
  gemini: true,
  // Each has a sign-in of its own.
  'claude-code': false,
  codex: false,
  antigravity: false,
};

/** Defaults chosen for speed on screen tasks; see docs/adr/0006-model-providers.md. */
export const DEFAULT_MODEL: Record<ProviderKind, string> = {
  ollama: 'qwen3-vl:2b-instruct',
  openai: 'gpt-6-luna',
  'openai-compatible': '',
  anthropic: 'claude-haiku-5-5',
  gemini: 'gemini-3.5-flash-lite',
  // Empty: the one the agent uses by itself.
  'claude-code': '',
  codex: '',
  antigravity: '',
};

export class MissingKey extends Error {
  constructor(readonly kind: ProviderKind) {
    super(`No API key saved for ${kind}. Add one in Settings.`);
    this.name = 'MissingKey';
  }
}

export function createProvider(c: ProviderConfig, apiKey: string | null): ModelProvider & { close(): Promise<void> } {
  if (KEY_NEEDED[c.kind] && !apiKey) throw new MissingKey(c.kind);
  const common = { model: c.model || DEFAULT_MODEL[c.kind], timeouts: c.timeouts };
  switch (c.kind) {
    case 'ollama':
      return new OllamaProvider({ ...common, baseUrl: c.baseUrl, contextTokens: c.contextTokens });
    case 'openai':
      return new OpenAIProvider({ ...common, apiKey: apiKey!, baseUrl: c.baseUrl });
    case 'openai-compatible':
      if (!c.baseUrl) throw new Error('A compatible server needs its address, e.g. http://127.0.0.1:1234/v1');
      return new CompatibleProvider({ ...common, baseUrl: c.baseUrl, apiKey: apiKey ?? undefined, label: c.label, structuredOutput: c.structuredOutput });
    case 'anthropic':
      return new AnthropicProvider({ ...common, apiKey: apiKey!, baseUrl: c.baseUrl });
    case 'gemini':
      return new GeminiProvider({ ...common, apiKey: apiKey!, baseUrl: c.baseUrl });
    case 'claude-code':
    case 'codex':
    case 'antigravity':
      if (!c.host) throw new Error('A coding agent can only be used from the Bungee app.');
      return new AgentProvider(c.kind, { model: c.model, key: apiKey, host: c.host });
  }
}
