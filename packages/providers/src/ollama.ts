// Ollama's native API. Used instead of its OpenAI-compatible endpoint
// because only the native one lets Bungee set the context length, turn
// thinking off, keep the model loaded, and see how much of the request the
// server actually read.

import { Ollama, type ChatResponse, type Message } from 'ollama/browser';
import { pointSpaceFor, ProviderError, type ChatMessage, type ProviderInfo, type TurnEvent, type TurnRequest, type Usage } from '@bungee/core';
import { HttpProvider, type CommonOptions } from './shared/base';
import { classify, openWire, withRetries, type Wire } from './shared/http';
import { base64 } from './shared/png';
import { runTurn } from './shared/turn';

export const OLLAMA_URL = 'http://127.0.0.1:11434';

/** Ollama's own default is far too short for a screen description and a few steps. */
export const DEFAULT_CONTEXT = 8192;

export interface OllamaOptions extends CommonOptions {
  baseUrl?: string;
  /** Context length to load the model with. */
  contextTokens?: number;
  /** How long Ollama keeps the model in memory after a turn, e.g. "10m". */
  keepAlive?: string;
}

/** Known thinking builds that ignore think:false (the plain qwen3 and qwen3-vl tags). */
export function thinkingBuild(model: string): boolean {
  return /qwen3/i.test(model) && !/instruct/i.test(model);
}

/** A rough token count: about four characters a token, plus a fixed cost per picture. */
export function estimateTokens(req: TurnRequest, perImage = 800): number {
  let chars = req.system.length;
  let images = 0;
  for (const m of req.messages)
    for (const p of m.content) {
      if (p.type === 'text') chars += p.text.length;
      else images++;
    }
  return Math.ceil(chars / 4) + images * perImage;
}

export class OllamaProvider extends HttpProvider {
  readonly id = 'ollama';
  private readonly ctx: number;
  /**
   * Some models (Qwen3-VL's thinking builds among them) think even when told
   * not to, and can spend the whole reply on it. For those, the reply is
   * started with an empty thinking block, which is how their own chat
   * template switches thinking off. Learned the first time it happens.
   */
  private closeThinking: boolean;

  constructor(private readonly o: OllamaOptions) {
    super((o.baseUrl ?? OLLAMA_URL).replace(/\/+$/, ''), o);
    this.ctx = o.contextTokens ?? DEFAULT_CONTEXT;
    // Qwen3 tags without "instruct" are thinking builds. Instruct builds must not get the
    // empty thinking block: with an answer already started, Ollama stops enforcing the schema.
    this.closeThinking = thinkingBuild(o.model);
  }

  describe(): ProviderInfo {
    const label = this.where === 'this-computer' ? 'Ollama on this computer' : `Ollama at ${this.endpoint}`;
    return {
      id: this.id,
      label,
      model: this.model,
      where: this.where,
      endpoint: this.endpoint,
      receives: { text: true, screenshots: true, audio: false },
      points: pointSpaceFor(this.model),
    };
  }

  private client(wire: Wire): Ollama {
    return new Ollama({
      host: this.baseUrl,
      fetch: wire.fetch as typeof fetch,
    });
  }

  private context_(extra = {}) {
    return this.context('Ollama', {
      pullHint: `Download it with: ollama pull ${this.model}`,
      ...extra,
    });
  }

  private messages(req: TurnRequest): Message[] {
    const quiet = req.thinking !== 'default' && this.closeThinking ? [{ role: 'assistant', content: '<think>\n\n</think>\n\n' }] : [];
    return [
      { role: 'system', content: req.system },
      ...req.messages.map((m: ChatMessage): Message => {
        const text = m.content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n');
        const images = m.content.flatMap((p) => (p.type === 'image' ? [base64(p.png)] : []));
        return images.length ? { role: m.role, content: text, images } : { role: m.role, content: text };
      }),
      ...quiet,
    ];
  }

  stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent> {
    const ctx = req.contextTokens ?? this.ctx;
    const estimate = estimateTokens(req);
    if (estimate + req.maxOutputTokens > ctx) {
      // Ollama would quietly drop the start of the request, which holds the instructions.
      const tooLong = new ProviderError(
        'context-too-long',
        `This request needs about ${estimate + req.maxOutputTokens} tokens but the model is loaded with room for ${ctx}. Raise the context length in Settings or start a new task.`,
      );
      return {
        [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(tooLong) }),
      };
    }
    let thought = false;
    return runTurn<ChatResponse>(
      {
        agent: this.agent,
        timeouts: this.timeouts,
        context: this.context_(),
        retry: this.common.retry,
        open: async (wire, s) => {
          const it = await this.client(wire).chat({
            model: this.model,
            messages: this.messages(req),
            stream: true,
            think: req.thinking === 'default' ? undefined : false,
            keep_alive: this.o.keepAlive ?? '10m',
            ...(req.schema ? { format: req.schema as object } : {}),
            options: {
              num_ctx: ctx,
              num_predict: req.maxOutputTokens,
              temperature: req.temperature,
            },
          } as Parameters<Ollama['chat']>[0] & { stream: true });
          s.addEventListener('abort', () => it.abort(), { once: true });
          return it;
        },
        read: (c) => {
          if (c.message?.thinking && req.thinking !== 'default' && !this.closeThinking) {
            this.closeThinking = true;
            thought = true;
          }
          return {
            ...(c.message?.content ? { text: c.message.content } : {}),
            ...(c.done
              ? {
                  usage: {
                    inputTokens: c.prompt_eval_count ?? 0,
                    outputTokens: c.eval_count ?? 0,
                  },
                }
              : {}),
            ...(c.done && c.done_reason === 'length' ? { stop: 'length' as const } : {}),
          };
        },
        price: () => 0,
        after: (u: Usage | null) =>
          u && u.inputTokens + u.outputTokens >= ctx - 8
            ? `The model's context (${ctx} tokens) was full, so Ollama may have dropped the start of the request. Raise the context length in Settings.`
            : thought
              ? 'This model thinks before answering even when asked not to. Bungee now tells it to skip that, which makes the next steps faster.'
              : undefined,
      },
      signal,
    );
  }

  /** One short request with a fresh wire, classified like a turn. */
  private async call<T>(fn: (c: Ollama) => Promise<T>, signal: AbortSignal): Promise<T> {
    let wire: Wire | null = null;
    try {
      return await withRetries(
        () => {
          wire?.close();
          wire = openWire(this.agent, this.timeouts, signal);
          return fn(this.client(wire));
        },
        (e) => classify(e, wire, this.context_(), signal),
        signal,
        { retries: 0, baseMs: 0, maxWaitMs: 0 },
      );
    } finally {
      (wire as Wire | null)?.close();
    }
  }

  async probeTools(signal: AbortSignal): Promise<boolean> {
    const r = await this.call(
      (c) =>
        c.chat({
          model: this.model,
          messages: [{ role: 'user', content: 'Set the colour to red.' }],
          think: false,
          tools: [
            {
              type: 'function',
              function: {
                name: 'set_colour',
                description: 'Sets the colour.',
                parameters: {
                  type: 'object',
                  properties: {
                    colour: { type: 'string', description: 'The colour' },
                  },
                  required: ['colour'],
                },
              },
            },
          ],
          options: { num_predict: 200, num_ctx: 2048 },
        }),
      signal,
    );
    return !!r.message.tool_calls?.some((t) => t.function.name === 'set_colour');
  }

  /** What Ollama says the model can do, and how long its context can be. */
  async details(signal: AbortSignal): Promise<{ capabilities: string[]; maxContext: number | null }> {
    const r = await this.call((c) => c.show({ model: this.model }), signal);
    const info = (r.model_info instanceof Map ? Object.fromEntries(r.model_info) : (r.model_info ?? {})) as Record<string, unknown>;
    const key = Object.keys(info).find((k) => k.endsWith('.context_length'));
    return {
      capabilities: r.capabilities ?? [],
      maxContext: key ? Number(info[key]) || null : null,
    };
  }

  /** Models already downloaded. */
  async installed(signal: AbortSignal): Promise<{ name: string; bytes: number }[]> {
    const r = await this.call((c) => c.list(), signal);
    return r.models.map((m) => ({ name: m.name, bytes: m.size }));
  }

  /** Downloads a model, reporting progress as a fraction between 0 and 1. */
  async pull(model: string, onProgress: (fraction: number, status: string) => void, signal: AbortSignal): Promise<void> {
    // Downloads can pause for a long time between chunks while layers are verified.
    const wire = openWire(this.agent, { ...this.timeouts, firstByteMs: 120_000, idleMs: 300_000 }, signal);
    try {
      const it = await this.client(wire).pull({ model, stream: true });
      signal.addEventListener('abort', () => it.abort(), { once: true });
      for await (const p of it) onProgress(p.total ? p.completed / p.total : 0, p.status);
    } catch (e) {
      throw classify(
        e,
        wire,
        this.context('Ollama', {
          pullHint: `There is no model called ${model}.`,
        }),
        signal,
      );
    } finally {
      wire.close();
    }
  }
}
