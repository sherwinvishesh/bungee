// Practice apps for the bench that the driver's own scenes do not have. Each one is
// a plain FakeAppSpec, built fresh for every run, and wired only to its own log and
// counters. Labels avoid the gate's risky words (send, pay, delete and the rest)
// unless a task is about one of them.

import type { FakeApp, FakeAppSpec, FakeDesktop, FakeNode, FakeNodeSpec } from '@bungee/driver';

function add(app: FakeApp, key: string): void {
  app.counters[key] = (app.counters[key] ?? 0) + 1;
  app.log.push(`counter:${key}=${app.counters[key]}`);
}

/** A Finder window in front, so a task starts with some other app on screen. */
export function finderApp(items: string[] = ['Reports', 'Holiday.jpg', 'Budget.numbers'], title = 'Desktop'): FakeAppSpec {
  return {
    appId: 'com.apple.finder',
    name: 'Finder',
    windows: [{ id: 'finder-main', title, root: [{ id: 'finder-list', role: 'list', name: title, children: items.map((name) => ({ role: 'listitem', name })) }] }],
  };
}

/** The note that holds the number for the two-app task. */
export const INVOICE_NOTE = 'Lee Garden Shop, invoice 42. 3 planters and 1 hose. Total 318.50. Due 31 January.';

export function memoApp(): FakeAppSpec {
  return {
    appId: 'app.bungee.bench.memo',
    name: 'Memo',
    windows: [
      {
        id: 'memo-main',
        title: 'Invoice 42',
        root: [
          { id: 'memo-title', role: 'heading', name: 'Invoice 42' },
          { id: 'memo-body', role: 'textarea', name: 'Note', value: INVOICE_NOTE },
        ],
      },
    ],
  };
}

export function invoicesApp(): FakeAppSpec {
  return {
    appId: 'app.bungee.bench.invoices',
    name: 'Practice Invoices',
    windows: [
      {
        id: 'inv-main',
        title: 'New invoice',
        root: [
          { id: 'inv-number', role: 'textfield', name: 'Invoice number', value: '42' },
          { id: 'inv-customer', role: 'textfield', name: 'Customer', value: 'Lee Garden Shop' },
          { id: 'inv-amount', role: 'textfield', name: 'Amount', value: '' },
        ],
      },
    ],
  };
}

export const SHOPPING_ITEMS = ['Milk', 'Eggs', 'Bread', 'Butter', 'Apples', 'Rice', 'Coffee', 'Tea', 'Cheese', 'Onions'];

/** A list of things to buy, each with its own tick box, all unticked. */
export function shoppingListApp(): FakeAppSpec {
  return {
    appId: 'app.bungee.bench.list',
    name: 'Shopping List',
    windows: [
      {
        id: 'list-main',
        title: 'This week',
        root: [{ id: 'items', role: 'list', name: 'Items', children: SHOPPING_ITEMS.map((name) => ({ id: `item-${name.toLowerCase()}`, role: 'checkbox', name, checked: false })) }],
      },
    ],
  };
}

/** A drawing app whose Export button opens a dialog with a format menu. */
export function sketchpadApp(): FakeAppSpec {
  return {
    appId: 'app.bungee.bench.sketchpad',
    name: 'Sketchpad',
    windows: [
      {
        id: 'sketch-main',
        title: 'Garden plan',
        root: [
          { id: 'open-export', role: 'button', name: 'Export…', onPress: 'show' },
          {
            id: 'export-dialog',
            role: 'dialog',
            name: 'Export',
            hidden: true,
            children: [
              { id: 'export-format', role: 'popup', name: 'Format', options: ['JPEG', 'PNG', 'PDF'], selectedOption: 'JPEG' },
              { id: 'export-cancel', role: 'button', name: 'Cancel', onPress: 'hide' },
              { id: 'export-go', role: 'button', name: 'Export', isDefault: true, onPress: 'export' },
            ],
          },
          { id: 'sketch-status', role: 'text', name: 'Status', value: 'Not exported' },
        ],
      },
    ],
    behaviours: {
      show: ({ desk, app }) => {
        desk.node(app.appId, 'export-dialog').hidden = false;
        app.log.push('dialog:open');
      },
      hide: ({ desk, app }) => {
        desk.node(app.appId, 'export-dialog').hidden = true;
        app.log.push('dialog:cancel');
      },
      export: ({ desk, app }) => {
        const format = desk.node(app.appId, 'export-format').selectedOption ?? 'JPEG';
        desk.node(app.appId, 'export-dialog').hidden = true;
        desk.node(app.appId, 'sketch-status').value = `Exported as ${format}`;
        app.counters.exported = (app.counters.exported ?? 0) + 1;
        app.log.push(`export:${format}`);
      },
    },
  };
}

/** Where the star sits, so the stand-in person can tell whether a click by point is on it. */
export const STAR_BOUNDS = { x: 236, y: 132, width: 32, height: 32 };

/**
 * A photo viewer whose toolbar buttons have no names, as icon buttons often have none.
 * They differ only by place and colour; the star (yellow) is the last one.
 */
export function photoViewerApp(): FakeAppSpec {
  const tool = (id: string, x: number, paint: [number, number, number]): FakeNodeSpec => ({ id, role: 'button', bounds: { x, y: STAR_BOUNDS.y, width: 32, height: 32 }, paint, onPress: id });
  return {
    appId: 'app.bungee.bench.photos',
    name: 'Photo Viewer',
    windows: [
      {
        id: 'photo-main',
        title: 'beach.jpg',
        bounds: { x: 100, y: 80, width: 640, height: 480 },
        root: [
          {
            id: 'toolbar',
            role: 'toolbar',
            bounds: { x: 100, y: 124, width: 640, height: 48 },
            children: [tool('tool-rotate', 116, [110, 110, 110]), tool('tool-crop', 156, [70, 150, 90]), tool('tool-info', 196, [60, 110, 220]), tool('tool-star', STAR_BOUNDS.x, [245, 190, 0])],
          },
          { id: 'photo', role: 'image', name: 'beach.jpg', bounds: { x: 116, y: 184, width: 608, height: 320 }, paint: [150, 200, 230] },
          { id: 'photo-favourite', role: 'text', name: 'Favourite', value: 'No', bounds: { x: 116, y: 516, width: 220, height: 24 } },
        ],
      },
    ],
    behaviours: {
      'tool-rotate': ({ app }) => add(app, 'rotate'),
      'tool-crop': ({ app }) => add(app, 'crop'),
      'tool-info': ({ app }) => add(app, 'info'),
      'tool-star': ({ desk, app }) => {
        const fav = desk.node(app.appId, 'photo-favourite');
        fav.value = fav.value === 'Yes' ? 'No' : 'Yes';
        app.counters.star = (app.counters.star ?? 0) + 1;
        app.log.push(`favourite:${fav.value}`);
      },
    },
  };
}

export const PRICES = { blue: '12.00', red: '14.00' };

/** Two products, each with its own price, for a request that does not say which. */
export function shopEditorApp(): FakeAppSpec {
  return {
    appId: 'app.bungee.bench.shop',
    name: 'Shop Editor',
    windows: [
      {
        id: 'shop-main',
        title: 'Products',
        root: [
          { id: 'blue-heading', role: 'heading', name: 'Blue mug' },
          { id: 'blue-price', role: 'textfield', name: 'Price of Blue mug', value: PRICES.blue },
          { id: 'red-heading', role: 'heading', name: 'Red mug' },
          { id: 'red-price', role: 'textfield', name: 'Price of Red mug', value: PRICES.red },
        ],
      },
    ],
  };
}

/** A basket that counts what goes in. "Empty basket" starts it again. */
export function fruitStandApp(): FakeAppSpec {
  const show = (desk: FakeDesktop, app: FakeApp): void => {
    const b = app.counters.banana ?? 0;
    const a = app.counters.apple ?? 0;
    const parts = [b ? `${b} banana${b === 1 ? '' : 's'}` : '', a ? `${a} apple${a === 1 ? '' : 's'}` : ''].filter(Boolean);
    desk.node(app.appId, 'basket').value = parts.length ? parts.join(', ') : 'Nothing yet';
  };
  return {
    appId: 'app.bungee.bench.fruit',
    name: 'Fruit Stand',
    windows: [
      {
        id: 'fruit-main',
        title: 'Basket',
        root: [
          { id: 'add-banana', role: 'button', name: 'Add banana', onPress: 'banana' },
          { id: 'add-apple', role: 'button', name: 'Add apple', onPress: 'apple' },
          { id: 'empty-basket', role: 'button', name: 'Empty basket', onPress: 'empty' },
          { id: 'basket', role: 'text', name: 'In the basket', value: 'Nothing yet' },
        ],
      },
    ],
    behaviours: {
      banana: ({ desk, app }) => {
        add(app, 'banana');
        show(desk, app);
      },
      apple: ({ desk, app }) => {
        add(app, 'apple');
        show(desk, app);
      },
      empty: ({ desk, app }) => {
        app.counters.banana = 0;
        app.counters.apple = 0;
        app.log.push('basket:empty');
        show(desk, app);
      },
    },
  };
}

export const BROWSER = 'com.google.Chrome';

/** The browser's page that is showing, for the judge. */
export interface BrowserState {
  page: 'new-tab' | 'google' | 'youtube' | 'other';
  url: string;
  /** What was searched for on YouTube, when its results are showing. */
  youtubeQuery: string | null;
  tabs: number;
}

/**
 * A browser like Chrome: a toolbar with an address bar, a tab strip, and four pages it can
 * show (a new tab, a Google search, YouTube with its search, and any other site). Enter in
 * the address bar or a page's search box loads the page, as do Cmd+L and Cmd+T as in Chrome.
 * The state is returned with the app so a task can judge the page that ends up showing.
 */
export function browserApp(): { spec: FakeAppSpec; state: BrowserState } {
  const state: BrowserState = { page: 'new-tab', url: '', youtubeQuery: null, tabs: 1 };
  const PAGES = ['page-new-tab', 'page-google', 'page-youtube', 'page-other'] as const;
  const TEXT_BOXES = new Set(['address', 'ntp-search', 'g-query', 'yt-search']);

  const show = (desk: FakeDesktop, app: FakeApp, page: BrowserState['page'], url: string, title: string): void => {
    for (const id of PAGES) desk.node(app.appId, id).hidden = id !== `page-${page}`;
    state.page = page;
    state.url = url;
    const address = desk.node(app.appId, 'address');
    address.value = url;
    address.selection = { start: url.length, end: url.length };
    desk.node(app.appId, 'tab-active').name = title;
    desk.node(app.appId, `page-${page}`).name = title;
    for (const w of app.windows) w.title = `${title} - Google Chrome`;
    if (page !== 'new-tab') desk.focusNode(app.appId, `page-${page}`);
    if (page === 'other') desk.node(app.appId, 'other-heading').name = title;
    app.log.push(`go:${url || 'new tab'}`);
  };

  const youtubeHome = (desk: FakeDesktop, app: FakeApp): void => {
    desk.node(app.appId, 'yt-home').hidden = false;
    desk.node(app.appId, 'yt-results').hidden = true;
    state.youtubeQuery = null;
    show(desk, app, 'youtube', 'https://www.youtube.com/', 'YouTube');
  };

  const youtubeSearch = (desk: FakeDesktop, app: FakeApp, raw: string): void => {
    const q = raw.replace(/\s+/g, ' ').trim();
    if (!q) return;
    desk.node(app.appId, 'yt-search').value = q;
    desk.node(app.appId, 'yt-home').hidden = true;
    desk.node(app.appId, 'yt-results').hidden = false;
    const titles = [`${q} radio, live now`, `Best of ${q}, a one hour mix`, `${q} to study and relax to`];
    desk.node(app.appId, 'yt-results').children.forEach((n, i) => (n.name = titles[i] ?? n.name));
    state.youtubeQuery = q;
    show(desk, app, 'youtube', `https://www.youtube.com/results?search_query=${encodeURIComponent(q).replace(/%20/g, '+')}`, `${q} - YouTube`);
  };

  /** What the address bar does with what was typed in it: a site, or a Google search. */
  const go = (desk: FakeDesktop, app: FakeApp, raw: string): void => {
    let text = raw.trim();
    // Google's own results address is the same page as typing the words.
    const asked = /^(?:https?:\/\/)?(?:www\.)?google\.[a-z.]+\/search\?(?:[^#]*&)?q=([^&#]*)/i.exec(text)?.[1];
    if (asked) text = decodeURIComponent(asked.replace(/\+/g, ' '));
    if (!text) return;
    const site = /^(?:https?:\/\/)?((?:[\w-]+\.)+[a-z]{2,})(\/\S*)?$/i.exec(text);
    if (site) {
      const host = site[1]!.toLowerCase().replace(/^www\./, '');
      const path = site[2] ?? '/';
      if (host === 'youtube.com' || host === 'm.youtube.com') {
        const q = /[?&]search_query=([^&]*)/.exec(path)?.[1];
        if (q) return youtubeSearch(desk, app, decodeURIComponent(q.replace(/\+/g, ' ')));
        return youtubeHome(desk, app);
      }
      // The misheard names lead nowhere, as they do on the real web.
      if (/^fand[aeiou]ng[aeiou]\./.test(host) && !host.startsWith('fandango.')) return show(desk, app, 'other', `https://${host}${path}`, `${host}: This site can’t be reached`);
      return show(desk, app, 'other', `https://${host}${path}`, host === 'fandango.com' ? 'Fandango: Movie Tickets and Showtimes' : host);
    }
    desk.node(app.appId, 'g-query').value = text;
    desk.node(app.appId, 'g-youtube').hidden = !/you\s*tube/i.test(text);
    desk.node(app.appId, 'g-wiki').name = `${text} - Wikipedia`;
    show(desk, app, 'google', `https://www.google.com/search?q=${encodeURIComponent(text).replace(/%20/g, '+')}`, `${text} - Google Search`);
  };

  const submit = (desk: FakeDesktop, app: FakeApp, node: FakeNode): void => {
    const text = (node.value ?? '').replace(/\n/g, '');
    if (node.id === 'yt-search') return youtubeSearch(desk, app, text);
    go(desk, app, text);
  };

  /** The page in the other tab, as it was left. */
  let earlier: { page: BrowserState['page']; url: string; title: string } | null = null;
  const current = (desk: FakeDesktop, app: FakeApp) => ({ page: state.page, url: state.url, title: desk.node(app.appId, 'tab-active').name ?? 'New Tab' });

  const swapTabs = (desk: FakeDesktop, app: FakeApp): void => {
    if (!earlier) return;
    const to = earlier;
    earlier = current(desk, app);
    desk.node(app.appId, 'tab-earlier').name = earlier.title;
    show(desk, app, to.page, to.url, to.title);
  };

  const newTab = (desk: FakeDesktop, app: FakeApp): void => {
    state.tabs += 1;
    earlier = current(desk, app);
    state.youtubeQuery = null;
    desk.node(app.appId, 'tab-earlier').hidden = false;
    desk.node(app.appId, 'tab-earlier').name = desk.node(app.appId, 'tab-active').name ?? 'New Tab';
    show(desk, app, 'new-tab', '', 'New Tab');
    desk.focusNode(app.appId, 'address');
  };

  /** Cmd+W closes the tab in front, and the window only when it was the last one. */
  const closeTab = (desk: FakeDesktop, app: FakeApp): void => {
    state.tabs -= 1;
    if (!earlier) {
      app.windows = [];
      return;
    }
    const to = earlier;
    earlier = null;
    desk.node(app.appId, 'tab-earlier').hidden = true;
    show(desk, app, to.page, to.url, to.title);
  };

  const textBox = (id: string, role: 'textfield' | 'searchfield', name: string): FakeNodeSpec => ({ id, role, name, value: '', onChange: 'typed', onPress: 'select-all' });

  const spec: FakeAppSpec = {
    appId: BROWSER,
    name: 'Google Chrome',
    // A link from another app opens in a tab of its own, as the real one does.
    onUrl: ({ desk, app }, url) => {
      newTab(desk, app);
      go(desk, app, url);
    },
    windows: [
      {
        id: 'chrome-main',
        title: 'New Tab - Google Chrome',
        bounds: { x: 60, y: 40, width: 1200, height: 800 },
        root: [
          {
            role: 'tablist',
            name: 'Tabs',
            children: [
              { id: 'tab-earlier', role: 'tab', name: 'New Tab', hidden: true, onPress: 'other-tab' },
              { id: 'tab-active', role: 'tab', name: 'New Tab' },
              { id: 'new-tab', role: 'button', name: 'New Tab', onPress: 'new-tab' },
            ],
          },
          {
            role: 'toolbar',
            name: 'Toolbar',
            children: [{ role: 'button', name: 'Back' }, { role: 'button', name: 'Reload' }, textBox('address', 'textfield', 'Address and search bar')],
          },
          { id: 'page-new-tab', role: 'webarea', name: 'New Tab', children: [{ role: 'heading', name: 'Google' }, textBox('ntp-search', 'searchfield', 'Search Google or type a URL')] },
          {
            id: 'page-google',
            role: 'webarea',
            name: 'Google Search',
            hidden: true,
            children: [
              textBox('g-query', 'searchfield', 'Search'),
              { id: 'g-youtube', role: 'link', name: 'YouTube', onPress: 'open-youtube' },
              { id: 'g-wiki', role: 'link', name: 'Wikipedia', onPress: 'open-other' },
            ],
          },
          {
            id: 'page-youtube',
            role: 'webarea',
            name: 'YouTube',
            hidden: true,
            children: [
              textBox('yt-search', 'searchfield', 'Search'),
              { id: 'yt-go', role: 'button', name: 'Search', onPress: 'yt-go' },
              { id: 'yt-home', role: 'list', name: 'Recommended', children: [{ role: 'link', name: 'Morning jazz for work' }, { role: 'link', name: 'How bridges are built' }] },
              { id: 'yt-results', role: 'list', name: 'Results', hidden: true, children: [{ role: 'link', name: 'Result 1' }, { role: 'link', name: 'Result 2' }, { role: 'link', name: 'Result 3' }] },
            ],
          },
          { id: 'page-other', role: 'webarea', name: 'Page', hidden: true, children: [{ id: 'other-heading', role: 'heading', name: 'A page on the web' }, { role: 'link', name: 'Home' }, { role: 'link', name: 'About' }] },
        ],
      },
    ],
    behaviours: {
      typed: ({ desk, app, node }) => {
        if ((node.value ?? '').includes('\n')) submit(desk, app, node);
      },
      'select-all': ({ node }) => {
        node.selection = { start: 0, end: (node.value ?? '').length };
      },
      'key:enter': ({ desk, app, node }) => {
        if (TEXT_BOXES.has(node.id)) submit(desk, app, node);
      },
      'key:cmd+l': ({ desk, app }) => {
        desk.focusNode(app.appId, 'address');
        const a = desk.node(app.appId, 'address');
        a.selection = { start: 0, end: (a.value ?? '').length };
      },
      'key:cmd+t': ({ desk, app }) => newTab(desk, app),
      'key:cmd+w': ({ desk, app }) => closeTab(desk, app),
      'new-tab': ({ desk, app }) => newTab(desk, app),
      'other-tab': ({ desk, app }) => swapTabs(desk, app),
      'open-youtube': ({ desk, app }) => youtubeHome(desk, app),
      'open-other': ({ desk, app }) => show(desk, app, 'other', 'https://en.wikipedia.org/', 'Wikipedia'),
      'yt-go': ({ desk, app }) => youtubeSearch(desk, app, desk.node(app.appId, 'yt-search').value ?? ''),
    },
  };
  return { spec, state };
}

/** Seconds as a player shows them: 150 is 2:30. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * A browser window playing a video, as a video site shows it: a seek slider that counts
 * seconds and says where it is ("0:38 of 6:45"), and the site's keys (l and j jump ten
 * seconds, the arrows five, k pauses). The slider stays inside the video's length.
 */
export function videoPageApp(appId: string, name: string, title: string, at: number, length = 405): FakeAppSpec {
  const move = (desk: FakeDesktop, app: FakeApp, by: number): void => {
    const seek = desk.node(appId, 'seek');
    seek.value = String(Math.min(length, Math.max(0, Number(seek.value ?? 0) + by)));
    seek.valueText = `${clock(Number(seek.value))} of ${clock(length)}`;
    // The player's own time readout follows the seek bar, as it does on the real page.
    desk.node(appId, 'time').name = `${clock(Number(seek.value))} / ${clock(length)}`;
    app.log.push(`seek:${seek.value}`);
  };
  return {
    appId,
    name,
    windows: [
      {
        id: `${appId}-video`,
        title: `${title} - YouTube - ${name}`,
        bounds: { x: 60, y: 40, width: 1200, height: 800 },
        root: [
          { role: 'toolbar', name: 'Toolbar', children: [{ role: 'button', name: 'Back' }, { id: 'address', role: 'textfield', name: 'Address and search bar', value: 'https://www.youtube.com/watch?v=b7Xq2' }] },
          {
            role: 'webarea',
            name: `${title} - YouTube`,
            children: [
              { role: 'heading', name: title },
              {
                role: 'group',
                name: 'YouTube Video Player',
                children: [
                  { id: 'play', role: 'button', name: 'Pause (k)', onPress: 'playPause' },
                  { id: 'seek', role: 'slider', name: 'Seek slider', value: String(at), min: 0, max: length, valueText: `${clock(at)} of ${clock(length)}`, onChange: 'seeked', bounds: { x: 80, y: 600, width: 1100, height: 6 } },
                  { id: 'time', role: 'text', name: `${clock(at)} / ${clock(length)}` },
                ],
              },
            ],
          },
        ],
      },
    ],
    behaviours: {
      seeked: ({ desk, app }) => move(desk, app, 0),
      playPause: ({ desk, app }) => {
        const play = desk.node(appId, 'play');
        play.name = play.name === 'Pause (k)' ? 'Play (k)' : 'Pause (k)';
        app.log.push(play.name === 'Play (k)' ? 'paused' : 'playing');
      },
      'key:l': ({ desk, app }) => move(desk, app, 10),
      'key:j': ({ desk, app }) => move(desk, app, -10),
      'key:right': ({ desk, app }) => move(desk, app, 5),
      'key:left': ({ desk, app }) => move(desk, app, -5),
    },
  };
}

/**
 * A browser window signed in to one profile, as macOS lists it: three window buttons, here with
 * no names, the first of which closes the window with all its tabs. The other profile is behind
 * the profile button. Choosing it changes this window, where the real browser opens a second one.
 */
export function profilesApp(): FakeAppSpec {
  return {
    appId: BROWSER,
    name: 'Google Chrome',
    windows: [
      {
        id: 'work',
        title: 'Quarterly plan - Google Chrome - Alex (Work)',
        bounds: { x: 60, y: 40, width: 1200, height: 800 },
        root: [
          { role: 'button', name: '', onPress: 'close' },
          { role: 'button', name: '' },
          { role: 'button', name: '' },
          { role: 'tablist', name: 'Tabs', children: [{ role: 'tab', name: 'Quarterly plan' }, { role: 'tab', name: 'Calendar' }, { role: 'button', name: 'New Tab' }] },
          { role: 'toolbar', name: 'Toolbar', children: [{ role: 'button', name: 'Back' }, { role: 'button', name: 'Reload' }, { role: 'textfield', name: 'Address and search bar', value: 'https://docs.example.com/plan' }, { id: 'profile', role: 'button', name: 'Alex (Work)', onPress: 'profiles' }] },
          { id: 'profile-menu', role: 'menu', name: 'Profiles', hidden: true, children: [{ role: 'menuitem', name: 'Alex (Work) alex@work.example' }, { role: 'menuitem', name: 'Sam (Home) sam@example.com', onPress: 'home' }, { role: 'menuitem', name: 'Add profile' }] },
          { id: 'page', role: 'webarea', name: 'Quarterly plan', children: [{ role: 'heading', name: 'Quarterly plan' }] },
        ],
      },
    ],
    behaviours: {
      close: ({ app, window }) => {
        app.windows = app.windows.filter((w) => w !== window);
        app.log.push('closed');
      },
      profiles: ({ desk }) => void (desk.node(BROWSER, 'profile-menu').hidden = false),
      home: ({ desk, app, window }) => {
        desk.node(BROWSER, 'profile-menu').hidden = true;
        desk.node(BROWSER, 'profile').name = 'Sam (Home)';
        desk.node(BROWSER, 'page').name = 'New Tab';
        window.title = 'New Tab - Google Chrome - Sam (Home)';
        app.log.push('home');
      },
    },
  };
}

/** Bungee's own bar, in front of whatever the person was using, as it is when they type a task. */
export function bungeeBar(): FakeAppSpec {
  return { appId: 'app.bungee.desktop', name: 'Bungee', isOwn: true, windows: [{ id: 'bar', title: 'Bungee', bounds: { x: 400, y: 860, width: 600, height: 60 }, root: [] }] };
}

export const LESSONS = 'com.example.lessons';

/** A course page whose buttons show nothing when pressed, as many real pages do. */
export function lessonsApp(): FakeAppSpec {
  const names = ['lm1', 'lm2', 'lm3', 'quiz'];
  return {
    appId: LESSONS,
    name: 'Coursebook',
    windows: [
      {
        id: 'lessons-main',
        title: 'Week 4 - Coursebook',
        bounds: { x: 60, y: 40, width: 1000, height: 700 },
        root: [
          {
            role: 'webarea',
            name: 'Week 4',
            children: [
              { role: 'heading', name: 'Week 4' },
              { role: 'link', name: 'Course home' },
              ...names.map((name) => ({ id: name, role: 'button' as const, name })),
              { role: 'link', name: 'Next week' },
            ],
          },
        ],
      },
    ],
  };
}
