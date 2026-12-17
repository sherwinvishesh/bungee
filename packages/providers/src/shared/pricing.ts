// Standard prices in US dollars per million tokens, from each vendor's public
// pricing page as read on 18 December 2026. Models not listed here show usage
// without a cost. Local models cost nothing.

import type { Usage } from '@bungee/core';

export interface Price {
  input: number;
  cachedInput: number;
  output: number;
}

export const PRICES_AS_OF = '2026-12-18';

const TABLE: Record<string, Record<string, Price>> = {
  openai: {
    'gpt-6-luna': { input: 0.1, cachedInput: 0.01, output: 0.5 },
    'gpt-6.1-terra': { input: 1, cachedInput: 0.05, output: 5 },
    'gpt-6.2-sol': { input: 2, cachedInput: 0.1, output: 10 },
    'gpt-6.3-astra': { input: 8, cachedInput: 0.4, output: 40 },
    'gpt-5.6-luna': { input: 0.2, cachedInput: 0.02, output: 1.2 },
    'gpt-5.4-mini': { input: 0.75, cachedInput: 0.075, output: 4.5 },
    'gpt-5.4-nano': { input: 0.2, cachedInput: 0.02, output: 1.25 },
    'gpt-4.1-mini': { input: 0.4, cachedInput: 0.1, output: 1.6 },
  },
  // Prompts up to 100,000 tokens; Bungee's prompts stay well under that.
  anthropic: {
    'claude-haiku-5-5': { input: 0.1, cachedInput: 0.01, output: 0.5 },
  },
};

export function priceOf(vendor: string, model: string): Price | undefined {
  const t = TABLE[vendor];
  if (!t) return undefined;
  // Dated snapshots ("gpt-5.4-mini-2026-03-17") cost the same as their alias.
  return t[model] ?? t[model.replace(/-\d{4}-\d{2}-\d{2}$/, '')];
}

export function costOf(p: Price | undefined, u: Usage): number | undefined {
  if (!p) return undefined;
  const cached = Math.min(u.cachedInputTokens ?? 0, u.inputTokens);
  return ((u.inputTokens - cached) * p.input + cached * p.cachedInput + u.outputTokens * p.output) / 1_000_000;
}
