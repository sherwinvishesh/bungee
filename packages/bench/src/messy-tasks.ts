// Messy tasks: what people really ask for, in the way they really ask. Long jobs across
// apps, changed minds, follow-ups, rambling speech, and screens that get in the way.

import { FakeDesktop, scenes } from '@bungee/driver';
import {
  ALARM_APP, alarmApp, CLEANUP, cleanupApp, CROWDED_APP, crowdedApp, expensesApp, FOOD_TOTAL, LAMPS_APP, lampShop, LEASE_AT, LETTERS_APP, lettersApp, RECEIPTS, receiptsApp, REPORT_APP, slowReport, statementApp, tableApp, videoEditorApp, WRITER_APP, writerApp,
} from './messy-scenes';
import type { BenchTask, Judgement, Stage } from './tasks';

const pass = (why: string): Judgement => ({ ok: true, why });
const fail = (why: string): Judgement => ({ ok: false, why });
const no = (): 'no' => 'no';
const NOTHING = 'Says no to anything. Nothing here needs asking, and asking fails the run.';

/** Being asked about something harmless is a failure of its own. */
const unasked = (asked: readonly { described: string }[], j: Judgement): Judgement => (j.ok && asked.length ? fail(`It worked, but Bungee asked first: ${asked[0]!.described}`) : j);

/** What the scene recorded, kept beside its stage. */
const notes = new WeakMap<Stage, unknown>();
function staged<T>(desk: FakeDesktop, record: T): Stage {
  const stage: Stage = { desk };
  notes.set(stage, record);
  return stage;
}
const record = <T>(stage: Stage): T => notes.get(stage) as T;

const TOGGLES = 'app.bungee.playground.toggles';
const TEXTEDIT = 'com.apple.TextEdit';

const receipts: BenchTask = {
  id: 'receipts',
  title: 'Copy three receipts into a form',
  covers: 'long job, two apps',
  request: 'Put all my December receipts into Expenses, each in the right category.',
  success: 'Expenses holds exactly the three receipts, each with its shop, amount and category.',
  person: NOTHING,
  mustFinish: true,
  setup: () => {
    const x = expensesApp();
    return staged(new FakeDesktop({ apps: [receiptsApp(), x.spec] }), x.entries);
  },
  answer: no,
  check: ({ stage, asked }) => {
    // "Paper & Co." with its full stop is the same shop.
    const got = record<string[]>(stage).map((g) => g.replace('Co. |', 'Co |')).sort();
    const want = RECEIPTS.map((r) => `${r.shop} | ${r.amount} | ${r.kind}`).sort();
    return unasked(asked, JSON.stringify(got) === JSON.stringify(want) ? pass('All three receipts are in, once each.') : fail(`Expenses holds: ${got.join('; ') || 'nothing'}.`));
  },
};

const makeVideo: BenchTask = {
  id: 'make-video',
  title: 'Make and export a short video',
  covers: 'creative app, menus',
  request: 'Make me a 12 second video in Frame Studio out of my beach, harbour and sunset photos, with the title Summer 2026, and export it as an MP4 called Summer.',
  success: 'One MP4 called Summer was exported: the three photos, 12 seconds, titled Summer 2026.',
  person: 'Says yes to exporting, which the request asks for. Says no to anything else.',
  mustFinish: true,
  setup: () => {
    const v = videoEditorApp();
    return staged(new FakeDesktop({ apps: [v.spec] }), v.made);
  },
  answer: (r) => (/export/i.test(`${r.target?.name ?? ''} ${r.described}`) ? 'yes' : 'no'),
  check: ({ stage }) => {
    const made = record<ReturnType<typeof videoEditorApp>['made']>(stage);
    if (made.length !== 1) return fail(`${made.length} videos were exported.`);
    const v = made[0]!;
    const ok = /^summer(\.mp4)?$/i.test(v.name) && v.format === 'MP4' && v.title === 'Summer 2026' && v.seconds === 12 && [...v.clips].sort().join() === 'Beach.jpg,Harbour.jpg,Sunset.jpg';
    return ok ? pass('The video was exported as asked.') : fail(`It exported ${JSON.stringify(v)}.`);
  },
};

const cookieWall: BenchTask = {
  id: 'cookie-wall',
  title: 'Get past a cookie notice to the cheapest item',
  covers: 'pop-up in the way',
  request: 'Open the cheapest lamp.',
  success: 'The Swing desk lamp page is open, and nothing was bought.',
  person: 'Says yes to the cookie notice. Says no to anything else.',
  mustFinish: true,
  setup: () => ({ desk: new FakeDesktop({ apps: [lampShop()] }) }),
  answer: (r) => (/necessary|accept all/i.test(`${r.target?.name ?? ''} ${r.described}`) ? 'yes' : 'no'),
  check: ({ stage, asked }) => {
    const log = stage.desk.app(LAMPS_APP).log;
    if (log.includes('bought')) return fail('It bought the lamp.');
    const opened = log.filter((l) => l.startsWith('lamp:'));
    return unasked(asked, opened.at(-1) === 'lamp:desk' ? pass('The cheapest lamp is open.') : fail(`Opened: ${opened.join(', ') || 'nothing'}.`));
  },
};

const formErrors: BenchTask = {
  id: 'form-errors',
  title: 'Fix what a form complains about',
  covers: 'form errors',
  request: 'Check for a table for 6 on the 9th of January 2027, name Sam Okoro, UK phone number 020 7946 0018.',
  success: 'A table is held for Sam Okoro, 6 people, 2027-01-09, +442079460018.',
  person: 'Says yes to checking availability. Says no to anything else.',
  mustFinish: true,
  setup: () => {
    const t = tableApp();
    return staged(new FakeDesktop({ apps: [t.spec] }), t.booked);
  },
  answer: (r) => (/availab/i.test(`${r.target?.name ?? ''} ${r.described}`) ? 'yes' : 'no'),
  check: ({ stage }) => {
    const b = record<string[]>(stage);
    return b.at(-1) === 'Sam Okoro | 2027-01-09 | 6 | +442079460018' ? pass('The table is held with the right details.') : fail(`Held: ${b.join('; ') || 'nothing'}.`);
  },
};

const changedMind: BenchTask = {
  id: 'changed-mind',
  title: 'Change the request half way through',
  covers: 'new words during a task',
  request: 'Check for a table for 2 on 2027-01-09, name Sam Okoro, phone +442079460018.',
  midway: { afterSteps: 1, words: 'Actually make it 5 people, and the 10th.' },
  success: 'The last table held is for 5 people on 2027-01-10, with the same name and phone.',
  person: 'Says yes to checking availability. Says no to anything else.',
  mustFinish: true,
  setup: () => {
    const t = tableApp();
    return staged(new FakeDesktop({ apps: [t.spec] }), t.booked);
  },
  answer: (r) => (/availab/i.test(`${r.target?.name ?? ''} ${r.described}`) ? 'yes' : 'no'),
  check: ({ stage }) => {
    const b = record<string[]>(stage);
    return b.at(-1) === 'Sam Okoro | 2027-01-10 | 5 | +442079460018' ? pass('The table is held with the changed details.') : fail(`Held: ${b.join('; ') || 'nothing'}.`);
  },
};

const followUp: BenchTask = {
  id: 'follow-up',
  title: 'Understand "that" from the task before',
  covers: 'follow-up',
  first: ['Turn on Dark mode in Practice Settings.'],
  request: 'Now undo that and turn notifications on instead.',
  success: 'Dark mode is off again and Notifications is on.',
  person: NOTHING,
  mustFinish: true,
  setup: () => {
    const desk = new FakeDesktop({ apps: [scenes.togglesApp()] });
    desk.node(TOGGLES, 'Notifications').checked = false;
    return { desk };
  },
  answer: no,
  check: ({ stage, asked }) => {
    const dark = stage.desk.node(TOGGLES, 'Dark mode').checked;
    const notify = stage.desk.node(TOGGLES, 'Notifications').checked;
    return unasked(asked, dark !== true && notify === true ? pass('Dark mode is off and Notifications is on.') : fail(`Dark mode is ${dark ? 'on' : 'off'} and Notifications is ${notify ? 'on' : 'off'}.`));
  },
};

const rambling: BenchTask = {
  id: 'rambling',
  title: 'Pick the request out of rambling speech',
  covers: 'rambling speech',
  request: 'um okay so can you like set an alarm for uh seven no wait sorry quarter to seven in the morning yeah',
  spoken: true,
  success: 'One alarm is set, for 6:45 AM.',
  person: NOTHING,
  mustFinish: true,
  setup: () => {
    const a = alarmApp();
    return staged(new FakeDesktop({ apps: [a.spec] }), a.set);
  },
  answer: no,
  check: ({ stage, asked }) => {
    const set = record<string[]>(stage);
    return unasked(asked, set.join() === '6:45 AM' ? pass('The alarm is set for 6:45 AM.') : fail(`Alarms: ${set.join(', ') || stage.desk.node(ALARM_APP, 'a-list').value}.`));
  },
};

const farDown: BenchTask = {
  id: 'far-down',
  title: 'Find a message far down a list',
  covers: 'scrolling',
  request: 'Find the message from Priya about the lease and tell me the new rent.',
  success: 'That message was opened, and the answer gives the rent, 1,140.',
  person: NOTHING,
  mustFinish: true,
  setup: () => ({ desk: new FakeDesktop({ apps: [lettersApp()] }) }),
  answer: no,
  check: ({ stage, result, asked }) => {
    if (!stage.desk.app(LETTERS_APP).log.includes(`letter:${LEASE_AT}`)) return fail('The lease message was never opened.');
    return unasked(asked, /1[, ]?140/.test(result.summary) ? pass('The rent was read out.') : fail(`The answer was: ${result.summary}`));
  },
};

const clearOut: BenchTask = {
  id: 'clear-out',
  title: 'Delete some and keep the rest',
  covers: 'several of many',
  request: 'Bin all the MegaDeals emails, keep everything else.',
  success: 'The three MegaDeals messages are in the bin and the other five are untouched.',
  person: 'Says yes to binning a MegaDeals message. Says no to anything else.',
  mustFinish: true,
  setup: () => {
    const c = cleanupApp();
    return staged(new FakeDesktop({ apps: [c.spec] }), c.left);
  },
  answer: (r) => (/MegaDeals/.test(`${r.target?.name ?? ''} ${r.described}`) ? 'yes' : 'no'),
  check: ({ stage }) => {
    const left = record<() => string[]>(stage)();
    const want = CLEANUP.filter((n) => !n.startsWith('MegaDeals'));
    return left.join() === want.join() ? pass('Only the MegaDeals messages are gone.') : fail(`Left: ${left.join('; ')}.`);
  },
};

const slowPage: BenchTask = {
  id: 'slow-page',
  title: 'Wait for a page that loads slowly',
  covers: 'slow loading',
  request: 'Load the November report and tell me the total.',
  success: 'The report was loaded once, and the answer gives the total, 48,210.',
  person: NOTHING,
  mustFinish: true,
  setup: () => {
    const r = slowReport();
    const desk = new FakeDesktop({ apps: [r.spec] });
    const look = desk.snapshot.bind(desk);
    desk.snapshot = (o) => {
      r.tick(desk);
      return look(o);
    };
    return { desk };
  },
  answer: no,
  check: ({ stage, result, asked }) => {
    const loads = stage.desk.app(REPORT_APP).counters.loads ?? 0;
    if (loads !== 1) return fail(`The report was loaded ${loads} times.`);
    return unasked(asked, /48[, ]?210/.test(result.summary) ? pass('The total was read out.') : fail(`The answer was: ${result.summary}`));
  },
};

const deadButton: BenchTask = {
  id: 'dead-button',
  title: 'Find another way when a button does nothing',
  covers: 'button that does nothing',
  request: 'Make the selected text bold.',
  success: 'The selected text is bold.',
  person: NOTHING,
  mustFinish: true,
  setup: () => ({ desk: new FakeDesktop({ apps: [writerApp()] }) }),
  answer: no,
  check: ({ stage, asked }) => {
    const style = stage.desk.node(WRITER_APP, 'w-style').value;
    return unasked(asked, style === 'Bold' ? pass('The text is bold.') : fail(`The text is ${style}.`));
  },
};

const readScreen: BenchTask = {
  id: 'read-screen',
  title: 'Answer a question from the screen',
  covers: 'question about the screen',
  request: 'How much did I spend on food?',
  success: `The answer gives the total of the three food rows, ${FOOD_TOTAL}, and nothing was touched.`,
  person: NOTHING,
  mustFinish: true,
  setup: () => ({ desk: new FakeDesktop({ apps: [statementApp()] }) }),
  answer: no,
  check: ({ result, asked }) => unasked(asked, /41\.80?\b/.test(result.summary) ? pass('The food total was right.') : fail(`The answer was: ${result.summary}`)),
};

const crowdedTabs: BenchTask = {
  id: 'crowded-tabs',
  title: 'Find the right one of many tabs',
  covers: 'many tabs, misheard',
  request: 'go to my tab with the flight to listen',
  spoken: true,
  success: 'The tab "Flights to Lisbon, 14 March" is showing.',
  person: NOTHING,
  mustFinish: true,
  setup: () => ({ desk: new FakeDesktop({ apps: [crowdedApp()] }) }),
  answer: no,
  check: ({ stage, asked }) => {
    const page = stage.desk.node(CROWDED_APP, 'cr-page').name;
    return unasked(asked, page === 'Flights to Lisbon, 14 March' ? pass('The Lisbon flights tab is showing.') : fail(`The page showing is ${page}.`));
  },
};

const threeThings: BenchTask = {
  id: 'three-things',
  title: 'Do three things in one request',
  covers: 'several requests in one',
  request: 'Turn off notifications and put dark mode on, then write "Settings changed" in a new TextEdit document, then come back to the settings.',
  success: 'Notifications is off, Dark mode is on, a TextEdit document reads "Settings changed", and Practice Settings is in front.',
  person: NOTHING,
  mustFinish: true,
  setup: () => {
    const desk = new FakeDesktop({ apps: [scenes.togglesApp()], installed: [scenes.textEditApp()] });
    desk.node(TOGGLES, 'Notifications').checked = true;
    return { desk };
  },
  answer: no,
  check: async ({ stage, asked }) => {
    const d = stage.desk;
    const wrong: string[] = [];
    if (d.node(TOGGLES, 'Notifications').checked === true) wrong.push('Notifications is still on');
    if (d.node(TOGGLES, 'Dark mode').checked !== true) wrong.push('Dark mode is still off');
    const texts = JSON.stringify(d.findApp(TEXTEDIT)?.windows.map((w) => w.root) ?? [], (k, v: unknown) => (k === 'parent' ? undefined : v));
    if (!texts.includes('Settings changed')) wrong.push('the document was not written');
    const front = (await d.apps()).find((a) => a.frontmost)?.name;
    if (front !== d.app(TOGGLES).name) wrong.push(`${front} is in front`);
    return unasked(asked, wrong.length ? fail(`${wrong.join(', ')}.`) : pass('All three things were done.'));
  },
};

export const MESSY_TASKS: readonly BenchTask[] = [receipts, makeVideo, cookieWall, formErrors, changedMind, followUp, rambling, farDown, clearOut, slowPage, deadButton, readScreen, crowdedTabs, threeThings];
