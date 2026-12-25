// Google's Gemini API, with an API key.

import { FinishReason, GoogleGenAI, ThinkingLevel, type Content, type GenerateContentResponse, type ThinkingConfig } from '@google/genai';
import { ProviderError, type ChatMessage, type ProviderInfo, type TurnEvent, type TurnRequest } from '@bungee/core';
import { brief, HttpProvider, type CommonOptions } from './shared/base';
import { openWire, type Wire } from './shared/http';
import { costOf, priceOf } from './shared/pricing';
import { base64 } from './shared/png';
import { runTurn } from './shared/turn';

const REFUSED: ReadonlySet<FinishReason> = new Set([FinishReason.SAFETY, FinishReason.PROHIBITED_CONTENT, FinishReason.BLOCKLIST, FinishReason.SPII, FinishReason.RECITATION]);

const GEMINI_URL = 'https://generativelanguage.googleapis.com';

export interface GeminiOptions extends CommonOptions {
  apiKey: string;
  baseUrl?: string;
}

/** Gemini 2.5 takes a thinking budget (0 is off, except on Pro); later models take a level. */
export function quietThinking(model: string): ThinkingConfig {
  if (/gemini-2\.5-pro/.test(model)) return { thinkingBudget: 128 };
  if (/gemini-2\.5/.test(model)) return { thinkingBudget: 0 };
  return { thinkingLevel: ThinkingLevel.MINIMAL };
}

export class GeminiProvider extends HttpProvider {
  readonly id = 'gemini';

  constructor(private readonly o: GeminiOptions) {
    super(o.baseUrl ?? GEMINI_URL, o);
  }

  describe(): ProviderInfo {
    return { id: this.id, label: 'Google Gemini', model: this.model, where: this.where, endpoint: this.endpoint, receives: { text: true, screenshots: true, audio: false } };
  }

  private client(wire: Wire): GoogleGenAI {
    return new GoogleGenAI({
      apiKey: this.o.apiKey,
      // v1beta carries structured output and thinking settings; pinned so a base address never changes it.
      httpOptions: { baseUrl: this.baseUrl, apiVersion: 'v1beta', fetch: wire.fetch as typeof fetch, retryOptions: { attempts: 1 } },
    });
  }

  private contents(messages: ChatMessage[]): Content[] {
    return messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: m.content.map((p) => (p.type === 'text' ? { text: p.text } : { inlineData: { mimeType: 'image/png', data: base64(p.png) } })),
    }));
  }

  stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent> {
    const price = priceOf('gemini', this.model);
    return runTurn<GenerateContentResponse>(
      {
        agent: this.agent,
        timeouts: this.timeouts,
        context: this.context('Google Gemini'),
        retry: this.common.retry,
        open: (wire, s) =>
          this.client(wire).models.generateContentStream({
            model: this.model,
            contents: this.contents(req.messages),
            config: {
              abortSignal: s,
              systemInstruction: req.system,
              temperature: req.temperature,
              maxOutputTokens: req.maxOutputTokens,
              ...(brief(req) ? { thinkingConfig: quietThinking(this.model) } : {}),
              ...(req.schema ? { responseMimeType: 'application/json', responseJsonSchema: req.schema } : {}),
            },
          }),
        read: (c) => {
          const u = c.usageMetadata;
          const finish = c.candidates?.[0]?.finishReason;
          // A refusal comes as a reason with no text. Unsaid, it would look like an empty answer worth asking for again.
          if (c.promptFeedback?.blockReason || (finish && REFUSED.has(finish))) throw new ProviderError('bad-request', 'Google Gemini declined to answer this request.');
          const text = c.candidates?.[0]?.content?.parts?.flatMap((p) => (p.text && !p.thought ? [p.text] : [])).join('') ?? '';
          return {
            ...(text ? { text } : {}),
            ...(u
              ? {
                  usage: {
                    inputTokens: u.promptTokenCount ?? 0,
                    outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
                    cachedInputTokens: u.cachedContentTokenCount ?? 0,
                  },
                }
              : {}),
            ...(finish === FinishReason.MAX_TOKENS ? { stop: 'length' as const } : {}),
          };
        },
        price: (u) => costOf(price, u),
      },
      signal,
    );
  }

  async probeTools(signal: AbortSignal): Promise<boolean> {
    const wire = openWire(this.agent, this.timeouts, signal);
    try {
      const r = await this.client(wire).models.generateContent({
        model: this.model,
        contents: 'Set the colour to red.',
        config: {
          abortSignal: signal,
          maxOutputTokens: 200,
          tools: [{ functionDeclarations: [{ name: 'set_colour', description: 'Sets the colour.', parametersJsonSchema: { type: 'object', properties: { colour: { type: 'string' } }, required: ['colour'] } }] }],
        },
      });
      return !!r.functionCalls?.some((f) => f.name === 'set_colour');
    } finally {
      wire.close();
    }
  }
}
