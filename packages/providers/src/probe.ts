// Finds out what a model can actually do, by asking it, rather than trusting
// a name: a tiny picture for vision, one tool call, one schema-constrained
// reply, and how quickly it answers.

import { ProviderError, type ModelCapabilities, type ModelProvider, type StructuredOutput, type TurnRequest } from '@bungee/core';
import { solidPng } from './shared/png';

/** Of those, the ones that are never a guess when they come from explaining an error thrown outside a turn. */
const CLEAR = new Set(['auth', 'quota', 'not-running', 'model-missing', 'aborted']);

/** Errors that mean the probe cannot learn anything, so it stops and says why. */
const FATAL = new Set(['auth', 'quota', 'not-running', 'model-missing', 'network', 'aborted']);

interface Sample {
  text: string;
  firstTokenMs: number | null;
  tokensPerSecond: number | null;
}

async function ask(p: ModelProvider, req: TurnRequest, signal: AbortSignal): Promise<Sample> {
  const t0 = performance.now();
  let first: number | null = null;
  let text = '';
  let out = 0;
  for await (const e of p.stream(req, signal)) {
    if (e.type === 'text') {
      first ??= performance.now();
      text += e.delta;
    } else if (e.type === 'usage') out = e.usage.outputTokens;
  }
  const end = performance.now();
  const span = first === null ? 0 : (end - first) / 1000;
  return { text, firstTokenMs: first === null ? null : Math.round(first - t0), tokensPerSecond: span > 0.05 && out > 1 ? Math.round((out - 1) / span) : null };
}

function base(prompt: string): TurnRequest {
  return { system: 'Answer briefly.', messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }], maxOutputTokens: 60, temperature: 0, thinking: 'off' };
}

const COLOUR_SCHEMA = {
  type: 'object',
  properties: { colour: { type: 'string' }, sure: { type: 'boolean' } },
  required: ['colour', 'sure'],
  additionalProperties: false,
};

export interface Probeable extends ModelProvider {
  probeTools(signal: AbortSignal): Promise<boolean>;
  /** Turns what a request outside a turn threw into an error in plain words. */
  explain?(e: unknown, signal?: AbortSignal): ProviderError;
  /** For servers that learn their own structured-output support as they go. */
  readonly structuredOutput?: StructuredOutput;
  details?(signal: AbortSignal): Promise<{ capabilities: string[]; maxContext: number | null }>;
}

export async function probeModel(p: Probeable, signal: AbortSignal): Promise<ModelCapabilities> {
  const notes: string[] = [];
  // Nothing raw goes in the notes: they are shown to the person as they are.
  const plain = (e: unknown): ProviderError | null => (e instanceof ProviderError ? e : (p.explain?.(e, signal) ?? null));
  const soft = (what: string, e: unknown): void => {
    if (e instanceof ProviderError && FATAL.has(e.code)) throw e;
    const pe = plain(e);
    // Something thrown outside a turn, such as an answer in a shape the check did not expect, is given
    // words here. Only a clear reason ends the whole test: "something went wrong" is where anything
    // unknown ends up, and that is a note about this one check.
    if (pe && !(e instanceof ProviderError) && CLEAR.has(pe.code)) throw pe;
    notes.push(`${what}: ${pe && (e instanceof ProviderError || pe.code !== 'network') ? pe.message : 'the check did not finish.'}`);
  };

  // Timing, on the smallest possible request. Twice, so the second is not a cold start.
  let timing: Sample | null = null;
  for (let i = 0; i < 2; i++) {
    try {
      timing = await ask(p, { ...base('Count from 1 to 30, separated by spaces. Nothing else.'), maxOutputTokens: 150 }, signal);
    } catch (e) {
      soft('Timing', e);
    }
  }

  let vision: boolean | 'unknown' = 'unknown';
  try {
    const req = base('What single colour fills this picture? Answer with one word.');
    req.messages[0]!.content.push({ type: 'image', png: solidPng(32, 220, 30, 30), width: 32, height: 32 });
    const r = await ask(p, req, signal);
    vision = /\bred\b/i.test(r.text);
    if (!vision) notes.push(`Vision: asked the colour of a red picture and got "${r.text.trim().slice(0, 40)}".`);
  } catch (e) {
    if (e instanceof ProviderError && e.code === 'bad-request') {
      vision = false;
      notes.push('Vision: the server refused a picture.');
    } else soft('Vision', e);
  }
  if (vision === false) notes.push('Text-only: Bungee will describe the screen in words for this model and never send it screenshots.');

  let tools: boolean | 'unknown' = 'unknown';
  try {
    tools = await p.probeTools(signal);
  } catch (e) {
    // A refusal is an answer, as it is for a picture.
    if (plain(e)?.code === 'bad-request') {
      tools = false;
      notes.push('Tools: the server refused a tool.');
    } else soft('Tools', e);
  }

  let structuredOutput: StructuredOutput = 'unknown';
  try {
    const r = await ask(p, { ...base('The sky on a clear day: what colour is it? Answer in JSON.'), schema: COLOUR_SCHEMA }, signal);
    const json = JSON.parse(r.text.trim()) as Record<string, unknown>;
    const ok = typeof json.colour === 'string' && typeof json.sure === 'boolean' && Object.keys(json).length === 2;
    structuredOutput = ok ? (p.structuredOutput && p.structuredOutput !== 'unknown' ? p.structuredOutput : 'json-schema') : 'json-mode';
    if (!ok) notes.push('Structured output: the reply was JSON but did not follow the schema.');
  } catch (e) {
    if (e instanceof SyntaxError) {
      structuredOutput = 'none';
      notes.push('Structured output: the reply was not JSON.');
    } else soft('Structured output', e);
  }

  let contextWindow: number | null = null;
  if (p.details) {
    try {
      const d = await p.details(signal);
      contextWindow = d.maxContext;
      if (vision === 'unknown') vision = d.capabilities.includes('vision');
    } catch (e) {
      soft('Details', e);
    }
  }

  return {
    vision,
    tools,
    structuredOutput,
    firstTokenMs: timing?.firstTokenMs ?? null,
    tokensPerSecond: timing?.tokensPerSecond ?? null,
    contextWindow,
    probedAt: new Date().toISOString(),
    notes,
  };
}
