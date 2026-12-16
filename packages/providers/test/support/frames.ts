// Builds a streamed reply in each vendor's wire format from plain text
// pieces, for cases no real server will produce on demand (a model that
// ignores the schema, a reply cut off part-way). The shapes follow each
// SDK's published types.

import { ndjson, sse } from './fake-server';

export type ShapeName = 'openai' | 'compatible' | 'anthropic' | 'gemini' | 'ollama';

const USAGE = { input: 900, output: 60 };

export function frames(shape: ShapeName, pieces: string[], stop: 'end' | 'length' = 'end'): string {
  switch (shape) {
    case 'openai':
      return sse([
        { event: 'response.created', data: { type: 'response.created', sequence_number: 0, response: { id: 'resp_test', status: 'in_progress', output: [] } } },
        ...pieces.map((delta, i) => ({ event: 'response.output_text.delta', data: { type: 'response.output_text.delta', sequence_number: i + 1, item_id: 'msg_test', output_index: 0, content_index: 0, delta, logprobs: [] } })),
        stop === 'end'
          ? { event: 'response.completed', data: { type: 'response.completed', sequence_number: 99, response: { id: 'resp_test', status: 'completed', output: [], usage: { input_tokens: USAGE.input, input_tokens_details: { cached_tokens: 0 }, output_tokens: USAGE.output, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 960 } } } }
          : { event: 'response.incomplete', data: { type: 'response.incomplete', sequence_number: 99, response: { id: 'resp_test', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [], usage: { input_tokens: USAGE.input, input_tokens_details: { cached_tokens: 0 }, output_tokens: 16, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 916 } } } },
      ]);
    case 'compatible':
      return sse(
        [
          ...pieces.map((content, i) => ({ data: { id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: i === 0 ? { role: 'assistant', content } : { content }, finish_reason: null }] } })),
          { data: { id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: {}, finish_reason: stop === 'end' ? 'stop' : 'length' }] } },
          { data: { id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [], usage: { prompt_tokens: USAGE.input, completion_tokens: USAGE.output, total_tokens: 960 } } },
        ],
        true,
      );
    case 'anthropic':
      return sse([
        { event: 'message_start', data: { type: 'message_start', message: { id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: USAGE.input, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } } },
        { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
        { event: 'ping', data: { type: 'ping' } },
        ...pieces.map((text) => ({ event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } })),
        { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
        { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: stop === 'end' ? 'end_turn' : 'max_tokens', stop_sequence: null }, usage: { output_tokens: USAGE.output } } },
        { event: 'message_stop', data: { type: 'message_stop' } },
      ]);
    case 'gemini':
      return sse(
        pieces.map((text, i) => {
          const last = i === pieces.length - 1;
          return {
            data: {
              candidates: [{ content: { parts: [{ text }], role: 'model' }, index: 0, ...(last ? { finishReason: stop === 'end' ? 'STOP' : 'MAX_TOKENS' } : {}) }],
              usageMetadata: last ? { promptTokenCount: USAGE.input, candidatesTokenCount: USAGE.output, totalTokenCount: 960 } : { promptTokenCount: USAGE.input, totalTokenCount: USAGE.input },
              modelVersion: 'gemini-2.5-flash-lite',
              responseId: 'test',
            },
          };
        }),
      );
    case 'ollama':
      return ndjson([
        ...pieces.map((content) => ({ model: 'm', created_at: '2026-12-18T00:00:00Z', message: { role: 'assistant', content }, done: false })),
        { model: 'm', created_at: '2026-12-18T00:00:00Z', message: { role: 'assistant', content: '' }, done: true, done_reason: stop === 'end' ? 'stop' : 'length', total_duration: 1, load_duration: 1, prompt_eval_count: USAGE.input, prompt_eval_duration: 1, eval_count: USAGE.output, eval_duration: 1 },
      ]);
  }
}

/** Splits text into pieces of about `n` characters, the way servers stream tokens. */
export function pieces(text: string, n = 4): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += n) out.push(text.slice(i, i + n));
  return out;
}

/** Each vendor's error body for a rejected key, and the status it uses. */
export function rejectedKey(shape: ShapeName): { status: number; body: string } {
  switch (shape) {
    case 'openai':
    case 'compatible':
      return { status: 401, body: JSON.stringify({ error: { message: 'Incorrect API key provided: sk-test-****0000.', type: 'invalid_request_error', param: null, code: 'invalid_api_key' } }) };
    case 'anthropic':
      return { status: 401, body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) };
    case 'gemini':
      return { status: 400, body: JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }] } }) };
    case 'ollama':
      return { status: 401, body: JSON.stringify({ error: 'unauthorized' }) };
  }
}

export const CONTENT_TYPE: Record<ShapeName, string> = {
  openai: 'text/event-stream',
  compatible: 'text/event-stream',
  anthropic: 'text/event-stream',
  gemini: 'text/event-stream',
  ollama: 'application/x-ndjson',
};
