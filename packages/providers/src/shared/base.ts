// What every HTTP adapter shares: where it talks to, its timeouts and
// connection pool, and the capability probe.

import type { ModelCapabilities, ModelProvider, ProviderError, ProviderInfo, TurnEvent, TurnRequest } from '@bungee/core';
import type { Agent } from 'undici';
import { probeModel } from '../probe';
import { classify, CLOUD_TIMEOUTS, LOCAL_TIMEOUTS, makeAgent, type ErrorContext, type RetryPolicy, type Timeouts } from './http';
import { endpointOf, whereIs, type Where } from './where';

export interface CommonOptions {
  model: string;
  /** Overrides for this adapter's timeouts. */
  timeouts?: Partial<Timeouts>;
  retry?: RetryPolicy;
}

/** A tool-call check for the probe; the action format itself does not use tools. */
export interface ToolCheck {
  probeTools(signal: AbortSignal): Promise<boolean>;
}

/** Tokens a reply may spend on thinking: a little, or as much as it likes. What a model thinks counts towards its limit, so it gets this room on top of the reply. */
export const THINKING_ROOM = { low: 3000, most: 60_000 };

/** The reply should come with little or no thinking first. */
export const brief = (req: TurnRequest): boolean => req.thinking === 'off' || req.thinking === 'low';

export abstract class HttpProvider implements ModelProvider, ToolCheck {
  abstract readonly id: string;
  readonly where: Where;
  readonly endpoint: string;
  protected readonly timeouts: Timeouts;
  protected readonly agent: Agent;

  constructor(
    readonly baseUrl: string,
    protected readonly common: CommonOptions,
  ) {
    this.where = whereIs(baseUrl);
    this.endpoint = endpointOf(baseUrl);
    this.timeouts = { ...(this.where === 'cloud' ? CLOUD_TIMEOUTS : LOCAL_TIMEOUTS), ...common.timeouts };
    this.agent = makeAgent(this.timeouts);
  }

  get model(): string {
    return this.common.model;
  }

  abstract describe(): ProviderInfo;
  abstract stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<TurnEvent>;
  abstract probeTools(signal: AbortSignal): Promise<boolean>;

  probe(signal: AbortSignal): Promise<ModelCapabilities> {
    return probeModel(this, signal);
  }

  protected context(vendor: string, extra: Partial<ErrorContext> = {}): ErrorContext {
    const key = (this.common as { apiKey?: unknown }).apiKey;
    return { vendor, model: this.common.model, endpoint: this.endpoint, local: this.where === 'this-computer', ...(typeof key === 'string' && key ? { secret: key } : {}), ...extra };
  }

  /** Turns what a request outside a turn threw, such as the tool check's, into an error in plain words. */
  explain(e: unknown, signal?: AbortSignal): ProviderError {
    return classify(e, null, this.context(this.describe().label), signal);
  }

  /** Closes idle connections. */
  close(): Promise<void> {
    return this.agent.close();
  }
}
