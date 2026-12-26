// The practice jobs of the set-up guide, against the practice app's own page and the real engine on
// the make-believe desktop: every name exists, the simple one needs no model, and Send asks first.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Engine, Journal, MemoryJournalStore, matchInstant } from '@bungee/core';
import { FakeDesktop } from '@bungee/driver';
import { ScriptedModel } from '../../../packages/providers/src/scripted';
import { GRID_NAMES, PRACTICE_JOBS, SCENES } from '../src/shared/playground';

const page = readFileSync(join(__dirname, '../src/renderer/playground/index.html'), 'utf8');
const script = readFileSync(join(__dirname, '../src/renderer/playground/main.ts'), 'utf8');
const scene = (name: string): string => new RegExp(`<section id="scene-${name}"[\\s\\S]*?</section>`).exec(page)?.[0] ?? '';

describe('the guide’s practice jobs', () => {
  it('name only what is on the page they open', () => {
    for (const { scene: s, words, uses } of Object.values(PRACTICE_JOBS)) {
      expect(SCENES).toContain(s);
      for (const name of uses) expect(words.toLowerCase(), name).toContain(name.toLowerCase());
    }
    expect(GRID_NAMES).toEqual(expect.arrayContaining([...PRACTICE_JOBS.press.uses]));
    for (const name of PRACTICE_JOBS.job.uses) expect(scene(PRACTICE_JOBS.job.scene), name).toContain(name);
    expect(script).toContain(`send: '${PRACTICE_JOBS.ask.uses[0]}'`);
  });

  const run = async (words: string, button: string, answer: 'yes' | 'no') => {
    const desk = new FakeDesktop({ apps: [{ appId: 'org.example.practice', name: 'Practice', windows: [{ title: 'Practice', root: [{ role: 'button', name: button }] }] }] });
    const model = new ScriptedModel({ turns: [] });
    const asked: string[] = [];
    const said: string[] = [];
    const engine = new Engine({ onEvent: (e) => void (e.type === 'step' && said.push(`${e.status}: ${e.reason ?? ''}`)), driver: desk, model, journal: new Journal(new MemoryJournalStore()), approver: { request: (q) => { asked.push(q.target?.name ?? ''); return Promise.resolve(answer); } }, os: 'mac' });
    const steps = matchInstant(words, { os: 'mac' })?.steps ?? null;
    expect(steps, `${words} is a simple command`).not.toBeNull();
    const out = await engine.runInstant(words, steps!, { quiet: { minMs: 0, maxMs: 10 }, alone: true });
    return { out, said, asked, turns: model.requests.length, pressed: desk.recorded.filter((a) => a.action.kind === 'press' || a.action.kind === 'click').length };
  };
  it('press one thing: done without a model and without a question', async () => {
    expect(await run(PRACTICE_JOBS.press.words, 'Saffron', 'no')).toMatchObject({ out: { status: 'done' }, asked: [], turns: 0, pressed: 1 });
  });
  it('say no: Send asks, and a no presses nothing', async () => {
    // The guide ticks this job off by exactly this event.
    expect(await run(PRACTICE_JOBS.ask.words, 'Send', 'no')).toMatchObject({ said: ['declined: You said no.'], asked: ['Send'], pressed: 0 });
    expect(await run(PRACTICE_JOBS.ask.words, 'Send', 'yes')).toMatchObject({ out: { status: 'done' }, asked: ['Send'], pressed: 1 });
  });
});
