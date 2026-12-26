// Turns "kind:model" into an adapter the bench can run, made the way the app makes
// one, or into the reason it cannot run here. Keys come only from the environment
// and are never printed.

import { ProviderError, type ModelCapabilities, type ModelProvider, type ProviderInfo, type TurnEvent, type TurnRequest } from '@bungee/core';
import type { AgentKind } from '@bungee/agents';
import { createProvider, DEFAULT_MODEL, KEY_NEEDED, OLLAMA_URL, OllamaProvider, type ProviderConfig, type ProviderKind } from '@bungee/providers';
import { priceFor } from './prices';
import type { ModelFacts, Skipped } from './report';
import type { ModelUnderTest } from './run';

/** The bench asks a model turn after turn. A coding agent takes a whole job, so it is measured with bungee selftest instead. */
export type BenchKind = Exclude<ProviderKind, AgentKind>;
export const KINDS: readonly BenchKind[] = ['ollama', 'openai', 'anthropic', 'gemini', 'openai-compatible'];

/** The same names the app reads, in apps/desktop/src/main/keys.ts. */
export const KEY_ENV: Record<BenchKind, readonly string[]> = {
  ollama: [],
  openai: ['OPENAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  'openai-compatible': ['BUNGEE_COMPATIBLE_API_KEY'],
};

export interface ModelSpec {
  spec: string;
  kind: BenchKind;
  model: string;
}

/** "ollama:qwen3-vl:2b-instruct" is Ollama with the model "qwen3-vl:2b-instruct". A kind alone means its default model. */
export function parseModel(s: string): ModelSpec {
  const at = s.indexOf(':');
  const given = (at < 0 ? s : s.slice(0, at)).trim().toLowerCase();
  const kind = (given === 'compatible' ? 'openai-compatible' : given) as BenchKind;
  if (!KINDS.includes(kind)) throw new Error(`"${s}" does not start with a provider the bench knows: ${KINDS.join(', ')}.`);
  const model = (at < 0 ? '' : s.slice(at + 1)).trim() || DEFAULT_MODEL[kind];
  if (!model) throw new Error('Say which model the compatible server should use, e.g. openai-compatible:qwen3-vl-4b.');
  return { spec: `${kind}:${model}`, kind, model };
}

/** The local default, then each cloud vendor's default. Cloud ones without a key are skipped. */
export function defaultModels(): string[] {
  return (['ollama', 'openai', 'anthropic', 'gemini'] as const).map((k) => `${k}:${DEFAULT_MODEL[k]}`);
}

export function keyFor(kind: BenchKind, env: NodeJS.ProcessEnv): string | null {
  for (const name of KEY_ENV[kind]) {
    const v = env[name]?.trim();
    if (v) return v;
  }
  return null;
}

/** Passes screenshots only when the model is known to take pictures, as the app does. */
class Seeing implements ModelProvider {
  constructor(
    private readonly inner: ModelProvider & { close(): Promise<void> },
    private readonly vision: boolean,
  ) {}
  get id(): string {
    return this.inner.id;
  }
  describe(): ProviderInfo {
    const i = this.inner.describe();
    return { ...i, receives: { ...i.receives, screenshots: i.receives.screenshots && this.vision } };
  }
  probe(signal: AbortSignal): Promise<ModelCapabilities> {
    return this.inner.probe(signal);
  }
  stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent> {
    return this.inner.stream(req, signal);
  }
  close(): Promise<void> {
    return this.inner.close();
  }
}

/** What the bench asks a server before the runs. Swapped out in tests. */
export interface Lookups {
  /** Ollama's version, or null when it does not answer. */
  ollamaVersion(baseUrl: string): Promise<string | null>;
  /** Whether this Ollama model takes pictures. Throws when the model is not downloaded. */
  ollamaVision(model: string, baseUrl: string): Promise<boolean>;
  /** For a compatible server: the same probe the app runs when the person tests it. */
  probeVision(p: ModelProvider): Promise<boolean>;
}

export const SERVER_LOOKUPS: Lookups = {
  async ollamaVersion(baseUrl) {
    try {
      const r = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/version`, { signal: AbortSignal.timeout(2000) });
      if (!r.ok) return null;
      const body = (await r.json()) as { version?: unknown };
      return typeof body.version === 'string' ? body.version : null;
    } catch {
      return null;
    }
  },
  async ollamaVision(model, baseUrl) {
    const p = new OllamaProvider({ model, baseUrl });
    try {
      return (await p.details(AbortSignal.timeout(5000))).capabilities.includes('vision');
    } finally {
      await p.close().catch(() => undefined);
    }
  },
  async probeVision(p) {
    return (await p.probe(AbortSignal.timeout(60_000))).vision === true;
  },
};

export type Resolved = { ok: true; model: ModelUnderTest; facts: ModelFacts; ollama: string | null } | { ok: false; skipped: Skipped };

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function resolveModel(m: ModelSpec, o: { env: NodeJS.ProcessEnv; baseUrl: string | null; lookups?: Lookups; timeouts?: ProviderConfig['timeouts'] }): Promise<Resolved> {
  const look = o.lookups ?? SERVER_LOOKUPS;
  const skip = (why: string): Resolved => ({ ok: false, skipped: { spec: m.spec, why } });
  const key = keyFor(m.kind, o.env);
  if (KEY_NEEDED[m.kind] && !key) return skip(`no ${KEY_ENV[m.kind].join(' or ')} in the environment.`);
  if (m.kind === 'openai-compatible' && !o.baseUrl) return skip('a compatible server needs --base-url, e.g. http://127.0.0.1:1234/v1 for LM Studio.');
  const cfg: ProviderConfig = { kind: m.kind, model: m.model, ...(o.baseUrl ? { baseUrl: o.baseUrl } : {}), ...(o.timeouts ? { timeouts: o.timeouts } : {}) };
  let probe: ModelProvider & { close(): Promise<void> };
  try {
    probe = createProvider(cfg, key);
  } catch (e) {
    return skip(messageOf(e));
  }
  const info = probe.describe();
  let ollama: string | null = null;
  let vision = false;
  try {
    if (m.kind === 'ollama') {
      const base = o.baseUrl ?? OLLAMA_URL;
      ollama = await look.ollamaVersion(base);
      if (!ollama) return skip(`Ollama is not answering at ${info.endpoint}.`);
      try {
        vision = await look.ollamaVision(m.model, base);
      } catch (e) {
        if (e instanceof ProviderError && e.code === 'model-missing') return skip(`"${m.model}" is not downloaded in Ollama. Run: ollama pull ${m.model}`);
        return skip(`Ollama could not describe "${m.model}": ${messageOf(e)}`);
      }
    } else if (m.kind === 'openai-compatible') {
      try {
        vision = await look.probeVision(probe);
      } catch (e) {
        return skip(`the server at ${info.endpoint} did not answer the test request: ${messageOf(e)}`);
      }
    } else {
      // The app sends pictures to the big vendors' current models without asking first.
      vision = true;
    }
  } finally {
    await probe.close().catch(() => undefined);
  }
  const price = priceFor(m.kind, m.model, info.where !== 'cloud');
  return {
    ok: true,
    ollama,
    facts: { spec: m.spec, kind: m.kind, model: m.model, label: info.label, where: info.where, screenshots: info.receives.screenshots && vision, price },
    model: { spec: m.spec, price, make: () => new Seeing(createProvider(cfg, key), vision) },
  };
}
