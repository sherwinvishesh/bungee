// A long task on the make-believe desktop: what the model is told about its own earlier steps
// once the turns that showed them have dropped out of what it is sent.
//
// On the owner's Mac a model asked to get from one encyclopedia page to another by its links got
// three pages along, then opened a new tab and began again, every ten to sixteen steps. Only the
// request and the last ten turns reach the model, and nothing said what was done before those.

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

const FAST: Partial<TaskOptions> = { quiet: { minMs: 0, maxMs: 10 } };

/** Everything the model was told in one turn, as one string. */
const told = (req: TurnRequest | undefined): string => (req ? req.messages.flatMap((m) => m.content.map((c) => ('text' in c ? c.text : ''))).join('\n') : '');
/** The newest turn alone: what Bungee says now, with the screen. */
const newest = (req: TurnRequest): string => req.messages.at(-1)!.content.map((c) => ('text' in c ? c.text : '')).join('\n');

function seen(req: TurnRequest, name: string): string {
  const m = new RegExp(`^\\s*(e\\d+) \\S+ "${name}"`, 'm').exec(told(req).split('<screen>').pop() ?? '');
  if (!m) throw new Error(`The model was not shown "${name}".`);
  return m[1]!;
}

/** A book of pages: a press on a page's link opens it, and the window takes its name. Every press and every scroll shows. */
function book(appId = 'test.track.book', name = 'Book'): FakeAppSpec {
  let opened = 0;
  let scrolled = 0;
  return {
    appId,
    name,
    windows: [{
      id: 'w',
      title: 'Contents',
      root: [{ role: 'text', name: 'You are on: Contents' }, { role: 'text', name: 'Scrolled 0 times' }, ...Array.from({ length: 16 }, (_, i) => ({ role: 'link' as const, name: `Page ${i + 1}`, onPress: 'open' }))],
    }],
    behaviours: {
      open: ({ window, node }) => {
        opened += 1;
        window.title = `${node.name} of the book`;
        window.root.children[0]!.name = `You are on: ${node.name}, the ${opened}. page you opened`;
      },
      'scroll:down': ({ window }) => {
        scrolled += 1;
        window.root.children[1]!.name = `Scrolled ${scrolled} times`;
      },
    },
  };
}

/** One press of a page's link per turn, read off the screen as a real model reads it. */
const pages = (n: number): ScriptStep[] => [...Array.from({ length: n }, (_, i) => (req: TurnRequest) => ({ actions: [{ do: 'click' as const, ref: seen(req, `Page ${i + 1}`), name: `Page ${i + 1}` }] })), { actions: [{ do: 'done' as const, summary: 'Read them.', evidence: [] }] }];

async function run(turns: ScriptStep[], o: Partial<TaskOptions> = {}, apps: FakeAppSpec[] = [book()]) {
  const desk = new FakeDesktop({ apps });
  const model = new ScriptedModel({ turns });
  const engine = new Engine({ driver: desk, model, journal: new Journal(new MemoryJournalStore()), approver: new Yes(), os: 'mac' });
  const res = await engine.run('Open every page of the book, one after the other.', { ...FAST, ...o });
  return { res, model, desk };
}

const HEAD = 'What you have done in this task so far';

describe('a long task: the model keeps track of what it did', () => {
  it('is told every step it took once the turns that showed them are gone', async () => {
    const { model, res } = await run(pages(14));
    expect(res.steps).toBe(14);
    // The thirteenth turn: the first two presses are no longer among the turns sent.
    const req = model.requests[12]!;
    const earlier = req.messages.slice(0, -1).flatMap((m) => m.content.map((c) => ('text' in c ? c.text : ''))).join('\n');
    expect(earlier).not.toContain('"name":"Page 1"}');
    const now = newest(req);
    expect(now).toContain(HEAD);
    for (let i = 1; i <= 12; i++) expect(now).toContain(`Clicked "Page ${i}"`);
    expect(now).not.toContain('Clicked "Page 13"');
    // In order, and before the screen it is to act on.
    expect(now.indexOf('Clicked "Page 1"')).toBeLessThan(now.indexOf('Clicked "Page 12"'));
    expect(now.indexOf(HEAD)).toBeLessThan(now.indexOf('<screen>'));
  });

  it('says where each step led, so a way through pages reads as a way', async () => {
    const { model } = await run(pages(14));
    const now = newest(model.requests[12]!);
    const list = now.slice(now.indexOf(HEAD), now.indexOf('<screen>'));
    expect(list).toContain('"Page 1 of the book"');
    expect(list).toContain('"Page 12 of the book"');
    expect(list.indexOf('Clicked "Page 3"')).toBeLessThan(list.indexOf('"Page 3 of the book"'));
    expect(list.indexOf('"Page 3 of the book"')).toBeLessThan(list.indexOf('Clicked "Page 4"'));
    // It tells the model to go on, not to begin again.
    expect(list).toMatch(/do not begin the task again/i);
  });

  it('adds nothing while every turn is still in front of the model', async () => {
    const { model } = await run(pages(14));
    for (const req of model.requests.slice(0, 10)) expect(told(req)).not.toContain(HEAD);
  });

  it('adds nothing to a short task', async () => {
    const { model, res } = await run(pages(4));
    expect(res.steps).toBe(4);
    for (const req of model.requests) expect(told(req)).not.toContain(HEAD);
  });

  it('counts a step done several times in a row once, with how often', async () => {
    const again: ScriptStep[] = [
      ...pages(11).slice(0, 11),
      { actions: [{ do: 'scroll', direction: 'down' }] }, { actions: [{ do: 'scroll', direction: 'down' }] }, { actions: [{ do: 'scroll', direction: 'down' }] },
      ...Array.from({ length: 10 }, (_, i) => (req: TurnRequest) => ({ actions: [{ do: 'click' as const, ref: seen(req, `Page ${i + 1}`), name: `Page ${i + 1}` }] })),
      { actions: [{ do: 'done', summary: 'Read them.', evidence: [] }] },
    ];
    const { model } = await run(again);
    const now = newest(model.requests.at(-1)!);
    const list = now.slice(now.indexOf(HEAD), now.indexOf('<screen>'));
    expect(list).toMatch(/Scrolled down \(3 times\)/);
    expect(list.match(/Scrolled down/g)).toHaveLength(1);
  });

  it('keeps the list short on a very long task, and says what it left out', async () => {
    const many: ScriptStep[] = [...Array.from({ length: 90 }, (_, i) => (req: TurnRequest) => ({ actions: [{ do: 'click' as const, ref: seen(req, `Page ${(i % 16) + 1}`), name: `Page ${(i % 16) + 1}` }] })), { actions: [{ do: 'done', summary: 'Read them.', evidence: [] }] }];
    const { model, res } = await run(many, { maxSteps: 120, maxTurns: 150 });
    expect(res.steps).toBe(90);
    const now = newest(model.requests.at(-1)!);
    const list = now.slice(now.indexOf(HEAD), now.indexOf('<screen>'));
    expect(list.split('\n').length).toBeLessThan(140);
    expect(list).toMatch(/earlier steps are left out/);
    // The newest steps are the ones kept.
    expect(list).toContain('Clicked "Page 10"');
  });

  it('never names a window of an app Bungee does not look inside', async () => {
    const vault = book('test.track.vault', 'Vault');
    const { model } = await run(pages(14), { extraExcludedApps: [{ name: 'Vault', ids: ['test.track.vault'], why: 'a test' }] }, [vault, book()]);
    for (const req of model.requests) expect(told(req)).not.toContain('of the book"\n   then in front: Vault');
    expect(told(model.requests.at(-1))).not.toMatch(/then in front: Vault/);
  });

  it('can be switched off', async () => {
    const { model } = await run(pages(14), { flags: { 'keeps-track': false } });
    for (const req of model.requests) expect(told(req)).not.toContain(HEAD);
  });
});
