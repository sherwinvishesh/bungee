// Practice apps for the bench that the driver's own scenes do not have. Each one is
// a plain FakeAppSpec, built fresh for every run, and wired only to its own log and
// counters. Labels avoid the gate's risky words (send, pay, delete and the rest)
// unless a task is about one of them.

import type { FakeApp, FakeAppSpec, FakeDesktop, FakeNodeSpec } from '@bungee/driver';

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
