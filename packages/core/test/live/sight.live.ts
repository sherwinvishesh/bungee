// A real model looks at a screenshot and clicks a point in it. The window is in the
// in-memory desktop, so nothing on the real screen is touched. The element list
// says nothing useful (the shapes have no names), so only the picture can answer.
//
// OpenAI needs OPENAI_API_KEY; Ollama needs Ollama running. Each is skipped otherwise.

import { describe, expect, it } from 'vitest';
import { FakeDesktop, type FakeAppSpec, type Rect } from '@bungee/driver';
import { OllamaProvider } from '../../../providers/src/ollama';
import { OpenAIProvider } from '../../../providers/src/openai';
import { record } from '../../../providers/test/live/helpers';
import { Engine, type ApprovalAnswer, type EngineEvent } from '../../src/engine/engine';
import { Journal, MemoryJournalStore } from '../../src/engine/journal';
import type { ModelProvider } from '../../src/model/types';

const RED: Rect = { x: 560, y: 380, width: 80, height: 80 };
const BLUE: Rect = { x: 220, y: 200, width: 80, height: 80 };

function drawing(): FakeAppSpec {
  return {
    appId: 'com.example.sketch',
    name: 'Sketch Pad',
    windows: [
      {
        id: 'sketch-main',
        title: 'Sketch',
        bounds: { x: 100, y: 50, width: 800, height: 600 },
        root: [
          { id: 'clear', role: 'button', name: 'Clear', bounds: { x: 110, y: 55, width: 60, height: 30 } },
          {
            id: 'canvas',
            role: 'canvas',
            bounds: { x: 100, y: 90, width: 800, height: 560 },
            paint: [250, 250, 250],
            children: [
              { id: 'blue', role: 'image', bounds: BLUE, paint: [30, 70, 220] },
              { id: 'red', role: 'image', bounds: RED, paint: [220, 30, 30] },
            ],
          },
        ],
      },
    ],
  };
}

function inside(p: { x: number; y: number }, r: Rect): boolean {
  return p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
}

async function clickRed(model: ModelProvider): Promise<{ point: { x: number; y: number } | null; events: EngineEvent[]; frames: number; usage: unknown }> {
  const desk = new FakeDesktop({ apps: [drawing()] });
  const events: EngineEvent[] = [];
  const engine = new Engine({
    driver: desk,
    model,
    journal: new Journal(new MemoryJournalStore()),
    approver: { request: async (): Promise<ApprovalAnswer> => 'yes' },
    os: 'mac',
    onEvent: (e) => events.push(e),
  });
  const res = await engine.run('Click the red square in the drawing, once.', { quiet: { minMs: 0, maxMs: 10 }, maxSteps: 2, maxCostUsd: 0.05 });
  const acting = events.find((e): e is Extract<EngineEvent, { type: 'acting' }> => e.type === 'acting');
  // A click by reference counts too, at the middle of what it named.
  const b = acting?.target?.bounds;
  const point = acting?.point ?? (b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null);
  const said = events.flatMap((e) => (e.type === 'model-text' ? [e.delta] : [])).join('');
  console.log(`${model.describe().model}: ${res.status}, frames ${res.frames}, clicked ${JSON.stringify(point)}, red is ${JSON.stringify(RED)}; ${res.summary}\nModel said: ${said.slice(0, 1200)}`);
  return { point, events, frames: res.frames, usage: res.usage };
}

const key = process.env.OPENAI_API_KEY ?? '';
const openaiModel = process.env.BUNGEE_OPENAI_MODEL ?? 'gpt-6-luna';

describe.skipIf(!key)(`OpenAI ${openaiModel} sees the screen`, () => {
  it('clicks the red square from the screenshot alone', async () => {
    const p = new OpenAIProvider({ apiKey: key, model: openaiModel });
    const r = await clickRed(p);
    record('openai', openaiModel, 'sight-red-square', r.usage as never);
    expect(r.frames).toBeGreaterThan(0);
    expect(r.point).not.toBeNull();
    expect(inside(r.point!, RED)).toBe(true);
  });
});

const ollamaModel = process.env.BUNGEE_OLLAMA_MODEL ?? 'qwen3-vl:2b-instruct';
const ollama = await fetch('http://127.0.0.1:11434/api/version', { signal: AbortSignal.timeout(1000) }).then(
  (r) => r.ok,
  () => false,
);

describe.skipIf(!ollama)(`Ollama ${ollamaModel} sees the screen`, () => {
  it('clicks the red square from the screenshot alone', async () => {
    const p = new OllamaProvider({ model: ollamaModel, contextTokens: 8192 });
    const r = await clickRed(p);
    expect(r.frames).toBeGreaterThan(0);
    expect(r.point).not.toBeNull();
    expect(inside(r.point!, RED)).toBe(true);
  }, 240_000);
});
