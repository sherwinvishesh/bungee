// The contract every model adapter implements. Adapters live in
// @bungee/providers; the engine only ever sees this interface.

import type { ModelCoordinateSpace } from '@bungee/driver';
import type { ModelAction } from '../actions/types';
import type { TaskResult } from '../engine/engine';

/** Who receives what, for the "what leaves this computer" table. */
export interface ProviderInfo {
  id: string;
  /** Plain name for people, e.g. "Ollama on this computer". */
  label: string;
  model: string;
  /** Local means every byte stays on loopback. */
  where: 'this-computer' | 'local-network' | 'cloud';
  /** Host that receives requests, e.g. "127.0.0.1:11434" or "api.openai.com". */
  endpoint: string;
  receives: { text: boolean; screenshots: boolean; audio: boolean };
  /** How the model gives a point in a screenshot. Pixels when left out. */
  points?: ModelCoordinateSpace;
}

/**
 * How a model is trained to point at things in a picture. Qwen3-VL gives x and y from
 * 0 to 1000 across the image whatever its size; asked for pixels, it still answers in
 * that scale (seen here with qwen3-vl:2b-instruct). Others are asked for pixels.
 */
export function pointSpaceFor(model: string): ModelCoordinateSpace {
  return /qwen3[-_.]?vl/i.test(model) ? 'normalized-1000' : 'frame-pixels';
}

export type StructuredOutput = 'json-schema' | 'json-mode' | 'none' | 'unknown';

export interface ModelCapabilities {
  vision: boolean | 'unknown';
  tools: boolean | 'unknown';
  structuredOutput: StructuredOutput;
  /** Milliseconds to the first token on a tiny request. */
  firstTokenMs: number | null;
  tokensPerSecond: number | null;
  contextWindow: number | null;
  probedAt: string;
  notes: string[];
}

export type ContentPart = { type: 'text'; text: string } | { type: 'image'; png: Uint8Array; width: number; height: number };

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: ContentPart[];
}

export interface TurnRequest {
  system: string;
  messages: ChatMessage[];
  /** JSON schema for the reply, when the server supports constrained output. */
  schema?: object;
  maxOutputTokens: number;
  temperature: number;
  /** Ask the server to keep its reasoning short or off, or as long as it goes, where it has such a switch. */
  thinking: 'off' | 'low' | 'most' | 'default';
  /** Context length to request from local servers that need it set explicitly. */
  contextTokens?: number;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  /** Estimated cost in US dollars, when the price is known. */
  costUsd?: number;
}

export type TurnEvent =
  | { type: 'text'; delta: string }
  | { type: 'action'; action: ModelAction; index: number; repaired: string[] }
  | { type: 'bad-action'; error: string; raw: string; index: number }
  | { type: 'usage'; usage: Usage }
  | {
      type: 'done';
      stop: 'end' | 'length' | 'aborted';
      /** Why the reply could not be read, if it could not. */
      problem: string | null;
      /** Something the person should know about this turn, e.g. the server cut off the start of the request. */
      warning?: string;
    };

export type ProviderErrorCode =
  | 'auth'
  | 'rate-limit'
  /** The account has no credit or has reached a hard limit. Waiting does not help. */
  | 'quota'
  | 'server'
  | 'timeout'
  | 'network'
  | 'not-running'
  | 'model-missing'
  | 'bad-request'
  | 'context-too-long'
  | 'aborted';

/** An error a person can act on. `message` is written for them. */
export class ProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    message: string,
    readonly retryAfterMs: number | null = null,
    /** How many times the request was sent, counting retries the adapter already made. */
    readonly attempts = 1,
  ) {
    super(message);
    this.name = 'ProviderError';
  }

  /**
   * For a refused request: the server's own words in full, with any key taken out. For code that
   * decides what to try next, never for showing: `message` is the one written for a person.
   */
  serverSaid?: string;
}

export interface ModelProvider {
  readonly id: string;
  describe(): ProviderInfo;
  probe(signal: AbortSignal): Promise<ModelCapabilities>;
  /**
   * Streams one turn. Must stop within about 100 ms of `signal` aborting and
   * must never call any provider other than its own.
   */
  stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent>;
  /** For one that keeps a whole task in its own head, as a coding agent does: a new one for each task. */
  forTask?(): TaskMind | undefined;
}

/** What thinks for one task, and is told when that task has ended. */
export interface TaskMind extends ModelProvider {
  over(result: TaskResult): void;
}
