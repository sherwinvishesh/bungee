// What a run costs. Prices are US dollars per million tokens. The numbers are the
// ones the app already uses, in packages/providers/src/shared/pricing.ts, which took
// them from each vendor's public pricing page on 18 December 2026. Copied here on
// 20 December 2026. A model with no price in this repository gets null and the
// results say "not known": no price is guessed. Models on this computer or the local
// network cost 0.

import type { Usage } from '@bungee/core';
import { costOf, priceOf, PRICES_AS_OF, type Price } from '@bungee/providers';

export const PRICE_SOURCE = `packages/providers/src/shared/pricing.ts (vendor pricing pages as read on ${PRICES_AS_OF})`;

/** The models the bench is meant for: the default for each provider. */
export const BENCH_PRICES: ReadonlyArray<{ kind: string; model: string; price: Price | null }> = [
  { kind: 'openai', model: 'gpt-6-luna', price: { input: 0.1, cachedInput: 0.01, output: 0.5 } },
  { kind: 'anthropic', model: 'claude-haiku-5-5', price: { input: 0.1, cachedInput: 0.01, output: 0.5 } },
  // Not in this repository's price table.
  { kind: 'gemini', model: 'gemini-2.5-flash-lite', price: null },
];

export type PriceInfo =
  | { kind: 'local' }
  | { kind: 'known'; perMillion: Price; source: string }
  | { kind: 'unknown' };

/**
 * The price for a model. Local means it runs on this computer or the local network,
 * not on a paid service, so it costs nothing. Otherwise the bench's own table, then
 * the app's table, else unknown.
 */
export function priceFor(kind: string, model: string, local: boolean): PriceInfo {
  if (local) return { kind: 'local' };
  const own = BENCH_PRICES.find((p) => p.kind === kind && p.model === model);
  const price = own ? own.price : (priceOf(kind, model) ?? null);
  return price ? { kind: 'known', perMillion: price, source: PRICE_SOURCE } : { kind: 'unknown' };
}

/** Dollars for this usage, 0 for a local model, null when the price is not known. */
export function costFor(p: PriceInfo, u: Usage): number | null {
  if (p.kind === 'local') return 0;
  if (p.kind === 'unknown') return null;
  return costOf(p.perMillion, u) ?? null;
}

export function describePrice(p: PriceInfo): string {
  if (p.kind === 'local') return '$0 (not a cloud service)';
  if (p.kind === 'unknown') return 'not known';
  const m = p.perMillion;
  return `$${m.input} in, $${m.cachedInput} cached in, $${m.output} out, per million tokens`;
}
