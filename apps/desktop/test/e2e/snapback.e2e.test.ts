// Acceptance 23 and 24 on this Mac. Bungee changes the Playground, then "snap back" puts it
// back, and the Playground's own log is the proof, not Bungee's word. The first two parts
// use instant commands, so no model runs and the network guard stays on. The third part,
// a whole task of several steps, needs a model: BUNGEE_SNAPBACK_MODEL=openai:gpt-6-luna
// runs it, with the key given to Bungee Dev for this session only.
//
// Hands off the keyboard and mouse while this runs: about one minute, two with a model.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activate, Desk, ENABLED, frontApp, type LogEvent, type Playground, waitFor } from './harness';

const PLAYGROUND = 'Bungee Playground';
const PICKED = process.env.BUNGEE_SNAPBACK_MODEL?.match(/^([a-z-]+):(.+)$/);
const MODEL = PICKED ? { kind: PICKED[1]!, model: PICKED[2]! } : null;
const CLOUD = MODEL !== null && MODEL.kind !== 'ollama' && MODEL.kind !== 'openai-compatible';
const KEY_VAR: Record<string, string> = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY' };

interface StepBack {
  step: number;
  described: string;
  result: string;
  reason: string;
}

interface Outcome {
  kind: string;
  message?: string;
  result?: { status?: string; summary: string; ok?: boolean; steps?: StepBack[] | number };
}

interface Row {
  part: string;
  say: string;
  kind: string;
  status: string | null;
  summary: string;
  steps: StepBack[] | null;
  confirmed: boolean;
}

/** The last state the page logged for a switch, or null if it never changed. */
const switchState = (ev: LogEvent[], name: string) => (ev.filter((e) => e.event === 'toggle' && e.name === name).at(-1)?.on as boolean | undefined) ?? null;
const lastText = (ev: LogEvent[], field: string) => (ev.filter((e) => e.event === 'text' && e.field === field).at(-1)?.value as string | undefined) ?? null;

describe.skipIf(!ENABLED)('snap back on this Mac', () => {
  let desk: Desk;
  let frontBefore = '';
  let modeBefore = '';
  let choiceBefore: Record<string, unknown> | null = null;
  const rows: Row[] = [];

  beforeAll(async () => {
    frontBefore = frontApp();
    desk = await Desk.open({ cloud: CLOUD });
    expect(await desk.screenLocked(), 'Unlock the screen first').toBe(false);
    modeBefore = await desk.mode();
    if (MODEL) {
      choiceBefore = (await desk.client.call<{ choice: Record<string, unknown> }>('model')).choice;
      const key = CLOUD ? process.env[KEY_VAR[MODEL.kind] ?? ''] : undefined;
      if (CLOUD && !key) throw new Error(`Set ${KEY_VAR[MODEL.kind] ?? 'the key'} to run the whole-task part with ${MODEL.kind}.`);
      if (key) await desk.client.call('key', { kind: MODEL.kind, key, session: true });
      await desk.client.call('model', MODEL);
    }
  }, 60_000);

  afterAll(async () => {
    if (!desk) return;
    await desk.client.call('stop').catch(() => undefined);
    await desk.closePlayground().catch(() => undefined);
    if (choiceBefore) await desk.client.call('model', choiceBefore).catch(() => undefined);
    if (modeBefore === 'preview' || modeBefore === 'background' || modeBefore === 'drive') await desk.mode(modeBefore).catch(() => undefined);
    activate(frontBefore);
    const dir = join(__dirname, '..', '..', '..', '..', 'test-results');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'e2e-snapback.json'), JSON.stringify({ when: new Date().toISOString(), model: MODEL ? `${MODEL.kind}:${MODEL.model}` : null, rows }, null, 2));
    await desk.close();
  }, 30_000);

  async function say(part: string, text: string, pg: Playground, check: (ev: LogEvent[]) => boolean, ms = 4000): Promise<Outcome> {
    const out = (await desk.client.call<Outcome>('run', { text, app: PLAYGROUND }, 120_000)) as Outcome;
    const confirmed = await waitFor(`${part}: ${text}`, () => check(pg.events()), ms).then(
      () => true,
      () => false,
    );
    const r = out.result;
    rows.push({
      part,
      say: text,
      kind: out.kind,
      status: r?.status ?? (r && 'ok' in r ? (r.ok ? 'ok' : 'not ok') : null),
      summary: r?.summary ?? out.message ?? '',
      steps: Array.isArray(r?.steps) ? r.steps : null,
      confirmed,
    });
    expect(confirmed, `${text}: ${r?.summary ?? out.message ?? out.kind}`).toBe(true);
    return out;
  }

  it('puts a switch back after an instant click (no model)', async () => {
    await desk.mode('background');
    const pg = await desk.playground('toggles');
    await say('switch', 'click Dark theme', pg, (ev) => switchState(ev, 'dark-theme') === true);
    const back = await say('switch', 'snap back', pg, (ev) => switchState(ev, 'dark-theme') === false);
    expect(back.kind).toBe('snap-back');
    expect(back.result?.ok, back.result?.summary).toBe(true);
  }, 60_000);

  it('puts typed text back (no model)', async () => {
    await desk.mode('drive');
    const pg = await desk.playground('notes');
    await say('text', 'click Title', pg, (ev) => ev.some((e) => e.event === 'selected' && e.field === 'title'));
    await say('text', 'select all', pg, (ev) => ev.some((e) => e.event === 'selected' && e.field === 'title' && e.start === 0 && e.end === 'Shopping'.length));
    await say('text', "type 'Groceries'", pg, (ev) => lastText(ev, 'title') === 'Groceries');
    const back = await say('text', 'snap back', pg, (ev) => lastText(ev, 'title') === 'Shopping');
    expect(back.kind).toBe('snap-back');
    expect(back.result?.ok, back.result?.summary).toBe(true);
  }, 60_000);

  it.skipIf(!MODEL)('puts a whole task of several steps back', async () => {
    await desk.mode('background');
    const pg = await desk.playground('toggles');
    const did = (ev: LogEvent[]) => switchState(ev, 'dark-theme') === true && switchState(ev, 'auto-save') === true && switchState(ev, 'notifications') === false;
    const ran = await say('task', 'Turn on Dark theme and Auto-save, and turn off Notifications.', pg, did, 8000);
    expect(ran.result?.status).toBe('done');
    const back = await say('task', 'snap back', pg, (ev) => switchState(ev, 'dark-theme') === false && switchState(ev, 'auto-save') === false && switchState(ev, 'notifications') === true);
    expect(back.kind).toBe('snap-back');
    expect(back.result?.ok, back.result?.summary).toBe(true);
    const reversed = (Array.isArray(back.result?.steps) ? back.result.steps : []).filter((s) => s.result === 'reversed');
    expect(reversed.length).toBeGreaterThanOrEqual(3);
  }, 180_000);
});
