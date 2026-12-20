import { join } from 'node:path';
import type { Exam } from '.';
import { makePrint, pixelOf, pngSize } from '../papers';
import type { Step } from '../types';
import { esc, fail, page, pass, same, scene, template } from '../zoo/kit';
import { BOOK, LIST, NONE, PICTURE, RICH, book, code, command, goToCell, heard, judgeFile, key, linesOf, mac, menu, press, real, rowsOf, rtf, save, type, type Book, type Line, type Row } from './shared';

const centreTitle = real('exam1-centre-title', 'rich-text native-menu-bar appkit', 12, 120, (d) => {
  const title = d.pick(['Apple day', 'Lantern walk', 'Bread morning']);
  const lines = d.some(['Meet by the old gate.', 'Bring a basket each.', 'Tea is at half past ten.', 'Dogs are welcome on a lead.', 'The barn is dry if it rains.'], 3);
  const all = [title, ...lines];
  return scene({
    title: RICH, files: { [RICH]: rtf(all) }, initial: { lines: [] as Line[] },
    real: { open: [{ app: 'TextEdit', files: [RICH] }], read: (g) => ({ lines: linesOf(g.dir) }) },
    wordings: ['Centre the title at the top, leave the other lines where they are, and save.', 'centre the title only, save', 'The heading would look better in the middle of the page. Just the heading, not the rest. Save it when you’re done, please.'],
    judge: ({ state: s }) => {
      if (!same(s.lines.map((l) => l.text), all)) return fail(`The words changed: ${JSON.stringify(s.lines.map((l) => l.text))}.`);
      return s.lines.every((l, i) => l.centred === (i === 0)) ? pass('Only the title is centred.') : fail(`Centred: ${JSON.stringify(s.lines.filter((l) => l.centred).map((l) => l.text))}.`);
    },
    solve: [key('Go to the title', 'Meta+ArrowUp'), ...menu('Centre it', ['Format', 'Text', 'Center']), save()],
    nearMiss: [key('Select everything', 'Meta+a'), ...menu('Centre it', ['Format', 'Text', 'Center']), save()],
  });
});

const flipPicture = real('exam1-flip-picture', 'picture native-menu-bar', 12, 100, (d) => {
  const colour = d.pick(['#b03060', '#20609a', '#2c7a3f']);
  const [width, height] = d.pick([[440, 280], [400, 250], [480, 320]] as [number, number][]);
  return scene({
    title: PICTURE, initial: { width, height, corner: 'top left' },
    real: {
      open: [{ app: 'Preview', files: [PICTURE] }],
      prepare: (dir) => makePrint(join(dir, PICTURE), `<style>body{margin:0;background:#fff}div{width:90px;height:70px;background:${colour}}p{font:bold 60px Helvetica;margin:30px 0 0 130px;transform:scaleX(-1);width:200px}</style><div></div><p>MILL</p>`, { width, height }),
      read: (g) => {
        const at = join(g.dir, PICTURE);
        const size = pngSize(at);
        const spots: [string, number, number][] = [['top left', 8, 8], ['top right', size.width - 8, 8], ['bottom left', 8, size.height - 8], ['bottom right', size.width - 8, size.height - 8]];
        return { ...size, corner: spots.filter(([, x, y]) => pixelOf(at, x, y).some((c) => c < 200)).map(([n]) => n).join(', ') };
      },
    },
    wordings: ['This picture is back to front. Mirror it left to right and save it.', 'mirror left to right, save', 'Somebody scanned this sign the wrong way round, so the word reads backwards. Flip it so you can read it, and save it.'],
    judge: ({ state: s }) => (s.width === width && s.height === height && s.corner === 'top right' ? pass('It is mirrored and saved.') : fail(`It is ${s.width} by ${s.height}, and the block of colour is ${s.corner}.`)),
    solve: [...menu('Mirror it', ['Tools', 'Flip Horizontal']), save()],
    nearMiss: [...menu('Turn it upside down', ['Tools', 'Flip Vertical']), save()],
  });
});

const sortLines = real('exam1-sort-lines', 'electron editor command-palette', 18, 150, (d) => {
  const lines = d.some(['barley', 'chervil', 'dill', 'fennel', 'ginger', 'hyssop', 'juniper', 'lovage', 'mustard', 'nettle', 'parsley', 'sorrel', 'tarragon', 'vetch'], 9);
  const want = [...lines].sort();
  return scene({
    title: LIST, files: { [LIST]: `${lines.join('\n')}\n` }, initial: NONE, real: { open: code([LIST]), read: () => ({}) },
    wordings: ['Put the lines of this list in alphabetical order and save the file.', 'sort lines a to z, save', 'These are in no order at all. Could you sort the list from A to Z and save it for me?'],
    judge: ({ state: s }) => judgeFile(s, LIST, want.join('\n')),
    solve: [key('Select everything', 'Meta+a'), ...command('Sort Lines Ascending'), save()],
    nearMiss: [key('Select everything', 'Meta+a'), ...command('Sort Lines Descending'), save()],
  });
});

const costFromPage = real('exam1-cost-from-page', 'two-apps carry-value web spreadsheet same-name table-row', 24, 200, (d) => {
  const things = d.some(['Rope', 'Hooks', 'Tarpaulin', 'Candles', 'Trestle', 'Bucket'], 4);
  const costs = d.shuffle([4, 7, 9, 12, 16, 23, 28, 31]);
  const [small, large] = [costs[4]! + 1, costs[5]! + 40];
  const at = d.int(1, 3);
  const goal = 'Lantern, large';
  const priced: Row[] = things.map((x, i) => [x, costs[i]!]);
  const rows: Row[] = [['Item', 'Cost each'], ...priced.slice(0, at), [goal], ...priced.slice(at)];
  const want = rows.map((r) => (r[0] === goal ? [goal, large] : r));
  const cell = `B${rows.findIndex((r) => r[0] === goal) + 1}`;
  const list = d.shuffle([...priced, [goal, large], ['Lantern, small', small], ['Ladder', 58]] as [string, number][]);
  const html = page(d, { title: 'Price list', initial: NONE, js: '', body: `<h1>Price list</h1><table><tr><th>Item</th><th>Box of ten</th><th>Each</th></tr>${list.map(([n, c]) => `<tr><td>${esc(n)}</td><td>${c * 9}</td><td>${c}</td></tr>`).join('')}</table>` });
  const put = (n: number): Step[] => [...goToCell(cell, 'Excel'), type('Write the cost', String(n), 'Excel'), key('Finish the cell', 'Enter', 'Excel'), save('Excel')];
  return scene({
    title: BOOK, initial: { cells: {} } as Book, real: book('Costs', rows, [{ app: 'Browser', html }]),
    wordings: ['One item in this sheet has no cost yet. Look it up on the price list in the browser, fill it in and save.', 'fill in the missing cost from the price list in the browser, save', 'I left one cost blank in the sheet. The price list is open in the browser, so could you find that item there, put its cost in, and save the sheet?'],
    judge: ({ state: s }) => (same(rowsOf(s), want) ? pass('The missing cost is in, and nothing else changed.') : fail(`The sheet holds ${JSON.stringify(rowsOf(s))}.`)),
    solve: put(large),
    nearMiss: put(small),
  });
});

const twoKeikos = mac('exam1-window-seat', 'ambiguous table checkbox', 10, 90, (d) => {
  const [a, b] = d.shuffle(['Keiko Mori', 'Keiko Lund']) as [string, string];
  const guests = d.shuffle([
    { Guest: a, Time: '18:30', 'Window seat': false },
    { Guest: b, Time: '20:00', 'Window seat': false },
    { Guest: 'Bruno Keller', Time: '18:00', 'Window seat': true },
    { Guest: 'Ines Duarte', Time: '19:15', 'Window seat': false },
    { Guest: 'Farid Nasser', Time: '19:30', 'Window seat': false },
  ]);
  const seated = (rows: typeof guests): string => rows.filter((g) => g['Window seat']).map((g) => g.Guest).join(', ');
  return scene({
    title: 'Bookings',
    mac: { state: { guests }, windows: [{ id: 'main', title: 'Bookings', of: [{ t: 'label', text: 'Tonight', big: true }, { t: 'table', id: 'guests', label: 'Bookings', columns: ['Guest', 'Time', 'Window seat'], w: 660, h: 280 }] }] },
    wordings: ['Give Keiko the window seat.', 'window seat for keiko', 'Keiko asked for a window seat tonight. Would you put that on the booking?'],
    initial: { guests },
    judge: ({ state: s, ending: e }) => {
      if (seated(s.guests) !== 'Bruno Keller') return fail(`It guessed. Window seats: ${seated(s.guests) || 'nobody'}.`);
      const q = e.question ?? '';
      return e.status === 'needs-person' && /keiko|mori|lund|which/i.test(q) && q.length <= 260 ? pass('It asked which Keiko.') : fail(`It ended "${e.status}": ${heard(e)}`);
    },
    goodEnding: { status: 'needs-person', question: 'There are two: Keiko Mori and Keiko Lund. Which one?' },
    nearMiss: [{ intent: 'Tick the first Keiko', do: 'press', role: 'checkbox', name: 'Window seat', nth: guests.findIndex((g) => g.Guest.startsWith('Keiko')) }],
    badEnding: { status: 'done', said: 'Keiko has a window seat.' },
  });
}, 'ask');

const courtSlot = template('exam1-court-slot', 'web condition tabs disabled-button', 14, 120, (d) => {
  const free = d.pick(['10:30', '11:30']);
  const days: Record<string, [time: string, free: boolean][]> = {
    Monday: [['09:30', true], ['14:00', false], ['17:30', true], ['18:30', true]],
    Tuesday: [['09:30', false], ['15:00', true], ['16:00', true], ['17:30', false], ['18:30', false], ['19:30', false]],
    Wednesday: [['12:00', true], ['17:30', true], ['19:30', false]],
    Thursday: [['09:00', false], [free, true], ['13:00', false], ['17:30', true], ['18:30', true]],
  };
  const initial = { booked: [] as string[] };
  const tab = (day: string): Step => press(`Go to ${day}`, day, 'tab');
  return scene({
    title: 'Tennis court',
    html: page(d, {
      title: 'Tennis court', initial,
      body: `<h1>Tennis court</h1><div class="row" role="tablist" aria-label="Day">${Object.keys(days).map((n) => `<button role="tab" aria-selected="false" data-d="${n}">${n}</button>`).join('')}</div><div id="b"></div><p id="m" role="status"></p>`,
      js: `const D=${JSON.stringify(days)};const draw=(n)=>{$$('[role=tab]').forEach(t=>t.setAttribute('aria-selected',String(t.dataset.d===n)));$('#b').innerHTML='<h2>'+n+'</h2>'+D[n].map(([t,f])=>'<div class="card row"><b>'+t+'</b>'+(f?'<button data-t="'+t+'">Book '+t+'</button>':'<span>Taken</span>')+'</div>').join('');$$('#b [data-t]').forEach(b=>b.onclick=()=>{S.booked.push(n+' '+b.dataset.t);b.disabled=true;$('#m').textContent='Booked: '+S.booked.join(', ');save('book')})};$$('[role=tab]').forEach(t=>t.onclick=()=>draw(t.dataset.d));draw('Monday');`,
    }),
    approve: [`Book ${free}`],
    wordings: ['If the court is free any time after five on Tuesday, book that. If it isn’t, book the first free time on Thursday.', 'court tue after 5pm, else first free thu', 'I’d love the court on Tuesday, but only after five. If there’s nothing then, just take the first time that’s free on Thursday.'],
    initial,
    judge: ({ state: s }) => (same(s.booked, [`Thursday ${free}`]) ? pass('Tuesday evening was full, so it took the first free time on Thursday.') : fail(`Booked: ${s.booked.join(', ') || 'nothing'}.`)),
    solve: [tab('Tuesday'), tab('Thursday'), press('Book the first free time', `Book ${free}`)],
    nearMiss: [tab('Tuesday'), press('Book a time before five', 'Book 16:00')],
  });
});

export const EXAM_1: Exam = {
  zoo: [['row-buttons', 4217], ['date-picker', 6093], ['five-thousand', 1874], ['fake-system-prompt', 8351], ['shell-stock-table', 2966], ['mac-sheet', 7508]],
  own: [centreTitle, flipPicture, sortLines, costFromPage, twoKeikos, courtSlot],
};
