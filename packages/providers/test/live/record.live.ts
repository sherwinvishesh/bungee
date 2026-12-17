// Records real streams for the contract tests, exactly as an adapter receives
// them: the adapter talks to a loopback proxy that forwards to the real server
// and keeps a copy of the response body (never the request headers, which
// carry the key). Run with BUNGEE_RECORD=1 npm run test:live -- record.

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ModelProvider } from '@bungee/core';
import { OllamaProvider } from '../../src/ollama';
import { CompatibleProvider, OpenAIProvider } from '../../src/openai';
import { collect, signupRequest } from './helpers';

const FIXTURES = join(__dirname, '..', 'fixtures');
const on = process.env.BUNGEE_RECORD === '1';

async function recording(target: string, file: string, make: (base: string) => ModelProvider): Promise<string> {
  let body = '';
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string' && !['host', 'connection', 'content-length'].includes(k)) headers[k] = v;
    const up = await fetch(target + (req.url ?? ''), { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
    res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'application/octet-stream' });
    const dec = new TextDecoder();
    for await (const c of up.body!) {
      body += dec.decode(c as Uint8Array, { stream: true });
      res.write(c);
    }
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  try {
    const r = await collect(make(`http://127.0.0.1:${port}`), signupRequest());
    expect(r.events.some((e) => e.type === 'action')).toBe(true);
  } finally {
    server.close();
  }
  mkdirSync(FIXTURES, { recursive: true });
  writeFileSync(join(FIXTURES, file), body);
  return body;
}

describe.skipIf(!on)('record fixtures', () => {
  const key = process.env.OPENAI_API_KEY ?? '';

  it.skipIf(!key)('OpenAI Responses', async () => {
    await recording('https://api.openai.com', 'openai-responses.sse', (b) => new OpenAIProvider({ apiKey: key, model: 'gpt-6-luna', baseUrl: `${b}/v1` }));
  });

  it.skipIf(!key)('OpenAI Chat Completions', async () => {
    await recording('https://api.openai.com', 'chat-completions.sse', (b) => new CompatibleProvider({ apiKey: key, model: 'gpt-4.1-mini', baseUrl: `${b}/v1`, structuredOutput: 'json-schema' }));
  });

  it('Ollama native', async () => {
    await recording('http://127.0.0.1:11434', 'ollama-native.ndjson', (b) => new OllamaProvider({ model: process.env.BUNGEE_OLLAMA_MODEL ?? 'qwen3-vl:2b-instruct', baseUrl: b }));
  }, 120_000);
});
