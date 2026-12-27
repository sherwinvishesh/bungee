// Google's Gemini API, with an API key.

import { FinishReason, GoogleGenAI, ThinkingLevel, type Content, type GenerateContentConfig, type GenerateContentResponse, type ThinkingConfig } from '@google/genai';
import { ProviderError, type ChatMessage, type ProviderInfo, type TurnEvent, type TurnRequest } from '@bungee/core';
import { brief, HttpProvider, THINKING_ROOM, type CommonOptions } from './shared/base';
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

/** What a model turned out not to take. A format is noted by the schema it was made from: a model can take a small one and refuse a large one. */
interface Refused {
  temperature: boolean;
  thinking: boolean;
  formats: WeakSet<object>;
}

/** By address and model. Kept while Bungee runs. */
const refused = new Map<string, Refused>();

/** The optional part of a request that a refusal is about, or null when it is about something Bungee cannot leave out. */
function refusedPart(said: string, sent: GenerateContentConfig): 'thinking' | 'format' | 'temperature' | null {
  if (sent.thinkingConfig && /thinking/i.test(said)) return 'thinking';
  if (sent.responseJsonSchema && /schema|response_?mime|json/i.test(said)) return 'format';
  if (sent.temperature !== undefined && /temperature/i.test(said)) return 'temperature';
  return null;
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

  private get learned(): Refused {
    const key = `${this.baseUrl} ${this.model}`;
    let no = refused.get(key);
    if (!no) refused.set(key, (no = { temperature: false, thinking: false, formats: new WeakSet() }));
    return no;
  }

  private config(req: TurnRequest, no: Refused): GenerateContentConfig {
    const quiet = brief(req) && !no.thinking;
    return {
      systemInstruction: req.system,
      ...(no.temperature ? {} : { temperature: req.temperature }),
      // A model that would not take the quiet setting thinks as it likes, and what it thinks counts towards the limit.
      maxOutputTokens: req.maxOutputTokens + (brief(req) && no.thinking ? THINKING_ROOM.low : 0),
      ...(quiet ? { thinkingConfig: quietThinking(this.model) } : {}),
      ...(req.schema && !no.formats.has(req.schema) ? { responseMimeType: 'application/json', responseJsonSchema: req.schema } : {}),
    };
  }

  /**
   * This adapter has not met Google's servers: no key was at hand when it was written. So that a
   * setting one model will not take is not the end of every task, a model that refuses an optional
   * part of the request gets it again without that part, and what it refused is remembered.
   */
  async *stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent> {
    const no = this.learned;
    // Each pass leaves out one part more, so this ends: there are three parts.
    for (;;) {
      const sent = this.config(req, no);
      let handed = false;
      try {
        for await (const e of this.once(req, sent, signal)) {
          handed = true;
          yield e;
        }
        return;
      } catch (e) {
        // A refused request has produced nothing yet, so asking again repeats nothing.
        const part = handed || !(e instanceof ProviderError) || e.code !== 'bad-request' ? null : refusedPart(e.serverSaid ?? e.message, sent);
        if (part === 'thinking') no.thinking = true;
        else if (part === 'temperature') no.temperature = true;
        else if (part === 'format' && req.schema) no.formats.add(req.schema);
        else throw e;
      }
    }
  }

  private once(req: TurnRequest, config: GenerateContentConfig, signal: AbortSignal): AsyncIterable<TurnEvent> {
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
            config: { abortSignal: s, ...config },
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
