// Anthropic's Messages API, with an API key. Never a Claude subscription.

import Anthropic from '@anthropic-ai/sdk';
import { ProviderError, type ChatMessage, type ProviderInfo, type TurnEvent, type TurnRequest } from '@bungee/core';
import { HttpProvider, type CommonOptions } from './shared/base';
import { openWire, type Wire } from './shared/http';
import { costOf, priceOf } from './shared/pricing';
import { base64 } from './shared/png';
import { runTurn } from './shared/turn';

const ANTHROPIC_URL = 'https://api.anthropic.com';

export interface AnthropicOptions extends CommonOptions {
  apiKey: string;
  baseUrl?: string;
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

  stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent> {
    const price = priceOf('anthropic', this.model);
    return runTurn<Anthropic.RawMessageStreamEvent>(
      {
        agent: this.agent,
        timeouts: this.timeouts,
        context: this.context('Anthropic'),
        retry: this.common.retry,
        open: (wire, s) =>
          this.client(wire).messages.create(
            {
              model: this.model,
              // The instructions never change within a task, so they are worth caching.
              system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
              messages: this.messages(req.messages),
              max_tokens: req.maxOutputTokens,
              stream: true,
              ...(req.thinking !== 'default' ? { temperature: req.temperature, thinking: { type: 'disabled' as const } } : {}),
              ...(req.schema ? { output_config: { format: { type: 'json_schema' as const, schema: req.schema as Record<string, unknown> } } } : {}),
            },
            { signal: s },
          ),
        read: (ev) => {
          switch (ev.type) {
            case 'message_start': {
              const u = ev.message.usage;
              return { usage: { inputTokens: u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), cachedInputTokens: u.cache_read_input_tokens ?? 0 } };
            }
            case 'content_block_delta':
              return ev.delta.type === 'text_delta' ? { text: ev.delta.text } : null;
            case 'message_delta': {
              const r = ev.delta.stop_reason;
              if (r === 'refusal') throw new ProviderError('bad-request', 'Anthropic declined to answer this request.');
              if (r === 'model_context_window_exceeded') throw new ProviderError('context-too-long', 'This task has grown too long for the model. Start a new task.');
              return { usage: { outputTokens: ev.usage.output_tokens }, ...(r === 'max_tokens' ? { stop: 'length' as const } : {}) };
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
          max_tokens: 200,
          messages: [{ role: 'user', content: 'Set the colour to red.' }],
          tools: [{ name: 'set_colour', description: 'Sets the colour.', input_schema: { type: 'object', properties: { colour: { type: 'string' } }, required: ['colour'] } }],
          tool_choice: { type: 'any' },
        },
        { signal },
      );
      return r.content.some((b) => b.type === 'tool_use' && b.name === 'set_colour');
    } finally {
      wire.close();
    }
  }
}
