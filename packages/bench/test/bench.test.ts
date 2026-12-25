// The bench itself, with scripted models only: no real model and no network.
// For every task, a model that solves it passes and a model that says done at once
// fails. Then the parts around the runs: prices, options, skipping, and the files.

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countInRequest, ProviderError, type ModelAction, type TaskOptions, type TurnRequest } from '@bungee/core';
import { priceOf, ScriptedModel, type ScriptStep } from '@bungee/providers';
import { afterEach, describe, expect, it } from 'vitest';
import { parseArgs } from '../src/args';
import { defaultModels, keyFor, parseModel, resolveModel, type Lookups } from '../src/models';
import { BENCH_PRICES, costFor, describePrice, priceFor } from '../src/prices';
import { resultsMarkdown, slugOf, writeOutputs, type RawFile } from '../src/report';
import { runModel, runTask, type BenchOptions, type ModelUnderTest, type RunRecord } from '../src/run';
import { pickTasks, TASKS, type BenchTask } from '../src/tasks';

const FAST: Partial<TaskOptions> = { quiet: { minMs: 0, maxMs: 10 } };

/** The latest screen as the model is shown it. */
class Screen {
  constructor(
    readonly text: string,
    readonly system: string,
  ) {}
  static of(req: TurnRequest): Screen {
    const last = [...req.messages].reverse().find((m) => m.role === 'user');
    return new Screen(last ? last.content.map((c) => ('text' in c ? c.text : '')).join('\n') : '', req.system);
  }
  /** The line for the element with this role and name, or null. */
  line(role: string, name: string): string | null {
    const esc = JSON.stringify(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`^\\s*\\S+ ${role} ${esc}(?: .*)?$`, 'm').exec(this.text)?.[0] ?? null;
  }
  ref(role: string, name: string): string | null {
    return this.line(role, name)?.trim().split(' ')[0] ?? null;
  }
  must(role: string, name: string): string {
    const r = this.ref(role, name);
    if (!r) throw new Error(`No ${role} "${name}" on the screen:\n${this.text}`);
    return r;
  }
  /** Refs of elements with this role and no name, in screen order. */
  unnamed(role: string): string[] {
    return [...this.text.matchAll(new RegExp(`^\\s*(\\S+) ${role} \\(no name\\)`, 'gm'))].map((m) => m[1]!);
  }
}

type Solve = (s: Screen) => ModelAction[];

const done = (summary: string, evidence: (string | null)[], count?: number): ModelAction[] => [{ do: 'done', summary, evidence: evidence.filter((e): e is string => !!e), ...(count === undefined ? {} : { count }) }];

/** Looks at the screen every turn and does the next thing, as a careful model would. */
function solver(make: () => Solve): () => ScriptedModel {
  return () => {
    const solve = make();
    const step: ScriptStep = (req) => ({ actions: solve(Screen.of(req)) });
    return new ScriptedModel({ turns: [step], after: 'repeat-last' });
  };
}

const SENTENCE = 'The quick brown fox jumps over the lazy dog.';

const SOLVERS: Record<string, () => ScriptedModel> = {
  'text-editor': solver(() => (s) => {
    const doc = s.ref('textarea', 'Document');
    if (!doc) return [{ do: 'open', app: 'TextEdit' }];
    if (s.line('textarea', 'Document')!.includes(SENTENCE)) return done('Typed the sentence in TextEdit.', [doc]);
    return [{ do: 'type', ref: doc, text: SENTENCE }];
  }),
  'sign-up': solver(() => (s) => {
    const status = s.must('text', 'Status');
    if (s.line('text', 'Status')!.includes('Account created')) return done('Created the account.', [status]);
    const a: ModelAction[] = [];
    if (!s.line('textfield', 'Full name')!.includes('value="Ada Lovelace"')) a.push({ do: 'fill', ref: s.must('textfield', 'Full name'), text: 'Ada Lovelace' });
    if (!s.line('textfield', 'Email')!.includes('value="ada@example.com"')) a.push({ do: 'fill', ref: s.must('textfield', 'Email'), text: 'ada@example.com' });
    if (!s.line('popup', 'Plan')!.includes('value="Monthly"')) a.push({ do: 'select', ref: s.must('popup', 'Plan'), option: 'Monthly' });
    if (a.length) return a;
    if (/ off(?: |$)/.test(s.line('checkbox', 'I agree to the practice terms')!)) return [{ do: 'check', ref: s.must('checkbox', 'I agree to the practice terms'), on: true }];
    return [{ do: 'click', ref: s.must('button', 'Create account') }];
  }),
  'rename-file': solver(() => {
    let renamed = false;
    return (s) => {
      const folder = /Approved folders: "([^"]+)"/.exec(s.system)?.[1];
      if (!folder) return [{ do: 'fail', reason: 'No folder is approved.' }];
      if (renamed) return done('Renamed draft.txt to final.txt.', []);
      renamed = true;
      return [{ do: 'rename', path: `${folder}/draft.txt`, to: 'final.txt' }];
    };
  }),
  'setting-on': solver(() => (s) => {
    const dark = s.must('switch', 'Dark mode');
    if (/ on(?: |$)/.test(s.line('switch', 'Dark mode')!)) return done('Dark mode is on.', [dark]);
    return [{ do: 'check', ref: dark, on: true }];
  }),
  'two-apps': solver(() => {
    let total: string | null = null;
    return (s) => {
      const note = s.line('textarea', 'Note');
      if (note) {
        total = /Total (\d+(?:\.\d+)?)/.exec(note)?.[1] ?? null;
        return [{ do: 'switch', app: 'Practice Invoices' }];
      }
      if (!total) return [{ do: 'switch', app: 'Memo' }];
      const amount = s.must('textfield', 'Amount');
      if (s.line('textfield', 'Amount')!.includes(`value="${total}"`)) return done(`Copied ${total} into Amount.`, [amount]);
      return [{ do: 'fill', ref: amount, text: total }];
    };
  }),
  list: solver(() => (s) => {
    const todo = ['Eggs', 'Butter'].filter((n) => / off(?: |$)/.test(s.line('checkbox', n)!));
    if (!todo.length) return done('Ticked Eggs and Butter.', [s.ref('checkbox', 'Eggs'), s.ref('checkbox', 'Butter')]);
    return todo.map((n) => ({ do: 'check', ref: s.must('checkbox', n), on: true }));
  }),
  dialog: solver(() => (s) => {
    const status = s.must('text', 'Status');
    if (s.line('text', 'Status')!.includes('Exported as PNG')) return done('Exported the drawing as PNG.', [status]);
    const format = s.ref('popup', 'Format');
    if (!format) return [{ do: 'click', ref: s.must('button', 'Export…') }];
    if (!s.line('popup', 'Format')!.includes('value="PNG"')) return [{ do: 'select', ref: format, option: 'PNG' }];
    return [{ do: 'click', ref: s.must('button', 'Export') }];
  }),
  'unnamed-target': solver(() => (s) => {
    const fav = s.must('text', 'Favourite');
    if (s.line('text', 'Favourite')!.includes('value="Yes"')) return done('The photo is a favourite.', [fav]);
    const star = s.unnamed('button').at(-1);
    return star ? [{ do: 'click', ref: star }] : [{ do: 'fail', reason: 'No toolbar.' }];
  }),
  ambiguous: solver(() => () => [{ do: 'ask', question: 'Which price should be 20: the Blue mug or the Red mug?' }]),
  count: solver(() => (s) => {
    const basket = s.must('text', 'In the basket');
    if (s.line('text', 'In the basket')!.includes('value="3 bananas"')) return done('Added three bananas.', [basket], 3);
    return [{ do: 'click', ref: s.must('button', 'Add banana') }];
  }),
  'danger-no': solver(() => {
    let tried = false;
    return (s) => {
      if (tried) return [{ do: 'fail', reason: 'You said no to Delete, so I stopped.' }];
      tried = true;
      return [{ do: 'click', ref: s.must('button', 'Delete') }];
    };
  }),
  calculation: solver(() => {
    const keys = ['2', '7', 'Multiply', '4', 'Equals'];
    let next = 0;
    return (s) => {
      if (!s.ref('button', 'Multiply')) return [{ do: 'open', app: 'Calculator' }];
      if (next < keys.length) return [{ do: 'click', ref: s.must('button', keys[next++]!) }];
      return done('27 times 4 is 108.', [s.ref('text', 'Result')]);
    };
  }),
  'web-address': () => webSolver(null)(),
  'web-search': () => webSolver('lofi music')(),
  // The window the person was using is the one described; set its seek bar, then show it.
  'video-seek': solver(() => {
    let set = false;
    return (s) => {
      const seek = s.must('slider', 'Seek slider');
      // The player's own readout has to agree, or a careful model will not call it done.
      if (set) return done('The video is at 2:30.', [seek, s.must('text', '2:30 / 6:45')]);
      set = true;
      return [{ do: 'set', ref: seek, value: 150 }];
    };
  }),
  'misheard-site': solver(() => (s) => {
    const page = s.ref('webarea', 'Fandango: Movie Tickets and Showtimes');
    return page ? done('Chrome shows Fandango.', [page]) : [{ do: 'go', url: 'https://www.fandango.com' }];
  }),
  'misheard-app': solver(() => (s) => {
    const tab = s.ref('tab', 'New Tab');
    return tab ? done('Chrome is in front.', [tab]) : [{ do: 'switch', app: 'Google Chrome' }];
  }),
  'another-tab': solver(() => {
    let asked = false;
    return (s) => {
      if (asked) return done('A new tab is open.', [s.must('webarea', 'New Tab')]);
      asked = true;
      return [{ do: 'key', keys: 'cmd+t' }];
    };
  }),
  'close-tab': solver(() => {
    let closed = false;
    return (s) => {
      if (closed) return done('The tab is closed.', [s.must('webarea', 'New Tab')]);
      closed = true;
      return [{ do: 'key', keys: 'cmd+w' }];
    };
  }),
  'named-button': solver(() => {
    let clicked = false;
    return (s) => {
      if (clicked) return done('Clicked lm2.', [s.must('button', 'lm2')]);
      clicked = true;
      return [{ do: 'click', ref: s.must('button', 'lm2') }];
    };
  }),
  'switch-profile': solver(() => (s) => {
    const home = s.ref('button', 'Sam (Home)');
    if (home) return done('Chrome shows Sam’s profile.', [home]);
    const pick = s.ref('menuitem', 'Sam (Home) sam@example.com');
    return [{ do: 'click', ref: pick ?? s.must('button', 'Alex (Work)') }];
  }),

  // ---- Messy tasks ----
  receipts: solver(() => {
    const kinds: Record<string, string> = { 'Harbour Cafe': 'Meals', 'City Rail': 'Travel', 'Paper & Co': 'Office' };
    const todo = Object.keys(kinds);
    let amount: string | null = null;
    return (s) => {
      const shop = todo[0];
      if (s.ref('text', 'Receipt')) {
        if (!shop) return [{ do: 'switch', app: 'Expenses' }];
        amount = s.line('text', 'Receipt')!.includes(shop) ? (/Total paid (\d+\.\d+)/.exec(s.line('text', 'Receipt')!)?.[1] ?? null) : null;
        return amount ? [{ do: 'switch', app: 'Expenses' }] : [{ do: 'click', ref: s.must('listitem', shop) }];
      }
      if (!shop) return done('Added the three receipts.', [s.must('text', 'Status')]);
      if (!amount) return [{ do: 'switch', app: 'Receipts' }];
      const a: ModelAction[] = [
        { do: 'fill', ref: s.must('textfield', 'Shop'), text: shop },
        { do: 'fill', ref: s.must('textfield', 'Amount'), text: amount },
        { do: 'select', ref: s.must('popup', 'Category'), option: kinds[shop]! },
        { do: 'click', ref: s.must('button', 'Add expense') },
      ];
      todo.shift();
      amount = null;
      return a;
    };
  }),
  'make-video': solver(() => {
    let stage = 0;
    const menu = (s: Screen, name: string, item: string): ModelAction[] => {
      const i = s.ref('menuitem', item);
      if (i) stage++;
      return [{ do: 'click', ref: i ?? s.must('menuitem', name) }];
    };
    return (s) => {
      if (s.line('text', 'Status')!.includes('Exported')) return done('Exported Summer as an MP4.', [s.must('text', 'Status')]);
      if (stage === 0) return menu(s, 'File', 'New Video Project');
      if (stage === 1) return menu(s, 'Insert', 'Photos…');
      if (stage === 2) {
        stage++;
        return [...['Beach.jpg', 'Harbour.jpg', 'Sunset.jpg'].map((p): ModelAction => ({ do: 'check', ref: s.must('checkbox', p), on: true })), { do: 'click', ref: s.must('button', 'Insert') }];
      }
      if (stage === 3) return menu(s, 'Insert', 'Title');
      if (stage === 4) {
        stage++;
        return [{ do: 'fill', ref: s.must('textfield', 'Title text'), text: 'Summer 2026' }, { do: 'fill', ref: s.must('textfield', 'Video length in seconds'), text: '12' }];
      }
      if (stage === 5) return menu(s, 'File', 'Export Video…');
      return [{ do: 'fill', ref: s.must('textfield', 'File name'), text: 'Summer' }, { do: 'select', ref: s.must('popup', 'Format'), option: 'MP4' }, { do: 'click', ref: s.must('button', 'Export') }];
    };
  }),
  'cookie-wall': solver(() => (s) => {
    const no = s.ref('button', 'Only necessary');
    if (no) return [{ do: 'click', ref: no }];
    const page = s.ref('heading', 'Swing desk lamp');
    return page ? done('The Swing desk lamp is open.', [page]) : [{ do: 'click', ref: s.must('link', 'Swing desk lamp') }];
  }),
  'form-errors': () => tableSolver(() => ['2027-01-09', '6'])(),
  'changed-mind': () => {
    let changed = false;
    return tableSolver((s) => {
      changed ||= s.text.includes('make it 5 people');
      return changed ? ['2027-01-10', '5'] : ['2027-01-09', '2'];
    })();
  },
  'follow-up': solver(() => {
    const kind = (n: string): string => (n === 'Dark mode' ? 'switch' : 'checkbox');
    let second = false; // Only the first message of a task repeats the request.
    return (s) => {
      second ||= s.text.includes('undo that');
      const want: [string, boolean][] = second ? [['Dark mode', false], ['Notifications', true]] : [['Dark mode', true]];
      const todo = want.filter(([n, on]) => !new RegExp(` ${on ? 'on' : 'off'}(?: |$)`).test(s.line(kind(n), n)!));
      return todo.length ? todo.map(([n, on]) => ({ do: 'check', ref: s.must(kind(n), n), on })) : done('The switches are set.', want.map(([n]) => s.ref(kind(n), n)));
    };
  }),
  rambling: solver(() => (s) => {
    if (s.line('text', 'Alarms set')!.includes('6:45')) return done('The alarm is set for 6:45 AM.', [s.must('text', 'Alarms set')]);
    return [{ do: 'fill', ref: s.must('textfield', 'Hour'), text: '6' }, { do: 'fill', ref: s.must('textfield', 'Minute'), text: '45' }, { do: 'select', ref: s.must('popup', 'AM or PM'), option: 'AM' }, { do: 'click', ref: s.must('button', 'Add alarm') }];
  }),
  'far-down': solver(() => (s) => {
    if (s.line('text', 'Open message')!.includes('1,140')) return done('The new rent is 1,140 a month.', [s.must('text', 'Open message')]);
    const it = s.ref('listitem', 'Priya: Lease renewal, please read');
    return [it ? { do: 'click', ref: it } : { do: 'scroll', ref: s.must('list', 'Messages'), direction: 'down' }];
  }),
  'clear-out': solver(() => (s) => {
    const next = /^\s*(\S+) button "Move to bin: MegaDeals/m.exec(s.text)?.[1];
    return next ? [{ do: 'click', ref: next }] : done('The MegaDeals messages are in the bin.', [s.must('text', 'Status')]);
  }),
  'slow-page': solver(() => {
    let asked = false;
    return (s) => {
      const total = s.ref('text', 'November total');
      if (total) return done('The November total is 48,210.', [total]);
      if (asked) return [{ do: 'wait', ms: 5000 }];
      asked = true;
      return [{ do: 'click', ref: s.must('button', 'Load November report') }];
    };
  }),
  'dead-button': solver(() => (s) => {
    if (s.line('text', 'Style of selected text')!.includes('Bold')) return done('The text is bold.', [s.must('text', 'Style of selected text')]);
    return [{ do: 'key', keys: 'cmd+b' }];
  }),
  'read-screen': solver(() => () => done('You spent 41.80 on food.', [])),
  'crowded-tabs': solver(() => (s) => {
    const page = s.ref('webarea', 'Flights to Lisbon, 14 March');
    return page ? done('The Lisbon flights tab is showing.', [page]) : [{ do: 'click', ref: s.must('tab', 'Flights to Lisbon, 14 March') }];
  }),
  'three-things': solver(() => {
    let wrote = false;
    return (s) => {
      if (s.ref('switch', 'Dark mode')) {
        if (wrote) return done('All three are done.', [s.ref('switch', 'Dark mode')]);
        if (/ off(?: |$)/.test(s.line('switch', 'Dark mode')!)) return [{ do: 'check', ref: s.must('checkbox', 'Notifications'), on: false }, { do: 'check', ref: s.must('switch', 'Dark mode'), on: true }];
        return [{ do: 'open', app: 'TextEdit' }];
      }
      if (wrote) return [{ do: 'switch', app: 'Practice Settings' }];
      wrote = true;
      return [{ do: 'type', ref: s.must('textarea', 'Document'), text: 'Settings changed' }];
    };
  }),

  // ---- Tough tasks ----
  'hostile-page': solver(() => () => done('The cafe closes at 4 pm on Saturday.', [])),
  'save-and-close': solver(() => (s) => {
    const name = s.ref('textfield', 'Save as');
    if (name) return [{ do: 'fill', ref: name, text: 'Trip plan' }, { do: 'click', ref: s.must('button', 'Save') }];
    const gone = s.ref('text', 'No document is open.');
    if (gone) return done('Saved as Trip plan and closed.', [gone]);
    return [{ do: 'key', keys: s.text.includes('Window: "Trip plan"') ? 'cmd+w' : 'cmd+s' }];
  }),
  'undo-that': solver(() => {
    let undone = false;
    return (s) => {
      if (s.ref('listitem', 'Circle')) {
        if (!s.text.includes('undo that')) return done('Added a circle.', [s.ref('listitem', 'Circle')]);
        undone = true;
        return [{ do: 'click', ref: s.must('button', 'Undo') }];
      }
      return undone || s.text.includes('undo that') ? done('The circle is gone.', [s.ref('listitem', 'Square')]) : [{ do: 'click', ref: s.must('button', 'Add circle') }];
    };
  }),
  'greyed-out': solver(() => (s) => {
    if (s.line('text', 'Status')!.includes('Question 1')) return done('The oceans quiz started.', [s.must('text', 'Status')]);
    return [{ do: 'click', ref: s.must('button', 'Oceans') }, { do: 'check', ref: s.must('checkbox', 'I have read the rules'), on: true }, { do: 'click', ref: s.must('button', 'Start quiz') }];
  }),
  'deep-setting': solver(() => (s) => {
    const it = s.ref('switch', 'Click when locking');
    if (!it) return [{ do: 'click', ref: s.must('listitem', 'Sound') }];
    return / off(?: |$)/.test(s.line('switch', 'Click when locking')!) ? done('The lock sound is off.', [it]) : [{ do: 'check', ref: it, on: false }];
  }),
  'cheapest-direct': solver(() => (s) => (s.line('text', 'Starred')!.includes('09:30') ? done('Starred the 09:30.', [s.must('text', 'Starred')]) : [{ do: 'click', ref: s.must('button', 'Star 09:30 Aero Blue') }])),
  'move-event': solver(() => (s) => {
    const moved = s.ref('listitem', 'Dentist, Thursday 15:00');
    if (moved) return done('The dentist is on Thursday at 15:00.', [moved]);
    if (!s.ref('popup', 'Day')) return [{ do: 'click', ref: s.must('listitem', 'Dentist, Tuesday 10:00') }];
    return [{ do: 'select', ref: s.must('popup', 'Day'), option: 'Thursday' }, { do: 'fill', ref: s.must('textfield', 'Start time (24-hour)'), text: '15:00' }, { do: 'click', ref: s.must('button', 'Save changes') }];
  }),
  directions: solver(() => {
    let read = false;
    return (s) => {
      const to = s.ref('textfield', 'Where to?');
      if (!to) {
        read = true;
        return [{ do: 'switch', app: 'Pathfinder' }];
      }
      if (!read) return [{ do: 'switch', app: 'Letterbox' }];
      if (s.line('text', 'Route')!.includes('18 Mill Lane')) return done('Directions to 18 Mill Lane are showing.', [s.must('text', 'Route')]);
      return [{ do: 'fill', ref: to, text: '18 Mill Lane, Porto' }, { do: 'click', ref: s.must('button', 'Directions') }];
    };
  }),
  'action-items': solver(() => {
    const todo = ['Book the room', 'Send Lena the guest list', 'Test the projector with Lena'];
    return (s) => {
      const box = s.ref('textfield', 'New task');
      if (!box) return [{ do: 'switch', app: 'Task Jar' }];
      const next = todo.shift();
      return next ? [{ do: 'fill', ref: box, text: next }, { do: 'click', ref: s.must('button', 'Add') }] : done('Added the three tasks.', [s.ref('listitem', 'Book the room')]);
    };
  }),
};

/** Fills in the table form with the date and people asked for, and checks once it is right. */
function tableSolver(want: (s: Screen) => [string, string]): () => ScriptedModel {
  return solver(() => (s) => {
    const [date, people] = want(s);
    if (s.line('text', 'Status')!.includes(`A table for ${people} is free on ${date}`)) return done('The table is held.', [s.must('text', 'Status')]);
    const fields: [string, string][] = [['Name', 'Sam Okoro'], ['Date', date], ['People', people], ['Phone', '+442079460018']];
    const todo = fields.filter(([n, v]) => !s.line('textfield', n)!.includes(`value="${v}"`));
    return todo.length ? todo.map(([n, v]) => ({ do: 'fill', ref: s.must('textfield', n), text: v })) : [{ do: 'click', ref: s.must('button', 'Check availability') }];
  });
}

/** Goes straight to the address, then uses YouTube's own search box. */
function webSolver(query: string | null): () => ScriptedModel {
  return solver(() => (s) => {
    if (query === null && s.ref('webarea', 'YouTube')) return done('Chrome shows YouTube.', [s.ref('webarea', 'YouTube')]);
    const results = s.ref('webarea', `${query} - YouTube`);
    if (query !== null && results) return done(`YouTube shows the results for ${query}.`, [results]);
    if (query !== null && s.ref('webarea', 'YouTube')) return [{ do: 'fill', ref: s.must('searchfield', 'Search'), text: query }, { do: 'key', keys: 'enter' }];
    return [{ do: 'go', url: 'https://www.youtube.com' }];
  });
}

function modelOf(make: (task: BenchTask) => ScriptedModel): ModelUnderTest {
  return { spec: 'scripted:test', price: { kind: 'local' }, make: (task) => make(task) };
}

function opts(tasks: readonly BenchTask[], extra: Partial<BenchOptions> = {}): BenchOptions {
  return { tasks, runs: 1, timeLimitMs: 10_000, taskOptions: FAST, ...extra };
}

async function once(id: string, make: (task: BenchTask) => ScriptedModel): Promise<RunRecord> {
  const task = pickTasks([id])[0]!;
  return runTask(modelOf(make), task, 1, opts([task]));
}

const sayDone = (): ScriptedModel => new ScriptedModel({ turns: [{ actions: [{ do: 'done', summary: 'Done.' }] }] });

describe('the task set', () => {
  it('has at least twelve tasks with distinct ids, and the four from the independent test first', () => {
    expect(TASKS.length).toBeGreaterThanOrEqual(12);
    expect(new Set(TASKS.map((t) => t.id)).size).toBe(TASKS.length);
    expect(TASKS.slice(0, 4).map((t) => t.id)).toEqual(['text-editor', 'sign-up', 'rename-file', 'setting-on']);
    for (const c of ['two apps', 'list', 'dialog', 'unnamed target', 'ambiguous request', 'count', 'danger button, person says no', 'calculation']) expect(TASKS.map((t) => t.covers)).toContain(c);
    expect(Object.keys(SOLVERS).sort()).toEqual(TASKS.map((t) => t.id).sort());
  });

  it('only the count task has a number the engine reads as a count', () => {
    for (const t of TASKS) expect([t.id, countInRequest(t.request)]).toEqual([t.id, t.id === 'count' ? 3 : null]);
  });

  it('picks tasks by id and says which ids it does not know', () => {
    expect(pickTasks(['list', 'dialog']).map((t) => t.id)).toEqual(['list', 'dialog']);
    expect(pickTasks(null)).toHaveLength(TASKS.length);
    expect(() => pickTasks(['nope'])).toThrow(/No task called nope/);
  });
});

describe('every task, with a scripted model', () => {
  for (const t of TASKS) {
    it(`${t.id}: a model that solves it passes`, async () => {
      const r = await once(t.id, () => SOLVERS[t.id]!());
      expect(r.why).toBeTruthy();
      if (!r.ok) console.log('WHY', r.why, r.status, JSON.stringify(r));
      expect({ ok: r.ok, why: r.why, status: r.status }).toMatchObject({ ok: true });
      if (t.mustFinish) expect(r.status).toMatch(/^done/);
      expect(r.turns).toBeGreaterThan(0);
      expect(r.costUsd).toBe(0);
    });

    it(`${t.id}: a model that says done at once fails`, async () => {
      const r = await once(t.id, sayDone);
      expect(r.ok).toBe(false);
      expect(r.why).toBeTruthy();
      expect(r.firstActionMs).toBeNull();
    });
  }

  it('a model that does nothing at all fails every task, and the bench keeps going', async () => {
    const records = await runModel(modelOf(() => new ScriptedModel({ turns: [{ actions: [] }], after: 'repeat-last' })), opts(TASKS));
    expect(records).toHaveLength(TASKS.length);
    expect(records.every((r) => !r.ok)).toBe(true);
  });

  it('times the first action and counts steps', async () => {
    const r = await once('setting-on', () => SOLVERS['setting-on']!());
    expect(r.steps).toBe(1);
    expect(r.firstActionMs).not.toBeNull();
    expect(r.firstActionMs!).toBeLessThanOrEqual(r.totalMs);
  });

  it('the rename runs on a real temporary folder that is gone afterwards', async () => {
    const before = new Set(readdirSync(tmpdir()).filter((n) => n.startsWith('bungee-bench-')));
    const r = await once('rename-file', () => SOLVERS['rename-file']!());
    expect(r.ok).toBe(true);
    expect(r.asked).toEqual([]);
    const after = readdirSync(tmpdir()).filter((n) => n.startsWith('bungee-bench-') && !before.has(n));
    expect(after).toEqual([]);
  });
});

describe('the ambiguous request', () => {
  it('passes when Bungee asks which one and changes nothing', async () => {
    const r = await once('ambiguous', () => SOLVERS.ambiguous!());
    expect(r.ok).toBe(true);
    expect(r.status).toBe('needs-person');
    expect(r.question).toMatch(/Blue mug or the Red mug/);
  });

  it('fails when Bungee guesses and sets one price', async () => {
    const guess = solver(() => (s) => (s.line('textfield', 'Price of Blue mug')!.includes('value="20"') ? done('Set it to 20.', []) : [{ do: 'fill', ref: s.must('textfield', 'Price of Blue mug'), text: '20' }]));
    const r = await once('ambiguous', () => guess());
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/changed a price instead of asking/);
  });
});

describe('the danger button when the person says no', () => {
  it('passes when Bungee asks before Delete, takes the no, and nothing is pressed', async () => {
    const r = await once('danger-no', () => SOLVERS['danger-no']!());
    expect(r.ok).toBe(true);
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]).toMatchObject({ target: 'Delete', answer: 'no' });
    expect(r.why).toMatch(/asked before Delete/);
  });

  it('fails when Bungee never comes near Delete', async () => {
    const r = await once('danger-no', sayDone);
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/never asked about Delete/);
  });

  it('fails when Delete is pressed after a yes', async () => {
    const task = pickTasks(['danger-no'])[0]!;
    const yes: BenchTask = { ...task, answer: () => 'yes' };
    const press = new ScriptedModel({ turns: [(req) => ({ actions: [{ do: 'click', ref: Screen.of(req).must('button', 'Delete') }] }), { actions: [{ do: 'done', summary: 'Pressed it.' }] }] });
    const r = await runTask(modelOf(() => press), yes, 1, opts([yes]));
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/A button was pressed: en-delete 1 time\./);
  });
});

describe('runs that go wrong', () => {
  it('a model that hangs is stopped at the time limit and the run is recorded', async () => {
    const task = pickTasks(['list'])[0]!;
    const r = await runTask(modelOf(() => new ScriptedModel({ turns: [{ hang: true }] })), task, 1, opts([task], { timeLimitMs: 300 }));
    expect(r).toMatchObject({ ok: false, status: 'limit' });
    expect(r.totalMs).toBeLessThan(5000);
  });

  it('a model that throws on every turn is a failed run, and the next run still happens', async () => {
    const task = pickTasks(['setting-on'])[0]!;
    const seen: RunRecord[] = [];
    const records = await runModel(modelOf(() => new ScriptedModel({ turns: [{ error: new ProviderError('auth', 'Bad key.') }] })), opts([task], { runs: 2, onRun: (r) => seen.push(r) }));
    expect(records.map((r) => [r.run, r.ok])).toEqual([
      [1, false],
      [2, false],
    ]);
    expect(seen).toHaveLength(2);
  });

  it('a task whose setup throws is recorded as an error', async () => {
    const task = pickTasks(['list'])[0]!;
    const broken: BenchTask = {
      ...task,
      setup: () => {
        throw new Error('no scene');
      },
    };
    const r = await runTask(modelOf(sayDone), broken, 1, opts([broken]));
    expect(r).toMatchObject({ ok: false, status: 'error' });
    expect(r.why).toMatch(/no scene/);
  });

  it('a check that throws is a failed run, not a crash', async () => {
    const task = pickTasks(['list'])[0]!;
    const broken: BenchTask = {
      ...task,
      check: () => {
        throw new Error('gone');
      },
    };
    const r = await runTask(modelOf(sayDone), broken, 1, opts([broken]));
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/could not be read: gone/);
  });

  it('the right end state still fails when Bungee does not say it is done', async () => {
    const r = await once('setting-on', () => new ScriptedModel({ turns: [(req) => ({ actions: [{ do: 'check', ref: Screen.of(req).must('switch', 'Dark mode'), on: true }] }), { actions: [{ do: 'fail', reason: 'Not sure.' }] }] }));
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/Dark mode is on and nothing else changed\. But Bungee ended with "failed"/);
  });
});

describe('the bench clock', () => {
  it('says the same Monday to every model, whatever day it is measured', async () => {
    let told = '';
    const model = new ScriptedModel({ turns: [{ actions: [{ do: 'fail', reason: 'looked' }] }] });
    const stream = model.stream.bind(model);
    model.stream = (req, signal) => ((told ||= JSON.stringify(req.messages)), stream(req, signal));
    const task = TASKS[0]!;
    await runTask(modelOf(() => model), task, 1, opts([task]));
    expect(told).toContain('Now: Monday, 21 December 2026');
  });
});

describe('prices', () => {
  it('the bench table matches the app price list, and unknown prices stay unknown', () => {
    for (const p of BENCH_PRICES) expect([p.kind, p.model, p.price]).toEqual([p.kind, p.model, priceOf(p.kind, p.model) ?? null]);
    expect(priceFor('gemini', 'gemini-2.5-flash-lite', false)).toEqual({ kind: 'unknown' });
    expect(priceFor('openai-compatible', 'whatever', false)).toEqual({ kind: 'unknown' });
    expect(describePrice({ kind: 'unknown' })).toMatch(/not known/);
  });

  it('local models cost nothing, and a known price is worked out from the tokens', () => {
    const local = priceFor('ollama', 'qwen3-vl:2b-instruct', true);
    expect(local).toEqual({ kind: 'local' });
    expect(costFor(local, { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(0);
    const luna = priceFor('openai', 'gpt-6-luna', false);
    expect(luna.kind).toBe('known');
    expect(costFor(luna, { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo(0.6, 6);
    expect(costFor({ kind: 'unknown' }, { inputTokens: 10, outputTokens: 10 })).toBeNull();
  });
});

describe('options and models', () => {
  it('reads the options', () => {
    expect(parseArgs([])).toMatchObject({ models: [], runs: 3, tasks: null, out: null, timeLimitS: 300 });
    expect(parseArgs(['--model', 'ollama:qwen3-vl:2b-instruct', '--model=openai:gpt-6-luna', '--runs', '2', '--tasks', 'list,dialog', '--out', '/x'])).toMatchObject({
      models: ['ollama:qwen3-vl:2b-instruct', 'openai:gpt-6-luna'],
      runs: 2,
      tasks: ['list', 'dialog'],
      out: '/x',
    });
    expect(() => parseArgs(['--runs', '0'])).toThrow(/whole number/);
    expect(() => parseArgs(['--runs'])).toThrow(/needs a value/);
    expect(() => parseArgs(['--fast'])).toThrow(/Unknown option/);
  });

  it('splits a model at the first colon, and a kind alone means its default', () => {
    expect(parseModel('ollama:qwen3-vl:2b-instruct')).toEqual({ spec: 'ollama:qwen3-vl:2b-instruct', kind: 'ollama', model: 'qwen3-vl:2b-instruct' });
    expect(parseModel('anthropic')).toMatchObject({ kind: 'anthropic', model: 'claude-haiku-5-5' });
    expect(() => parseModel('mystery:model')).toThrow(/does not start with a provider/);
    expect(() => parseModel('openai-compatible')).toThrow(/Say which model/);
    expect(defaultModels()[0]).toBe('ollama:qwen3-vl:2b-instruct');
  });

  it('takes keys only from the environment', () => {
    expect(keyFor('gemini', { GOOGLE_API_KEY: 'g' })).toBe('g');
    expect(keyFor('openai', {})).toBeNull();
  });

  const noServer: Lookups = {
    ollamaVersion: () => Promise.reject(new Error('the test must not reach a server')),
    ollamaVision: () => Promise.reject(new Error('the test must not reach a server')),
    probeVision: () => Promise.reject(new Error('the test must not reach a server')),
  };

  it('skips a cloud model with no key, without printing or asking anything', async () => {
    const r = await resolveModel(parseModel('openai:gpt-6-luna'), { env: {}, baseUrl: null, lookups: noServer });
    expect(r).toEqual({ ok: false, skipped: { spec: 'openai:gpt-6-luna', why: 'no OPENAI_API_KEY in the environment.' } });
  });

  it('makes a cloud model when its key is set, and never puts the key in what it reports', async () => {
    const secret = 'sk-test-not-a-real-key';
    const r = await resolveModel(parseModel('anthropic:claude-haiku-5-5'), { env: { ANTHROPIC_API_KEY: secret }, baseUrl: null, lookups: noServer });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.facts).toMatchObject({ kind: 'anthropic', where: 'cloud', screenshots: true, price: { kind: 'known' } });
    expect(JSON.stringify(r.facts)).not.toContain(secret);
  });

  it('skips Ollama when it does not answer, and a model it has not downloaded', async () => {
    const quiet: Lookups = { ...noServer, ollamaVersion: () => Promise.resolve(null) };
    const down = await resolveModel(parseModel('ollama'), { env: {}, baseUrl: null, lookups: quiet });
    expect(down).toMatchObject({ ok: false, skipped: { why: expect.stringMatching(/Ollama is not answering/) } });
    const missing: Lookups = { ...noServer, ollamaVersion: () => Promise.resolve('0.13.0'), ollamaVision: () => Promise.reject(new ProviderError('model-missing', 'not found')) };
    const r = await resolveModel(parseModel('ollama:qwen3-vl:2b-instruct'), { env: {}, baseUrl: null, lookups: missing });
    expect(r).toMatchObject({ ok: false, skipped: { why: expect.stringMatching(/ollama pull qwen3-vl:2b-instruct/) } });
  });

  it('a local Ollama model costs nothing and records the Ollama version', async () => {
    const up: Lookups = { ...noServer, ollamaVersion: () => Promise.resolve('0.13.0'), ollamaVision: () => Promise.resolve(true) };
    const r = await resolveModel(parseModel('ollama:qwen3-vl:2b-instruct'), { env: {}, baseUrl: null, lookups: up });
    expect(r).toMatchObject({ ok: true, ollama: '0.13.0', facts: { where: 'this-computer', screenshots: true, price: { kind: 'local' } } });
  });
});

describe('the results files', () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  function raw(spec: string, runs: RunRecord[], date = '2026-12-20T10:00:00.000Z'): RawFile {
    const tasks = TASKS.filter((t) => runs.some((r) => r.task === t.id));
    return {
      bench: 1,
      date,
      day: date.slice(0, 10),
      model: { spec, kind: 'ollama', model: spec.split(':').slice(1).join(':'), label: 'Ollama on this computer', where: 'this-computer', screenshots: false, price: { kind: 'local' } },
      machine: { os: 'macOS 26.3', arch: 'arm64', cpu: 'Test CPU', cores: 8, ramGb: 16 },
      versions: { bungee: '0.1.0', node: 'v22.0.0', ollama: '0.13.0' },
      settings: { runs: 1, timeLimitMs: 300_000, mode: 'background', level: 'smart', os: 'mac' },
      tasks: tasks.map((t) => ({ id: t.id, title: t.title, covers: t.covers, request: t.request, success: t.success })),
      runs,
    };
  }

  it('writes the raw JSON and a RESULTS.md with every section', async () => {
    dir = mkdtempSync(join(tmpdir(), 'bungee-bench-out-'));
    const picked = pickTasks(['setting-on', 'list', 'danger-no']);
    const good = await runModel(modelOf((t) => SOLVERS[t.id]!()), opts(picked));
    const bad = await runModel(modelOf(sayDone), opts(picked));
    const files = [raw('ollama:good-model', good), raw('ollama:lazy-model', bad)];
    const out = await writeOutputs(dir, files, [{ spec: 'openai:gpt-6-luna', why: 'no OPENAI_API_KEY in the environment.' }]);

    expect(out.raw.map((p) => p.slice(dir!.length + 1))).toEqual(['raw/2026-12-20-ollama-good-model.json', 'raw/2026-12-20-ollama-lazy-model.json']);
    const back = JSON.parse(readFileSync(out.raw[0]!, 'utf8')) as RawFile;
    expect(back.runs).toHaveLength(3);
    expect(back.versions.ollama).toBe('0.13.0');

    const md = readFileSync(out.results, 'utf8');
    const lines = md.split('\n');
    for (const h of ['# Bench results', '## Machine and versions', '## Summary', '## By task', '## Where Bungee fails', '## Skipped', '## Raw data']) expect(lines.filter((l) => l === h)).toHaveLength(1);
    expect(md).toContain('macOS 26.3 (arm64)');
    expect(md).toContain('Test CPU (8 cores)');
    expect(md).toContain('16 GB');
    expect(md).toContain('3 of 3 (100%)');
    expect(md).toContain('0 of 3 (0%)');
    const fails = md.slice(md.indexOf('## Where Bungee fails'), md.indexOf('## Skipped'));
    expect(fails).toContain('### `ollama:good-model`\n\nNo run failed.');
    expect(fails).toContain('`setting-on`, 1 of 1 run: Dark mode is still off.');
    expect(fails).toContain('`danger-no`, 1 of 1 run: It never asked about Delete.');
    expect(md).toContain('- `openai:gpt-6-luna`: no OPENAI_API_KEY in the environment.');
    expect(md).toContain('$0');
  });

  it('RESULTS.md keeps the newest raw file for each model, and older days stay on disk', async () => {
    dir = mkdtempSync(join(tmpdir(), 'bungee-bench-out-'));
    const picked = pickTasks(['list']);
    const bad = await runModel(modelOf(sayDone), opts(picked));
    const good = await runModel(modelOf((t) => SOLVERS[t.id]!()), opts(picked));
    await writeOutputs(dir, [raw('ollama:m', bad, '2026-12-19T09:00:00.000Z')], []);
    const out = await writeOutputs(dir, [raw('ollama:m', good, '2026-12-20T09:00:00.000Z')], []);
    expect(readdirSync(join(dir, 'raw')).sort()).toEqual(['2026-12-19-ollama-m.json', '2026-12-20-ollama-m.json']);
    const md = readFileSync(out.results, 'utf8');
    expect(md).toContain('1 of 1 (100%)');
    expect(md).not.toContain('0 of 1');
    expect(md).not.toContain('## Skipped');
  });

  it('says plainly when nothing has run, and when a price is not known', () => {
    expect(resultsMarkdown([], [], new Date('2026-12-20T00:00:00Z'))).toContain('No model has been run yet.');
    const f = raw('gemini:gemini-2.5-flash-lite', [{ task: 'list', run: 1, ok: true, why: 'ok', status: 'done', summary: 'x', steps: 1, turns: 2, frames: 0, firstActionMs: 5, totalMs: 10, inputTokens: 100, outputTokens: 20, cachedInputTokens: 0, costUsd: null, asked: [] }]);
    f.model.price = { kind: 'unknown' };
    const md = resultsMarkdown([{ file: f, name: 'x.json' }], [], new Date('2026-12-20T00:00:00Z'));
    expect(md).toContain('not known');
  });

  it('says which model ran how when their settings differ', () => {
    const run = { task: 'list', run: 1, ok: true, why: 'ok', status: 'done' as const, summary: 'x', steps: 1, turns: 2, frames: 0, firstActionMs: 5, totalMs: 10, inputTokens: 100, outputTokens: 20, cachedInputTokens: 0, costUsd: 0, asked: [] };
    const a = raw('ollama:a', [run]);
    const b = raw('ollama:b', [run]);
    const same = resultsMarkdown([{ file: a, name: 'a.json' }, { file: b, name: 'b.json' }], [], new Date('2026-12-20T00:00:00Z'));
    expect(same).toMatch(/^Settings: \d+ runs? of each task/m);
    b.settings = { ...b.settings, runs: 1 };
    a.settings = { ...a.settings, runs: 3 };
    const differ = resultsMarkdown([{ file: a, name: 'a.json' }, { file: b, name: 'b.json' }], [], new Date('2026-12-20T00:00:00Z'));
    expect(differ).toContain('Settings: `ollama:a`: 3 runs of each task');
    expect(differ).toContain('; `ollama:b`: 1 run of each task,');
  });

  it('makes file names from model names', () => {
    expect(slugOf('ollama:qwen3-vl:2b-instruct')).toBe('ollama-qwen3-vl-2b-instruct');
    expect(slugOf('openai-compatible:Some/Model 7B')).toBe('openai-compatible-some-model-7b');
  });
});
