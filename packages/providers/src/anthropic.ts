// Anthropic's Messages API, with an API key. Never a Claude subscription.
//
// Claude's models differ in what a request may carry: one cannot turn thinking off, another
// cannot take a reply format as large as Bungee's. No list of models is kept here. The request
// goes out with every part, and when a model refuses a part it gets the request again without
// it; what it refused is remembered, so the next turn is right the first time.

import Anthropic from '@anthropic-ai/sdk';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';
import { ProviderError, type ChatMessage, type ProviderInfo, type TurnEvent, type TurnRequest } from '@bungee/core';
import { HttpProvider, THINKING_ROOM, type CommonOptions } from './shared/base';
import { openWire, type Wire } from './shared/http';
import { costOf, priceOf } from './shared/pricing';
import { base64 } from './shared/png';
import { runTurn } from './shared/turn';

const ANTHROPIC_URL = 'https://api.anthropic.com';

export interface AnthropicOptions extends CommonOptions {
  apiKey: string;
  baseUrl?: string;
}

/** What a model turned out not to take. A format is noted by the schema it was made from: a model can take a small one and refuse a large one. */
interface Refused {
  thinkingOff: boolean;
  effort: boolean;
  formats: WeakSet<object>;
}

/** By address and model. Kept while Bungee runs. */
const refused = new Map<string, Refused>();

const fitted = new WeakMap<object, Record<string, unknown>>();

/**
 * A reply's schema as Claude's API takes it. Anthropic's own helper keeps what the API holds a
 * reply to and moves the rest, such as the most items a list may have, into the descriptions the
 * model reads; a limit left in is refused outright. The engine checks every action itself either way.
 */
function formatOf(schema: object): Record<string, unknown> {
  let made = fitted.get(schema);
  if (!made) {
    try {
      made = jsonSchemaOutputFormat(schema as never).schema as Record<string, unknown>;
    } catch {
      // A schema the helper cannot read goes as it is: the model's answer decides.
      made = schema as Record<string, unknown>;
    }
    fitted.set(schema, made);
  }
  return made;
}

type Body = Anthropic.MessageCreateParamsStreaming;

/**
 * The optional part of a request that a refusal is about, or null when it is about something
 * Bungee cannot leave out. Thinking is read first: Claude's refusal of "off" goes on to name the
 * effort setting as the thing to use instead.
 */
function refusedPart(said: string, sent: Body): 'thinking-off' | 'effort' | 'format' | null {
  const effort = !!sent.output_config?.effort;
  const format = !!sent.output_config?.format;
  if (sent.thinking && /thinking/i.test(said)) return 'thinking-off';
  if (effort && /effort/i.test(said)) return 'effort';
  if (format && /schema|grammar|format/i.test(said)) return 'format';
  // The whole group of settings refused, by a model older than them.
  if (/output_config/i.test(said)) return format ? 'format' : effort ? 'effort' : null;
  return null;
}

export class AnthropicProvider extends HttpProvider {
  readonly id = 'anthropic';

  constructor(private readonly o: AnthropicOptions) {
    super(o.baseUrl ?? ANTHROPIC_URL, o);
  }

  describe(): ProviderInfo {
    return { id: this.id, label: 'Anthropic', model: this.model, where: this.where, endpoint: this.endpoint, receives: { text: true, screenshots: true, audio: false } };
  }

  private client(wire: Wire): Anthropic {
    return new Anthropic({ apiKey: this.o.apiKey, baseURL: this.baseUrl, fetch: wire.fetch, maxRetries: 0, timeout: 30 * 60_000 });
  }

  private messages(messages: ChatMessage[]): Anthropic.MessageParam[] {
    return messages.map((m) => ({
      role: m.role,
      content: m.content.map((p): Anthropic.ContentBlockParam =>
        p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image', source: { type: 'base64', media_type: 'image/png', data: base64(p.png) } },
      ),
    }));
  }

  private get learned(): Refused {
    const key = `${this.baseUrl} ${this.model}`;
    let no = refused.get(key);
    if (!no) refused.set(key, (no = { thinkingOff: false, effort: false, formats: new WeakSet() }));
    return no;
  }

  private body(req: TurnRequest, no: Refused): Body {
    // "Off" is asked for outright; a model that cannot turn thinking off is asked to think little instead.
    const off = req.thinking === 'off' && !no.thinkingOff;
    const effort = no.effort ? undefined : req.thinking === 'most' ? ('max' as const) : req.thinking === 'low' || (req.thinking === 'off' && no.thinkingOff) ? ('low' as const) : undefined;
    const format = req.schema && !no.formats.has(req.schema) ? { type: 'json_schema' as const, schema: formatOf(req.schema) } : undefined;
    return {
      model: this.model,
      // The instructions never change within a task, so they are worth caching.
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      messages: this.messages(req.messages),
      // What the model thinks counts towards the limit, so it gets room on top of the reply.
      max_tokens: req.maxOutputTokens + (off ? 0 : req.thinking === 'most' || req.thinking === 'default' ? THINKING_ROOM.most : THINKING_ROOM.low),
      stream: true,
      // No temperature: Claude's current models choose their own sampling and refuse any that is set.
      ...(off ? { thinking: { type: 'disabled' as const } } : {}),
      ...(effort || format ? { output_config: { ...(effort ? { effort } : {}), ...(format ? { format } : {}) } } : {}),
    };
  }

  async *stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent> {
    const no = this.learned;
    // Each pass leaves out one part more, so this ends: there are three parts.
    for (;;) {
      const sent = this.body(req, no);
      let handed = false;
      try {
        for await (const e of this.once(sent, signal)) {
          handed = true;
          yield e;
        }
        return;
      } catch (e) {
        // A refused request has produced nothing yet, so asking again repeats nothing.
        // The server's own words, in full: the line written for the person may leave out the setting's name.
        const part = handed || !(e instanceof ProviderError) || e.code !== 'bad-request' ? null : refusedPart(e.serverSaid ?? e.message, sent);
        if (part === 'thinking-off') no.thinkingOff = true;
        else if (part === 'effort') no.effort = true;
        else if (part === 'format' && req.schema) no.formats.add(req.schema);
        else throw e;
      }
    }
  }

  private once(body: Body, signal: AbortSignal): AsyncIterable<TurnEvent> {
    const price = priceOf('anthropic', this.model);
    return runTurn<Anthropic.RawMessageStreamEvent>(
      {
        agent: this.agent,
        timeouts: this.timeouts,
        context: this.context('Anthropic'),
        retry: this.common.retry,
        open: (wire, s) => this.client(wire).messages.create(body, { signal: s }),
        read: (ev) => {
          switch (ev.type) {
            case 'message_start': {
              const u = ev.message.usage;
              return { usage: { inputTokens: u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), cachedInputTokens: u.cache_read_input_tokens ?? 0 } };
            }
            case 'content_block_delta':
              return ev.delta.type === 'text_delta' ? { text: ev.delta.text } : null;
            case 'message_delta': {
              // Newer models have reasons this SDK's types do not list yet.
              const r: string | null = ev.delta.stop_reason;
              if (r === 'refusal') throw new ProviderError('bad-request', 'Anthropic declined to answer this request.');
              if (r === 'model_context_window_exceeded') throw new ProviderError('context-too-long', 'This task has grown too long for the model. Start a new task.');
              // A reply that could not be made to fit its format is one that stopped early: what
              // arrived may be cut short, and Anthropic's own advice is to ask again.
              const short = r === 'max_tokens' || r === 'schema_enforcement_failed';
              return { usage: { outputTokens: ev.usage.output_tokens }, ...(short ? { stop: 'length' as const } : {}) };
            }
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
      const r = await this.client(wire).messages.create(
        {
          model: this.model,
          // Room for a model that thinks before it answers.
          max_tokens: 200 + THINKING_ROOM.low,
          messages: [{ role: 'user', content: 'Set the colour to red. Use the set_colour tool.' }],
          tools: [{ name: 'set_colour', description: 'Sets the colour.', input_schema: { type: 'object', properties: { colour: { type: 'string' } }, required: ['colour'] } }],
          // Asked for, not forced: Claude's current models refuse a forced tool.
          tool_choice: { type: 'auto' },
        },
        { signal },
      );
      return r.content.some((b) => b.type === 'tool_use' && b.name === 'set_colour');
    } finally {
      wire.close();
    }
  }
}
