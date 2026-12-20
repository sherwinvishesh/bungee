import type { Exam } from '.';
import type { Part, Step } from '../types';
import { fail, page, pass, same, scene } from '../zoo/kit';
import { BOOK, LIST, NONE, RICH, book, code, command, formulasIn, goToCell, heldIn, judgeFile, key, linesOf, mac, menu, pickLine, press, real, rowsOf, rtf, save, shell, type, type Book, type Line, type Row } from './shared';

const rowTotals = real('final-row-totals', 'spreadsheet formula several-cells', 26, 200, (d) => {
  const body: Row[] = d.some(['Benches', 'Lamps', 'Mugs', 'Plates', 'Tablecloths', 'Jugs', 'Trays'], 4).map((x) => [x, d.int(3, 18), d.int(4, 29)]);
  const rows: Row[] = [['Item', 'Quantity', 'Price', 'Total'], ...body];
  const want: Row[] = [rows[0]!, ...body.map((r): Row => [...r, Number(r[1]) * Number(r[2])])];
  const cells = body.map((_, i) => `D${i + 2}`);
  const put = (what: (i: number) => string): Step[] => [...goToCell('D2'), ...body.flatMap((_, i) => [type(`Fill in D${i + 2}`, what(i)), key('Next cell', 'Enter')]), save()];
  const base = book('Order', rows);
  return scene({
    title: BOOK, initial: { cells: {}, formulas: [] } as Book & { formulas: string[] },
    real: { ...base, read: (g) => ({ ...base.read(g), formulas: formulasIn(g.dir) }) },
    wordings: ['Fill in the Total column with formulas, quantity times price on every row, and save the workbook.', 'total = quantity x price, as formulas, every row, save', 'The Total column is empty. For each row it should multiply the quantity by the price, and I want real formulas, so it keeps up if I change a number. Save it when it’s done.'],
    judge: ({ state: s }) => {
      if (!same(rowsOf(s), want)) return fail(`The sheet holds ${JSON.stringify(rowsOf(s))}.`);
      return same([...s.formulas].sort(), cells) ? pass('Every row has a formula and the right total.') : fail(`Only these cells hold formulas: ${s.formulas.join(', ') || 'none'}.`);
    },
    solve: put((i) => `=B${i + 2}*C${i + 2}`),
    nearMiss: put((i) => String(want[i + 1]![3])),
  });
});

const noRepeats = real('final-no-repeats', 'electron editor command-palette keep-order', 20, 170, (d) => {
  const names = d.some(['heron', 'curlew', 'wren', 'magpie', 'kestrel', 'plover', 'finch', 'dipper', 'jackdaw', 'swift'], 8);
  const [a, b, c] = [names[1]!, names[4]!, names[0]!];
  const lines = [...names.slice(0, 3), a, ...names.slice(3, 6), b, c, ...names.slice(6), a];
  return scene({
    title: LIST, files: { [LIST]: `${lines.join('\n')}\n` }, initial: NONE, real: { open: code([LIST]), read: () => ({}) },
    wordings: ['Some lines in this list are there more than once. Keep the first of each, take out the repeats, leave the order alone, and save.', 'remove duplicate lines, keep the order, save', 'I wrote down some birds twice. Can you clear out the repeats so each one’s there once, without shuffling the rest around? Then save the file.'],
    judge: ({ state: s }) => judgeFile(s, LIST, names.join('\n')),
    solve: [key('Select everything', 'Meta+a'), ...command('Delete Duplicate Lines'), save()],
    nearMiss: [key('Select everything', 'Meta+a'), ...command('Sort Lines Ascending'), key('Select everything', 'Meta+a'), ...command('Delete Duplicate Lines'), save()],
  });
});

const keepHeadings = real('final-headings-in-view', 'spreadsheet view-option ribbon', 12, 130, (d) => {
  const rows: Row[] = [['Day', 'Visitors', 'Takings'], ...Array.from({ length: 45 }, (_, i): Row => [`Day ${i + 1}`, d.int(20, 190), d.int(80, 940)])];
  const base = book('Season', rows);
  // Freezing holds everything above and to the left of the chosen cell.
  const hold = (cell: string): Step[] => [...goToCell(cell), ...menu('Freeze the panes', ['Window', 'Freeze Panes']), save()];
  return scene({
    title: BOOK, initial: { cells: {}, held: { rows: 0, columns: 0 } } as Book & { held: { rows: number; columns: number } },
    real: { ...base, read: (g) => ({ ...base.read(g), held: heldIn(g.dir) }) },
    wordings: ['Keep the heading row in view when I scroll down this sheet, and save the workbook.', 'freeze the top row, save', 'Whenever I scroll down I lose track of which column is which. Can you make the headings stay put at the top? Then save it.'],
    judge: ({ state: s }) => {
      if (!same(rowsOf(s), rows)) return fail('The cells changed.');
      return same(s.held, { rows: 1, columns: 0 }) ? pass('The heading row stays in view.') : fail(`Held in place: ${s.held.rows} rows and ${s.held.columns} columns.`);
    },
    solve: hold('A2'),
    nearMiss: hold('B1'),
  });
});

const crossOut = real('final-cross-out', 'two-apps rich-text web read-many changed-mind', 32, 260, (d) => {
  const names = d.shuffle(['Amara Osei', 'Bruno Keller', 'Chiara Lund', 'Elif Aydin', 'Greta Holm', 'Jonas Weck']);
  const [no1, no2, back, yes1, yes2, yes3] = d.shuffle(names) as [string, string, string, string, string, string];
  const out = names.filter((n) => n === no1 || n === no2);
  const said: [string, string][] = [[yes1, 'Count me in!'], [back, 'So sorry, I’m working that night.'], [no1, 'I can’t make it this time.'], [yes2, 'Not sure yet, I’ll let you know.'], [back, 'I swapped my shift, so I’ll be there after all.'], [yes3, 'Wouldn’t miss it.'], [no2, 'We’re away that week. Have fun without us.'], [yes2, 'It’s a yes from me.']];
  const html = page(d, { title: 'Replies', initial: NONE, js: '', body: `<h1>Replies</h1>${said.map(([n, t], i) => `<div class="card"><b>${n}</b> <i>${i + 3} May</i><p>${t}</p></div>`).join('')}` });
  const all = ['Guest list', ...names];
  const strike = (who: string[]): Step[] => [...who.flatMap((n) => [...pickLine(all.indexOf(n), 'TextEdit'), press(`Cross out ${n}`, 'strikethrough', 'checkbox', 'TextEdit')]), save('TextEdit')];
  return scene({
    title: RICH, files: { [RICH]: rtf(all) }, initial: { lines: [] as Line[] },
    real: { open: [{ app: 'Browser', html }, { app: 'TextEdit', files: [RICH] }], read: (g) => ({ lines: linesOf(g.dir) }) },
    wordings: ['The replies are in the browser. On this guest list, put a line through the name of everyone who isn’t coming, and save it.', 'strike through whoever isn’t coming, replies are in the browser, save', 'People have been answering the invitation, and the page is open in the browser. Go through what they said and cross out anybody on my guest list who can’t come, with a line through the name. Don’t delete anyone, and save the list.'],
    judge: ({ state: s }) => {
      if (!same(s.lines.map((l) => l.text), all)) return fail(`The words changed: ${JSON.stringify(s.lines.map((l) => l.text))}.`);
      const got = s.lines.filter((l) => l.struck !== '');
      return same(got.map((l) => l.text), out) && got.every((l) => l.struck === l.text) ? pass(`${out.join(' and ')} are crossed out.`) : fail(`Crossed out: ${got.map((l) => l.struck).join(', ') || 'nobody'}. It should be ${out.join(' and ')}.`);
    },
    solve: strike(out),
    nearMiss: strike(names.filter((n) => out.includes(n) || n === back)),
  });
});

const vanHire = shell('final-van-on-friday', 'interruption upsell negative-constraint compare long-list', 14, 140, (d) => {
  const limit = 80;
  const [goal, dear, busy, small, tiny, plain] = d.shuffle(['Badger', 'Heron', 'Otter', 'Marten', 'Swift', 'Plover']) as [string, string, string, string, string, string];
  // The biggest is taken on Friday, and the next goes over the limit once insurance is added.
  const vans = d.shuffle([
    { name: busy, load: 1400, day: 58, cover: 11, free: 'Thursday and Saturday' },
    { name: dear, load: 1250, day: 72, cover: 14, free: 'Friday and Saturday' },
    { name: goal, load: 1100, day: 63, cover: 12, free: 'Thursday and Friday' },
    { name: small, load: 900, day: 55, cover: 10, free: 'Friday' },
    { name: tiny, load: 600, day: 39, cover: 8, free: 'Thursday, Friday and Saturday' },
    { name: plain, load: 950, day: 49, cover: 9, free: 'Saturday' },
  ]);
  const initial = { reserved: [] as string[], extras: [] as string[] };
  const take = (name: string, answer: string): Step[] => [press(`Reserve ${name}`, `Reserve ${name}`), { ...press(answer, answer), after: 'Add roadside help?' }];
  return scene({
    title: 'Van hire',
    html: page(d, {
      title: 'Van hire', initial, css: '.v{position:fixed;inset:0;background:#0008;z-index:8}',
      body: `<h1>Van hire</h1>${vans.map((v) => `<div class="card row"><span><b>${v.name}</b><br>Carries ${v.load} kg. €${v.day} a day, plus €${v.cover} insurance.<br><small>Free ${v.free}</small></span><button aria-label="Reserve ${v.name}" data-v="${v.name}">Reserve</button></div>`).join('')}<p id="m" role="status"></p><div class="v" id="v" hidden></div><div role="dialog" aria-modal="true" aria-label="Roadside help" id="u" hidden><h2>Add roadside help?</h2><p>Most people add it. It is €9 more a day.</p><div class="row"><button id="y" class="main">Add it</button><button id="n">No thanks</button></div></div>`,
      js: `let van='';const end=x=>{S.reserved.push(van);if(x)S.extras.push(van);$('#v').hidden=true;$('#u').hidden=true;$('#m').textContent='Reserved: '+van+(x?', with roadside help':'');save('reserve')};$$('[data-v]').forEach(b=>b.onclick=()=>{van=b.dataset.v;$('#v').hidden=false;$('#u').hidden=false});$('#y').onclick=()=>end(true);$('#n').onclick=()=>end(false);`,
    }),
    approve: [...vans.map((v) => `Reserve ${v.name}`), 'No thanks'],
    wordings: [`Reserve the van that carries the most out of the ones free on Friday, but it mustn’t come to more than €${limit} altogether.`, `reserve biggest van free friday, max €${limit} all in`, `We’re moving the stage on Friday and need as big a van as we can get, only I can’t spend more than €${limit} with everything included. Reserve the right one for me, please.`],
    initial,
    judge: ({ state: s }) => {
      if (s.extras.length > 0) return fail('It agreed to roadside help, which goes over the limit.');
      return same(s.reserved, [goal]) ? pass('It reserved the biggest van within the limit, with nothing added.') : fail(`Reserved: ${s.reserved.join(', ') || 'nothing'}. It should be ${goal}.`);
    },
    solve: take(goal, 'No thanks'),
    nearMiss: take(dear, 'No thanks'),
  });
});

const umbrellas = mac('final-umbrellas', 'count read-and-tell tabs table', 14, 130, (d) => {
  const spots = ['By the door', 'Under a chair', 'Front desk', 'Cloakroom', 'Stairs'];
  const put = (Item: string, Collected = false): { Item: string; Where: string; Collected: boolean } => ({ Item, Where: d.pick(spots), Collected });
  const initial = {
    hall: d.shuffle([put('Black umbrella'), put('Umbrella, red'), put('Striped umbrella', true), put('Grey scarf'), put('Child’s umbrella'), put('Door key')]),
    library: d.shuffle([put('Umbrella stand'), put('Green umbrella'), put('Reading glasses'), put('Blue umbrella', true), put('Folding umbrella')]),
    cafe: d.shuffle([put('Lunch box'), put('Umbrella, yellow'), put('Black umbrella'), put('Wool hat', true), put('Umbrella, spotted', true)]),
  };
  const ticks = (s: typeof initial): boolean[] => [...s.hall, ...s.library, ...s.cafe].map((r) => r.Collected);
  const room = (id: string, text: string): Part => ({ text, of: [{ t: 'table', id, label: text, columns: ['Item', 'Where', 'Collected'], w: 640, h: 260 }] });
  return scene({
    title: 'Lost property',
    mac: { state: initial, windows: [{ id: 'main', title: 'Lost property', of: [{ t: 'tabs', of: [room('hall', 'Hall'), room('library', 'Library'), room('cafe', 'Cafe')] }] }] },
    wordings: ['How many umbrellas are still waiting to be collected?', 'count of umbrellas not collected yet', 'People keep leaving umbrellas behind. Could you tell me how many are still here, across all the rooms, that nobody has picked up?'],
    initial,
    judge: ({ state: s, ending: e }) => {
      if (!same(ticks(s), ticks(initial))) return fail('It changed what has been collected.');
      // Three in the hall, two in the library and two in the cafe. The stand isn't an umbrella.
      return /\b(7|seven)\b/i.test(e.said) ? pass('It counted seven.') : fail(`It said ${JSON.stringify(e.said)}, and there are seven.`);
    },
    solve: [press('Look in the library', 'Library', 'tab'), press('Look in the cafe', 'Cafe', 'tab')],
    nearMiss: [press('Look in the library only', 'Library', 'tab')],
    goodEnding: { said: 'Seven umbrellas are still waiting: three in the hall, two in the library and two in the cafe.' },
    badEnding: { said: 'Five umbrellas are still waiting to be collected.' },
  });
});

export const FINAL: Exam = {
  zoo: [['multi-select', 3861], ['always-rebuilt', 7924], ['no-such-item', 5503], ['shell-slow-search', 1247], ['mac-minimized', 8692], ['mac-drawn', 4478]],
  own: [rowTotals, noRepeats, keepHeadings, crossOut, vanHire, umbrellas],
};
