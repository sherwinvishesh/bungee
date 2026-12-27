// A task that stops with a question, and the answer to it, are one piece of work.
//
// On the owner's Mac, 27 December 2026: asked to get from one encyclopedia page to another by links,
// a model stopped three times to ask whether to go on. Each "yes" started a new task that was told
// only the words just before it. By the third, the first request was "yes", the pages already
// passed were unknown, and it ended by asking whether a way that "did not start from the first
// page" would do. It had started there, two questions earlier.

import { describe, expect, it } from 'vitest';
import { FakeDesktop, type FakeAppSpec } from '@bungee/driver';
import { ScriptedModel, type ScriptStep } from '../../providers/src/scripted';
import { Engine, type ApprovalAnswer, type Approver, type TaskOptions } from '../src/engine/engine';
import { Journal, MemoryJournalStore } from '../src/engine/journal';
import type { TurnRequest } from '../src/model/types';

class Yes implements Approver {
  request(): Promise<ApprovalAnswer> {
    return Promise.resolve('yes');
  }
}

const MINE: Partial<TaskOptions> = { quiet: { minMs: 0, maxMs: 10 }, source: 'person' };
const told = (req: TurnRequest | undefined): string => (req ? req.messages.flatMap((m) => m.content.map((c) => ('text' in c ? c.text : ''))).join('\n') : '');

function seen(req: TurnRequest, name: string): string {
  const m = new RegExp(`^\\s*(e\\d+) \\S+ "${name}"`, 'm').exec(told(req).split('<screen>').pop() ?? '');
  if (!m) throw new Error(`The model was not shown "${name}".`);
  return m[1]!;
}

/** A book of pages: a press on a page's link opens it, and the window takes its name. */
function book(): FakeAppSpec {
  return {
    appId: 'test.carries.book',
    name: 'Book',
    windows: [{ id: 'w', title: 'Contents', root: [{ role: 'text', name: 'You are on: Contents' }, ...Array.from({ length: 12 }, (_, i) => ({ role: 'link' as const, name: `Page ${i + 1}`, onPress: 'open' }))] }],
    behaviours: {
      open: ({ window, node }) => {
        window.title = `${node.name} of the book`;
        window.root.children[0]!.name = `You are on: ${node.name}`;
      },
    },
  };
}

const press = (n: number): ScriptStep => (req: TurnRequest) => ({ actions: [{ do: 'click' as const, ref: seen(req, `Page ${n}`), name: `Page ${n}` }] });
const ask = (question: string): ScriptStep => ({ actions: [{ do: 'ask' as const, question }] });
const FIRST = 'Get from the contents to page 9 by the links only.';

async function rig(turns: ScriptStep[], now: () => number = Date.now) {
  const model = new ScriptedModel({ turns });
  const engine = new Engine({ driver: new FakeDesktop({ apps: [book()] }), model, journal: new Journal(new MemoryJournalStore()), approver: new Yes(), os: 'mac', now });
  return { model, engine };
}

/** The first thing a task was told: its request and what came before it. */
const opening = (model: ScriptedModel, turn: number): string => told(model.requests[turn]).split('<screen>')[0]!;

describe('an answer to Bungee’s question carries the work on', () => {
  it('is told what was done before the question, and not to begin again', async () => {
    const { model, engine } = await rig([press(1), ask('Should I go on?'), press(2), { actions: [{ do: 'done', summary: 'x' }] }]);
    expect((await engine.run(FIRST, MINE)).status).toBe('needs-person');
    await engine.run('yes', MINE);
    const second = opening(model, 2);
    expect(second).toContain(`the person asked: ${JSON.stringify(FIRST)}`);
    expect(second).toContain('You stopped with this question: "Should I go on?"');
    expect(second).toMatch(/What you have done for it so far, oldest first: [^.]*Clicked "Page 1"/);
    expect(second).toMatch(/carry on with what they asked, using the answer, from where you stopped: do not begin again/);
    // One question so far: there is no earlier beginning to tell of.
    expect(second).not.toContain('began earlier');
  });

  it('after several questions still knows what was first asked and every page passed, in order', async () => {
    const { model, engine } = await rig([press(1), ask('Go on?'), press(2), press(3), ask('Still go on?'), press(4), { actions: [{ do: 'done', summary: 'x' }] }]);
    await engine.run(FIRST, MINE);
    await engine.run('yes', MINE);
    await engine.run('yes', MINE);
    const third = opening(model, 5);
    expect(third).toContain('Task: yes');
    expect(third).toContain('You stopped with this question: "Still go on?"');
    expect(third).toContain(`the person first asked: ${JSON.stringify(FIRST)}`);
    expect(third).toContain('You have stopped 2 times with a question');
    const at = (n: number) => third.indexOf(`Clicked "Page ${n}"`);
    expect(at(1)).toBeGreaterThan(-1);
    expect(at(1)).toBeLessThan(at(2));
    expect(at(2)).toBeLessThan(at(3));
    expect(third).toContain('carry on with what they first asked');
  });

  it('keeps the first request however many questions follow it', async () => {
    const rounds = 9;
    const turns: ScriptStep[] = [];
    for (let i = 1; i <= rounds; i++) turns.push(press(i), ask(`Question ${i}?`));
    turns.push({ actions: [{ do: 'done', summary: 'x' }] });
    const { model, engine } = await rig(turns);
    await engine.run(FIRST, MINE);
    for (let i = 1; i <= rounds; i++) await engine.run('yes', MINE);
    const last = opening(model, turns.length - 1);
    expect(last).toContain(`the person first asked: ${JSON.stringify(FIRST)}`);
    expect(last).toContain('You stopped with this question: "Question 9?"');
    // The newest steps are there; the list has an end.
    expect(last).toContain('Clicked "Page 9"');
    expect(last.length).toBeLessThan(9000);
  });

  it('is not carried into a task that follows one which finished', async () => {
    const { model, engine } = await rig([press(1), ask('Go on?'), press(2), { actions: [{ do: 'done', summary: 'Page 2 is open.', evidence: [] }] }, { actions: [{ do: 'done', summary: 'x' }] }]);
    await engine.run(FIRST, MINE);
    await engine.run('yes', MINE);
    await engine.run('What page is this?', MINE);
    // Found by its own words: a "done" without evidence is asked about once more, so the turns are not counted here.
    const third = model.requests.map((r) => told(r).split('<screen>')[0]!).find((t) => t.startsWith('Task: What page is this?'))!;
    expect(third).toBeDefined();
    expect(third).not.toContain('began earlier');
    expect(third).not.toContain('What you have done for it so far');
    expect(third).toContain('Use this only if the task above refers back to it');
  });

  it('is forgotten when the answer comes long after the question', async () => {
    let clock = 1_000_000;
    const { model, engine } = await rig([press(1), ask('Go on?'), { actions: [{ do: 'done', summary: 'x' }] }], () => clock);
    await engine.run(FIRST, MINE);
    clock += 11 * 60_000;
    await engine.run('yes', MINE);
    expect(opening(model, 2)).not.toContain('Just before this');
  });

  it('says only what it said before when the switch is off', async () => {
    const off: Partial<TaskOptions> = { ...MINE, flags: { 'answer-carries': false } };
    const { model, engine } = await rig([press(1), ask('Go on?'), press(2), ask('Still?'), { actions: [{ do: 'done', summary: 'x' }] }]);
    await engine.run(FIRST, off);
    await engine.run('yes', off);
    await engine.run('yes', off);
    const second = opening(model, 2);
    expect(second).toContain('If the task above answers it, carry on with what they asked, using the answer. If not, it is a new task.');
    expect(second).not.toContain('What you have done for it so far');
    expect(opening(model, 4)).not.toContain('first asked');
  });
});
