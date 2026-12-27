// OpenAI's own API (Responses) and every server that speaks the older Chat
// Completions shape: OpenRouter, Groq, DeepSeek, LM Studio, llama.cpp's
// server, vLLM, MLX servers and Ollama's compatible endpoint.

import OpenAI from 'openai';
import { pointSpaceFor, ProviderError, type ChatMessage, type ProviderInfo, type StructuredOutput, type TurnEvent, type TurnRequest } from '@bungee/core';
import { HttpProvider, type CommonOptions } from './shared/base';
import { costOf, priceOf } from './shared/pricing';
import { base64 } from './shared/png';
import { runTurn } from './shared/turn';
import { openWire, type Wire } from './shared/http';

const OPENAI_URL = 'https://api.openai.com/v1';

function dataUrl(png: Uint8Array): string {
  return `data:image/png;base64,${base64(png)}`;
}

function client(baseURL: string, apiKey: string, wire: Wire): OpenAI {
  // Retries and timeouts are Bungee's own (shared/http), so the SDK's are off.
  return new OpenAI({ apiKey, baseURL, fetch: wire.fetch, maxRetries: 0, timeout: 30 * 60_000 });
}

/** Tokens a reply may spend on thinking: a little, or as much as it likes. */
const THINKING_ROOM = { low: 3000, most: 60_000 };

/** Least thinking first. */
const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
type Effort = (typeof EFFORTS)[number];

/** Levels a model turned out to need instead of the one asked for, by model and level. Kept while Bungee runs. */
const learned = new Map<string, Effort>();

/** The nearest level a refusal says the model takes: the least that is no less than was asked, or its highest when asked for the most. Null when the refusal is about something else. */
function takesInstead(refusal: string, asked: Effort): Effort | null {
  const m = /unsupported value: '(\w+)'.*supported values are:(.*)/is.exec(refusal);
  if (m?.[1] !== asked) return null;
  const takes = [...m[2]!.matchAll(/'(\w+)'/g)].map((x) => x[1]);
  const above = EFFORTS.slice(EFFORTS.indexOf(asked) + 1).find((e) => takes.includes(e));
  return above ?? (asked === 'max' ? EFFORTS.findLast((e) => takes.includes(e)) : undefined) ?? null;
}

/** The lowest reasoning setting each model family accepts, or null for models with no such switch. A first guess: the model's own refusal corrects it. */
export function lowestEffort(model: string): Effort | null {
  if (/^gpt-5(-|$)/.test(model)) return 'minimal';
  if (/^(gpt-5\.\d|gpt-6)/.test(model)) return 'none';
  if (/^o\d/.test(model)) return 'low';
  return null;
}

export interface OpenAIOptions extends CommonOptions {
  apiKey: string;
  /** For proxies that serve the Responses API elsewhere. */
  baseUrl?: string;
}

/** OpenAI's Responses API. */
export class OpenAIProvider extends HttpProvider {
  readonly id = 'openai';

  constructor(private readonly o: OpenAIOptions) {
    super(o.baseUrl ?? OPENAI_URL, o);
  }

  describe(): ProviderInfo {
    return { id: this.id, label: 'OpenAI', model: this.model, where: this.where, endpoint: this.endpoint, receives: { text: true, screenshots: true, audio: false } };
  }

  private input(messages: ChatMessage[]) {
    return messages.map((m) =>
      m.role === 'assistant'
        ? { role: 'assistant' as const, content: m.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n') }
        : {
            role: 'user' as const,
            content: m.content.map((p) => (p.type === 'text' ? { type: 'input_text' as const, text: p.text } : { type: 'input_image' as const, image_url: dataUrl(p.png), detail: 'auto' as const })),
          },
    );
  }

  /** How much thinking to ask for, or undefined to leave it to the model. */
  private effort(thinking: TurnRequest['thinking']): Effort | undefined {
    const lowest = lowestEffort(this.model);
    const asked = lowest === null || thinking === 'default' ? undefined : thinking === 'off' ? lowest : thinking === 'most' ? 'max' : 'low';
    return asked && (learned.get(`${this.model} ${asked}`) ?? asked);
  }

  private body(req: TurnRequest) {
    const reasoning = this.effort(req.thinking);
    const thinks = reasoning !== undefined && reasoning !== 'none' && reasoning !== 'minimal';
    return {
      model: this.model,
      instructions: req.system,
      input: this.input(req.messages),
      stream: true as const,
      store: false,
      // What the model thinks counts towards the limit, so it gets room on top of the reply.
      max_output_tokens: req.maxOutputTokens + (thinks ? (req.thinking === 'most' ? THINKING_ROOM.most : THINKING_ROOM.low) : 0),
      // Reasoning models choose their own sampling.
      ...(lowestEffort(this.model) === null ? { temperature: req.temperature } : {}),
      ...(reasoning ? { reasoning: { effort: reasoning } } : {}),
      ...(req.schema ? { text: { format: { type: 'json_schema' as const, name: 'bungee_reply', schema: req.schema as Record<string, unknown>, strict: false } } } : {}),
    };
  }

  async *stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent> {
    const asked = this.effort(req.thinking);
    try {
      yield* this.once(req, signal);
    } catch (e) {
      // A refused request has produced nothing yet, so asking again repeats nothing.
      const instead = asked && e instanceof ProviderError && e.code === 'bad-request' ? takesInstead(e.message, asked) : null;
      if (!instead) throw e;
      learned.set(`${this.model} ${asked}`, instead);
      yield* this.once(req, signal);
    }
  }

  private once(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent> {
    const price = priceOf('openai', this.model);
    return runTurn<OpenAI.Responses.ResponseStreamEvent>(
      {
        agent: this.agent,
        timeouts: this.timeouts,
        context: this.context('OpenAI'),
        retry: this.common.retry,
        open: (wire, s) => client(this.baseUrl, this.o.apiKey, wire).responses.create(this.body(req), { signal: s }),
        read: (ev) => {
          switch (ev.type) {
            case 'response.output_text.delta':
              return { text: ev.delta };
            case 'response.completed':
            case 'response.incomplete': {
              const u = ev.response.usage;
              const length = ev.type === 'response.incomplete' && ev.response.incomplete_details?.reason === 'max_output_tokens';
              return {
                ...(u ? { usage: { inputTokens: u.input_tokens, outputTokens: u.output_tokens, cachedInputTokens: u.input_tokens_details?.cached_tokens ?? 0 } } : {}),
                ...(length ? { stop: 'length' as const } : {}),
              };
            }
            case 'response.refusal.done':
              throw new ProviderError('bad-request', 'OpenAI declined to answer this request.');
            case 'response.failed':
              throw new ProviderError('server', `OpenAI couldn't finish the reply: ${ev.response.error?.message ?? 'no reason given'}.`);
            case 'error':
              throw new ProviderError('server', `OpenAI reported a problem: ${ev.message}.`);
            default:
              return null;
          }
        },
        price: (u) => costOf(price, u),
      },
      signal,
    );
  }

  async probeTools(signal: AbortSignal): Promise<boolean> {
    const wire = openWire(this.agent, this.timeouts, signal);
    try {
      const r = await client(this.baseUrl, this.o.apiKey, wire).responses.create(
        {
          model: this.model,
          input: 'Set the colour to red.',
          store: false,
          max_output_tokens: 200,
          tools: [{ type: 'function', name: 'set_colour', description: 'Sets the colour.', strict: false, parameters: { type: 'object', properties: { colour: { type: 'string' } }, required: ['colour'] } }],
          tool_choice: 'required',
          ...(this.effort('off') ? { reasoning: { effort: this.effort('off')! } } : {}),
        },
        { signal },
      );
      return r.output.some((o) => o.type === 'function_call' && o.name === 'set_colour');
    } finally {
      wire.close();
    }
  }
}

export interface CompatibleOptions extends CommonOptions {
  /** e.g. http://127.0.0.1:1234/v1 */
  baseUrl: string;
  apiKey?: string;
  /** "LM Studio", "OpenRouter"; defaults to the host. */
  label?: string;
  /** From the probe. Unknown means try a JSON schema and fall back if the server refuses it. */
  structuredOutput?: StructuredOutput;
}

/** The commonest mistake in a typed address is the missing end. */
const ADDRESS_HINT = 'For most servers it ends in /v1, as in http://127.0.0.1:1234/v1.';

/** Any server with an OpenAI-style Chat Completions endpoint. */
export class CompatibleProvider extends HttpProvider {
  readonly id = 'openai-compatible';
  private structured: StructuredOutput;
  /** Some servers reject stream_options; learned on the first refusal. */
  private usageOption = true;

  constructor(private readonly o: CompatibleOptions) {
    super(o.baseUrl.replace(/\/+$/, ''), o);
    this.structured = o.structuredOutput ?? 'unknown';
  }

  get label(): string {
    return this.o.label ?? this.endpoint;
  }

  describe(): ProviderInfo {
    return { id: this.id, label: this.label, model: this.model, where: this.where, endpoint: this.endpoint, receives: { text: true, screenshots: true, audio: false }, points: pointSpaceFor(this.model) };
  }

  private messages(req: TurnRequest) {
    return [
      { role: 'system' as const, content: req.system },
      ...req.messages.map((m) =>
        m.role === 'assistant'
          ? { role: 'assistant' as const, content: m.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n') }
          : {
              role: 'user' as const,
              content: m.content.map((p) => (p.type === 'text' ? { type: 'text' as const, text: p.text } : { type: 'image_url' as const, image_url: { url: dataUrl(p.png) } })),
            },
      ),
    ];
  }

  private body(req: TurnRequest) {
    const format =
      req.schema && (this.structured === 'json-schema' || this.structured === 'unknown')
        ? { response_format: { type: 'json_schema' as const, json_schema: { name: 'bungee_reply', schema: req.schema as Record<string, unknown>, strict: false } } }
        : req.schema && this.structured === 'json-mode'
          ? { response_format: { type: 'json_object' as const } }
          : {};
    return {
      model: this.model,
      messages: this.messages(req),
      stream: true as const,
      ...(this.usageOption ? { stream_options: { include_usage: true } } : {}),
      max_tokens: req.maxOutputTokens,
      temperature: req.temperature,
      ...format,
    };
  }

  async *stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent> {
    // A server that refuses an optional field gets one more try without it, and keeps that setting.
    for (let tries = 0; ; tries++) {
      let handed = false;
      try {
        for await (const e of this.once(req, signal)) {
          handed = true;
          yield e;
        }
        return;
      } catch (e) {
        if (handed || tries >= 2 || !(e instanceof ProviderError) || e.code !== 'bad-request') throw e;
        // The server's own words, in full: the line written for the person may leave out the field's name.
        const said = e.serverSaid ?? e.message;
        if (req.schema && this.structured !== 'none' && /response_format|json_schema|schema|json/i.test(said)) this.structured = this.structured === 'json-mode' ? 'none' : 'json-mode';
        else if (this.usageOption && /stream_options|include_usage/i.test(said)) this.usageOption = false;
        else throw e;
      }
    }
  }

  private once(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent> {
    const price = this.where === 'this-computer' ? { input: 0, cachedInput: 0, output: 0 } : undefined;
    return runTurn<OpenAI.Chat.Completions.ChatCompletionChunk>(
      {
        agent: this.agent,
        timeouts: this.timeouts,
        context: this.context(this.label, { addressHint: ADDRESS_HINT }),
        retry: this.common.retry,
        open: (wire, s) => client(this.baseUrl, this.o.apiKey || 'no-key', wire).chat.completions.create(this.body(req), { signal: s }),
        read: (c) => {
          const choice = c.choices?.[0];
          const u = c.usage;
          return {
            ...(choice?.delta?.content ? { text: choice.delta.content } : {}),
            ...(choice?.finish_reason === 'length' ? { stop: 'length' as const } : {}),
            ...(u ? { usage: { inputTokens: u.prompt_tokens, outputTokens: u.completion_tokens, cachedInputTokens: u.prompt_tokens_details?.cached_tokens ?? 0 } } : {}),
          };
        },
        price: (u) => costOf(price, u),
      },
      signal,
    );
  }

  /** What the server did with the last schema request, for the probe. */
  get structuredOutput(): StructuredOutput {
    return this.structured;
  }

  async probeTools(signal: AbortSignal): Promise<boolean> {
    const wire = openWire(this.agent, this.timeouts, signal);
    try {
      const r = await client(this.baseUrl, this.o.apiKey || 'no-key', wire).chat.completions.create(
        {
          model: this.model,
          messages: [{ role: 'user', content: 'Set the colour to red.' }],
          max_tokens: 200,
          tools: [{ type: 'function', function: { name: 'set_colour', description: 'Sets the colour.', parameters: { type: 'object', properties: { colour: { type: 'string' } }, required: ['colour'] } } }],
        },
        { signal },
      );
      return !!r.choices[0]?.message.tool_calls?.some((t) => t.type === 'function' && t.function.name === 'set_colour');
    } finally {
      wire.close();
    }
  }
}
