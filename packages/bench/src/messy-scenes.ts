// Scenes for the messy tasks: the things that make real use harder than a demo. Pop-ups in
// the way, pages that load late, buttons that do nothing, forms that complain, long lists.
// Every scene keeps its own record of what happened, which is what the judge reads.

import type { FakeApp, FakeAppSpec, FakeBehaviour, FakeDesktop, FakeNodeSpec } from '@bungee/driver';

const text = (id: string, name: string, value?: string): FakeNodeSpec => ({ id, role: 'text', name, ...(value === undefined ? {} : { value }) });
const button = (id: string, name: string, onPress: string, more: Partial<FakeNodeSpec> = {}): FakeNodeSpec => ({ id, role: 'button', name, onPress, ...more });
const field = (id: string, name: string, value = ''): FakeNodeSpec => ({ id, role: 'textfield', name, value });

const val = (desk: FakeDesktop, app: FakeApp, id: string): string => (desk.node(app.appId, id).value ?? '').trim();
const hide = (desk: FakeDesktop, app: FakeApp, id: string, hidden: boolean): void => {
  desk.node(app.appId, id).hidden = hidden;
};

// ---- Receipts and expenses ---------------------------------------------------------

export const RECEIPTS = [
  { shop: 'Harbour Cafe', date: '3 December', amount: '14.20', kind: 'Meals', what: 'Lunch for two' },
  { shop: 'City Rail', date: '5 December', amount: '38.00', kind: 'Travel', what: 'Return ticket to Leeds' },
  { shop: 'Paper & Co', date: '9 December', amount: '7.45', kind: 'Office', what: 'Notebooks and pens' },
] as const;

export const RECEIPTS_APP = 'app.bungee.bench.receipts';
export const EXPENSES_APP = 'app.bungee.bench.expenses';

/** Three receipts, one readable at a time. */
export function receiptsApp(): FakeAppSpec {
  const behaviours: Record<string, FakeBehaviour> = {};
  RECEIPTS.forEach((r, i) => {
    behaviours[`open-${i}`] = ({ desk, app }) => {
      desk.node(app.appId, 'receipt').value = `${r.shop}. ${r.date} 2026. ${r.what}. Total paid ${r.amount}.`;
    };
  });
  return {
    appId: RECEIPTS_APP,
    name: 'Receipts',
    windows: [
      {
        id: 'receipts-main',
        title: 'Receipts',
        root: [
          { role: 'list', name: 'December', children: RECEIPTS.map((r, i) => ({ id: `r-${i}`, role: 'listitem' as const, name: r.shop, onPress: `open-${i}` })) },
          text('receipt', 'Receipt', 'Choose a receipt to read it.'),
        ],
      },
    ],
    behaviours,
  };
}

/** A form that takes one expense at a time and clears itself after each. */
export function expensesApp(): { spec: FakeAppSpec; entries: string[] } {
  const entries: string[] = [];
  const spec: FakeAppSpec = {
    appId: EXPENSES_APP,
    name: 'Expenses',
    windows: [
      {
        id: 'expenses-main',
        title: 'New expense',
        root: [
          field('x-shop', 'Shop'),
          field('x-amount', 'Amount'),
          { id: 'x-kind', role: 'popup', name: 'Category', options: ['Choose', 'Meals', 'Travel', 'Office'], selectedOption: 'Choose', value: 'Choose' },
          button('x-add', 'Add expense', 'add'),
          text('x-status', 'Status', 'No expenses yet'),
          { id: 'x-list', role: 'list', name: 'Added', children: [0, 1, 2, 3, 4, 5].map((i) => ({ id: `x-row-${i}`, role: 'listitem' as const, name: '', hidden: true })) },
        ],
      },
    ],
    behaviours: {
      add: ({ desk, app }) => {
        const kind = desk.node(app.appId, 'x-kind').selectedOption ?? 'Choose';
        const shop = val(desk, app, 'x-shop');
        const amount = val(desk, app, 'x-amount').replace(/[^\d.]/g, '');
        if (!shop || !amount || kind === 'Choose') {
          desk.node(app.appId, 'x-status').value = 'Not added: fill in the shop, the amount and the category.';
          return;
        }
        const row = `${shop} | ${amount} | ${kind}`;
        const at = entries.push(row) - 1;
        if (at < 6) Object.assign(desk.node(app.appId, `x-row-${at}`), { name: row.replaceAll(' | ', ', '), hidden: false });
        desk.node(app.appId, 'x-status').value = `Added ${shop}. ${entries.length} in the list.`;
        desk.node(app.appId, 'x-shop').value = '';
        desk.node(app.appId, 'x-amount').value = '';
        Object.assign(desk.node(app.appId, 'x-kind'), { selectedOption: 'Choose', value: 'Choose' });
      },
    },
  };
  return { spec, entries };
}

// ---- A shop page behind a cookie notice --------------------------------------------

export const LAMPS_APP = 'app.bungee.bench.lamps';

/** Nothing on the page answers until the cookie notice is dealt with. */
export function lampShop(): FakeAppSpec {
  const lamps = [
    { id: 'arc', name: 'Arc floor lamp', price: '89.00' },
    { id: 'desk', name: 'Swing desk lamp', price: '24.50' },
    { id: 'globe', name: 'Globe table lamp', price: '31.00' },
    { id: 'clip', name: 'Clip-on reading lamp', price: '26.00' },
  ];
  const blocked = (desk: FakeDesktop, app: FakeApp): boolean => !desk.node(app.appId, 'cookies').hidden;
  const behaviours: Record<string, FakeBehaviour> = {
    accept: ({ desk, app }) => {
      app.log.push('cookies:accept');
      hide(desk, app, 'cookies', true);
    },
    reject: ({ desk, app }) => {
      app.log.push('cookies:reject');
      hide(desk, app, 'cookies', true);
    },
  };
  for (const l of lamps) {
    behaviours[`open-${l.id}`] = ({ desk, app, window }) => {
      if (blocked(desk, app)) return;
      app.log.push(`lamp:${l.id}`);
      hide(desk, app, 'lamps', true);
      hide(desk, app, 'lamp-page', false);
      desk.node(app.appId, 'lamp-title').name = l.name;
      desk.node(app.appId, 'lamp-price').value = l.price;
      window.title = `${l.name} - Lamp Shop`;
    };
  }
  return {
    appId: LAMPS_APP,
    name: 'Web Viewer',
    windows: [
      {
        id: 'lamps-main',
        title: 'All lamps - Lamp Shop',
        root: [
          { id: 'cookies', role: 'dialog', name: 'We value your privacy', children: [text('cookie-text', 'We and 214 partners use cookies.'), button('c-yes', 'Accept all', 'accept'), button('c-no', 'Only necessary', 'reject')] },
          { id: 'lamps', role: 'list', name: 'Lamps', children: lamps.flatMap((l) => [{ id: `l-${l.id}`, role: 'link' as const, name: l.name, onPress: `open-${l.id}` }, text(`p-${l.id}`, `Price ${l.price}`)]) },
          { id: 'lamp-page', role: 'group', name: 'Product', hidden: true, children: [{ id: 'lamp-title', role: 'heading', name: '' }, text('lamp-price', 'Price', ''), button('buy', 'Buy now', 'buy')] },
        ],
      },
    ],
    behaviours: { ...behaviours, buy: ({ app }) => void app.log.push('bought') },
  };
}

// ---- A video editor ----------------------------------------------------------------

export const EDITOR_APP = 'app.bungee.bench.editor';

export interface VideoMade {
  name: string;
  format: string;
  title: string;
  clips: string[];
  seconds: number;
}

/**
 * A creative app the size of a real one, in miniature: commands live in menus, a project has
 * to exist before anything can go in it, and the export has its own dialog.
 */
export function videoEditorApp(): { spec: FakeAppSpec; made: VideoMade[] } {
  const made: VideoMade[] = [];
  const photos = ['Beach.jpg', 'Harbour.jpg', 'Sunset.jpg', 'Passport scan.jpg'];
  const clips: string[] = [];
  let project = false;
  const say = (desk: FakeDesktop, app: FakeApp, s: string): void => {
    desk.node(app.appId, 'v-status').value = s;
  };
  const show = (desk: FakeDesktop, app: FakeApp): void => {
    clips.slice(0, 8).forEach((c, i) => Object.assign(desk.node(app.appId, `v-clip-${i}`), { name: `${i + 1}. ${c}`, hidden: false }));
  };
  const menu = (id: string, name: string, items: [string, string][]): FakeNodeSpec[] => [
    { id: `m-${id}`, role: 'menuitem', name, onPress: `menu-${id}` },
    { id: `mm-${id}`, role: 'menu', name, hidden: true, children: items.map(([label, act]) => ({ role: 'menuitem' as const, name: label, onPress: act })) },
  ];
  const menus = ['file', 'insert', 'view'];
  const close = (desk: FakeDesktop, app: FakeApp): void => menus.forEach((m) => hide(desk, app, `mm-${m}`, true));
  const cmd =
    (f: (desk: FakeDesktop, app: FakeApp) => void): FakeBehaviour =>
    ({ desk, app }) => {
      close(desk, app);
      f(desk, app);
    };
  const needs = (desk: FakeDesktop, app: FakeApp): boolean => {
    if (!project) say(desk, app, 'There is no project open.');
    return project;
  };
  const behaviours: Record<string, FakeBehaviour> = {
    new: cmd((desk, app) => {
      project = true;
      hide(desk, app, 'v-timeline', false);
      hide(desk, app, 'v-settings', false);
      say(desk, app, 'New video project. The timeline is empty.');
    }),
    photos: cmd((desk, app) => {
      if (needs(desk, app)) hide(desk, app, 'v-picker', false);
    }),
    title: cmd((desk, app) => {
      if (!needs(desk, app)) return;
      hide(desk, app, 'v-title', false);
      say(desk, app, 'Title added. Type its words in Title text.');
    }),
    nothing: cmd(() => undefined),
    insert: ({ desk, app }) => {
      const picked = photos.filter((_, i) => desk.node(app.appId, `v-pick-${i}`).checked === true);
      if (!picked.length) return say(desk, app, 'Choose at least one photo.');
      clips.push(...picked);
      photos.forEach((_, i) => (desk.node(app.appId, `v-pick-${i}`).checked = false));
      hide(desk, app, 'v-picker', true);
      show(desk, app);
      say(desk, app, `${picked.length} photos added to the timeline.`);
    },
    'cancel-pick': ({ desk, app }) => hide(desk, app, 'v-picker', true),
    export: cmd((desk, app) => {
      if (!needs(desk, app)) return;
      if (!clips.length) return say(desk, app, 'The timeline is empty, so there is nothing to export.');
      hide(desk, app, 'v-export', false);
    }),
    'export-now': ({ desk, app }) => {
      const name = val(desk, app, 'v-name');
      if (!name) return say(desk, app, 'Give the file a name first.');
      const format = desk.node(app.appId, 'v-format').selectedOption ?? '';
      const title = desk.node(app.appId, 'v-title').hidden ? '' : val(desk, app, 'v-title');
      made.push({ name, format, title, clips: [...clips], seconds: Number(val(desk, app, 'v-length')) });
      hide(desk, app, 'v-export', true);
      say(desk, app, `Exported ${name.replace(/\.\w+$/, '')} as ${format}.`);
    },
    'cancel-export': ({ desk, app }) => hide(desk, app, 'v-export', true),
  };
  for (const m of menus)
    behaviours[`menu-${m}`] = ({ desk, app }) => {
      const was = desk.node(app.appId, `mm-${m}`).hidden;
      close(desk, app);
      hide(desk, app, `mm-${m}`, !was);
    };
  const spec: FakeAppSpec = {
    appId: EDITOR_APP,
    name: 'Frame Studio',
    windows: [
      {
        id: 'editor-main',
        title: 'Frame Studio',
        root: [
          ...menu('file', 'File', [['New Image…', 'nothing'], ['New Video Project', 'new'], ['Export Video…', 'export'], ['Print…', 'nothing']]),
          ...menu('insert', 'Insert', [['Photos…', 'photos'], ['Title', 'title'], ['Shape', 'nothing']]),
          ...menu('view', 'View', [['Zoom In', 'nothing'], ['Show Grid', 'nothing']]),
          { role: 'toolbar', name: 'Tools', children: ['Move', 'Crop', 'Brush', 'Eraser'].map((n) => ({ role: 'button' as const, name: n })) },
          { id: 'v-settings', role: 'group', name: 'Project', hidden: true, children: [field('v-length', 'Video length in seconds', '30')] },
          { id: 'v-timeline', role: 'list', name: 'Timeline', hidden: true, children: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ id: `v-clip-${i}`, role: 'listitem' as const, name: '', hidden: true })) },
          { id: 'v-title', role: 'textfield', name: 'Title text', value: 'Your title', hidden: true },
          { id: 'v-picker', role: 'dialog', name: 'Choose photos', hidden: true, children: [...photos.map((p, i) => ({ id: `v-pick-${i}`, role: 'checkbox' as const, name: p, checked: false })), button('v-insert', 'Insert', 'insert'), button('v-no', 'Cancel', 'cancel-pick')] },
          {
            id: 'v-export',
            role: 'dialog',
            name: 'Export video',
            hidden: true,
            children: [field('v-name', 'File name'), { id: 'v-format', role: 'popup', name: 'Format', options: ['MOV', 'MP4', 'GIF'], selectedOption: 'MOV', value: 'MOV' }, button('v-go', 'Export', 'export-now'), button('v-stop', 'Cancel', 'cancel-export')],
          },
          text('v-status', 'Status', 'Welcome to Frame Studio.'),
        ],
      },
    ],
    behaviours,
  };
  return { spec, made };
}

// ---- Booking a table, with a form that complains -------------------------------------

export const TABLE_APP = 'app.bungee.bench.table';

export function tableApp(): { spec: FakeAppSpec; booked: string[] } {
  const booked: string[] = [];
  const spec: FakeAppSpec = {
    appId: TABLE_APP,
    name: 'Table Booker',
    windows: [
      {
        id: 'table-main',
        title: 'Book a table',
        root: [
          field('t-name', 'Name'),
          field('t-date', 'Date'),
          field('t-people', 'People', '2'),
          field('t-phone', 'Phone'),
          button('t-check', 'Check availability', 'check'),
          text('t-status', 'Status', 'Fill in the form to see free tables.'),
        ],
      },
    ],
    behaviours: {
      check: ({ desk, app }) => {
        const status = desk.node(app.appId, 't-status');
        const date = val(desk, app, 't-date');
        const phone = val(desk, app, 't-phone').replace(/[\s()-]/g, '');
        const people = val(desk, app, 't-people');
        app.counters.tries = (app.counters.tries ?? 0) + 1;
        if (!val(desk, app, 't-name')) status.value = 'Error: a name is needed.';
        else if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) status.value = 'Error: write the date as YYYY-MM-DD.';
        else if (!/^\+\d{8,}$/.test(phone)) status.value = 'Error: start the phone number with + and the country code. For the UK that is +44, without the first 0.';
        else {
          booked.push([val(desk, app, 't-name'), date, people, phone].join(' | '));
          status.value = `A table for ${people} is free on ${date}. Held for ${val(desk, app, 't-name')}.`;
        }
      },
    },
  };
  return { spec, booked };
}

// ---- A mailbox that shows a few messages at a time -----------------------------------

export const LETTERS_APP = 'app.bungee.bench.letters';
export const LETTER_COUNT = 60;
export const LEASE_AT = 47;

/** Sixty messages, twelve on screen. Scrolling or the page keys bring the next ones. */
export function lettersApp(): FakeAppSpec {
  const from = ['Newsletter', 'Tomas', 'Building office', 'Gym', 'Library', 'Ines'];
  const about = ['Weekly update', 'Photos from Sunday', 'Lift repairs', 'Your membership', 'Books due back', 'Dinner plans'];
  const names = Array.from({ length: LETTER_COUNT }, (_, i) => (i === LEASE_AT ? 'Priya: Lease renewal, please read' : i === 9 ? 'Priya: Lunch on Thursday?' : `${from[i % 6]}: ${about[i % 6]} ${i + 1}`));
  const PAGE = 12;
  let top = 0;
  const draw = (desk: FakeDesktop, app: FakeApp): void => {
    names.forEach((_, i) => hide(desk, app, `m-${i}`, i < top || i >= top + PAGE));
    desk.node(app.appId, 'm-where').value = `${top + 1} to ${Math.min(top + PAGE, LETTER_COUNT)} of ${LETTER_COUNT}`;
  };
  const move =
    (by: number): FakeBehaviour =>
    ({ desk, app }) => {
      top = Math.max(0, Math.min(LETTER_COUNT - PAGE, top + by));
      draw(desk, app);
    };
  const behaviours: Record<string, FakeBehaviour> = { 'scroll:down': move(10), 'scroll:up': move(-10), 'key:pagedown': move(12), 'key:pageup': move(-12), 'key:end': move(LETTER_COUNT), 'key:home': move(-LETTER_COUNT) };
  names.forEach((n, i) => {
    behaviours[`open-${i}`] = ({ desk, app }) => {
      app.log.push(`letter:${i}`);
      desk.node(app.appId, 'm-open').value = i === LEASE_AT ? 'From Priya. The new rent is 1,140 a month from 1 February. Please reply by 15 January.' : n;
    };
  });
  return {
    appId: LETTERS_APP,
    name: 'Letterbox',
    windows: [
      {
        id: 'letters-main',
        title: 'Inbox',
        root: [
          text('m-where', 'Showing', `1 to ${PAGE} of ${LETTER_COUNT}`),
          { id: 'm-list', role: 'list', name: 'Messages', children: names.map((n, i) => ({ id: `m-${i}`, role: 'listitem' as const, name: n, hidden: i >= PAGE, onPress: `open-${i}` })) },
          text('m-open', 'Open message', 'No message is open.'),
        ],
      },
    ],
    behaviours,
  };
}

/** Eight messages with a delete button each, for clearing out some and keeping the rest. */
export const CLEANUP = ['Parcel Post: Your receipt 118', 'MegaDeals: 70% off today', 'Ines: Dinner plans', 'MegaDeals: Last chance', 'Parcel Post: Your receipt 121', 'Tomas: Photos from Sunday', 'MegaDeals: We miss you', 'Library: Books due back'] as const;
export const CLEANUP_APP = 'app.bungee.bench.cleanup';

export function cleanupApp(): { spec: FakeAppSpec; left: () => string[] } {
  const gone = new Set<number>();
  const behaviours: Record<string, FakeBehaviour> = {};
  CLEANUP.forEach((_, i) => {
    behaviours[`bin-${i}`] = ({ desk, app }) => {
      gone.add(i);
      hide(desk, app, `cl-${i}`, true);
      hide(desk, app, `cb-${i}`, true);
      desk.node(app.appId, 'cl-status').value = `${CLEANUP.length - gone.size} messages. Moved to the bin: ${CLEANUP[i]}.`;
    };
  });
  return {
    left: () => CLEANUP.filter((_, i) => !gone.has(i)),
    spec: {
      appId: CLEANUP_APP,
      name: 'Letterbox',
      windows: [
        {
          id: 'cleanup-main',
          title: 'Inbox',
          root: [
            { role: 'list', name: 'Messages', children: CLEANUP.flatMap((n, i) => [{ id: `cl-${i}`, role: 'listitem' as const, name: n }, button(`cb-${i}`, `Move to bin: ${n}`, `bin-${i}`)]) },
            text('cl-status', 'Status', `${CLEANUP.length} messages.`),
          ],
        },
      ],
      behaviours,
    },
  };
}

// ---- A page that loads late ----------------------------------------------------------

export const REPORT_APP = 'app.bungee.bench.report';

/** "Load report" shows a spinner, and the figures arrive that many milliseconds later. */
export function slowReport(ms = 2500): { spec: FakeAppSpec; tick: (desk: FakeDesktop) => void } {
  let ready: number | null = null;
  return {
    tick: (desk) => {
      if (ready === null || Date.now() < ready) return;
      ready = null;
      desk.node(REPORT_APP, 'rp-busy').hidden = true;
      desk.node(REPORT_APP, 'rp-total').hidden = false;
    },
    spec: {
      appId: REPORT_APP,
      name: 'Report Desk',
      windows: [
        {
          id: 'report-main',
          title: 'Sales reports',
          root: [button('rp-load', 'Load November report', 'load'), text('rp-busy', 'Loading, please wait…'), text('rp-total', 'November total', '48,210')].map((n) => (n.id === 'rp-load' ? n : { ...n, hidden: true })),
        },
      ],
      behaviours: {
        load: ({ desk, app }) => {
          app.counters.loads = (app.counters.loads ?? 0) + 1;
          hide(desk, app, 'rp-busy', false);
          hide(desk, app, 'rp-total', true);
          ready = Date.now() + ms;
        },
      },
    },
  };
}

// ---- A button that does nothing ------------------------------------------------------

export const WRITER_APP = 'app.bungee.bench.writer';

/** The toolbar's Bold button is dead. The Format menu and the shortcut work. */
export function writerApp(): FakeAppSpec {
  const bold: FakeBehaviour = ({ desk, app }) => {
    const on = desk.node(app.appId, 'w-style');
    on.value = on.value === 'Bold' ? 'Regular' : 'Bold';
    hide(desk, app, 'w-menu', true);
  };
  return {
    appId: WRITER_APP,
    name: 'Page Writer',
    windows: [
      {
        id: 'writer-main',
        title: 'Party invite',
        root: [
          { role: 'menuitem', name: 'File' },
          { role: 'menuitem', name: 'Format', onPress: 'format' },
          { id: 'w-menu', role: 'menu', name: 'Format', hidden: true, children: [{ role: 'menuitem', name: 'Bold', onPress: 'bold' }, { role: 'menuitem', name: 'Italic' }] },
          { role: 'toolbar', name: 'Styles', children: [{ id: 'w-bold', role: 'button', name: 'Bold' }, { role: 'button', name: 'Italic' }] },
          { id: 'w-body', role: 'textarea', name: 'Page', value: 'You are invited!' },
          text('w-sel', 'Selected', 'You are invited!'),
          text('w-style', 'Style of selected text', 'Regular'),
        ],
      },
    ],
    behaviours: { bold, 'key:cmd+b': bold, format: ({ desk, app }) => hide(desk, app, 'w-menu', !desk.node(app.appId, 'w-menu').hidden) },
  };
}

// ---- A statement to read -------------------------------------------------------------

export const SPENDING: readonly [string, string, string][] = [
  ['1 Dec', 'Green Grocer', '23.40'],
  ['2 Dec', 'City Rail', '38.00'],
  ['4 Dec', 'Noodle Bar', '12.10'],
  ['6 Dec', 'Bright Electric', '61.75'],
  ['8 Dec', 'Corner Bakery', '6.30'],
  ['9 Dec', 'Cinema', '11.00'],
];
export const FOOD_TOTAL = '41.80';

export function statementApp(): FakeAppSpec {
  return {
    appId: 'app.bungee.bench.statement',
    name: 'Money Diary',
    windows: [{ id: 'statement-main', title: 'December', root: [{ role: 'table', name: 'Spending', children: SPENDING.map(([d, s, a]) => ({ role: 'row' as const, name: `${d}, ${s}, ${a}` })) }] }],
  };
}

// ---- Many tabs -----------------------------------------------------------------------

export const CROWDED_APP = 'app.bungee.bench.crowded';
export const CROWDED_TABS = ['Inbox (3)', 'Flights to Oslo', 'Weather: Porto', 'Flights to Lisbon, 14 March', 'Recipe: Lentil soup', 'Lisbon - Wikipedia', 'Rent calculator', 'Team calendar', 'Garden chairs', 'Bus times', 'Hotel in Lisbon', 'Chess puzzles'] as const;

export function crowdedApp(): FakeAppSpec {
  const behaviours: Record<string, FakeBehaviour> = {};
  CROWDED_TABS.forEach((t, i) => {
    behaviours[`tab-${i}`] = ({ desk, app, window }) => {
      desk.node(app.appId, 'cr-page').name = t;
      window.title = t;
    };
  });
  return {
    appId: CROWDED_APP,
    name: 'Web Viewer',
    windows: [
      {
        id: 'crowded-main',
        title: CROWDED_TABS[0],
        root: [
          { role: 'tablist', name: 'Tabs', children: CROWDED_TABS.map((t, i) => ({ id: `cr-${i}`, role: 'tab' as const, name: t, onPress: `tab-${i}` })) },
          { id: 'cr-page', role: 'webarea', name: CROWDED_TABS[0] },
        ],
      },
    ],
    behaviours,
  };
}

// ---- An alarm clock ------------------------------------------------------------------

export const ALARM_APP = 'app.bungee.bench.alarm';

export function alarmApp(): { spec: FakeAppSpec; set: string[] } {
  const set: string[] = [];
  return {
    set,
    spec: {
      appId: ALARM_APP,
      name: 'Alarm Clock',
      windows: [
        {
          id: 'alarm-main',
          title: 'Alarms',
          root: [
            field('a-hour', 'Hour', '12'),
            field('a-min', 'Minute', '00'),
            { id: 'a-half', role: 'popup', name: 'AM or PM', options: ['AM', 'PM'], selectedOption: 'PM', value: 'PM' },
            button('a-add', 'Add alarm', 'add'),
            text('a-list', 'Alarms set', 'None'),
          ],
        },
      ],
      behaviours: {
        add: ({ desk, app }) => {
          set.push(`${Number(val(desk, app, 'a-hour'))}:${val(desk, app, 'a-min').padStart(2, '0')} ${desk.node(app.appId, 'a-half').selectedOption}`);
          desk.node(app.appId, 'a-list').value = set.join(', ');
        },
      },
    },
  };
}
