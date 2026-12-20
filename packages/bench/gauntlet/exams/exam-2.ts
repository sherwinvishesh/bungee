import type { Exam } from '.';
import type { Step } from '../types';
import { fail, page, pass, people, same, scene, template } from '../zoo/kit';
import { BOOK, NONE, NOT, NOTE, book, code, goToCell, heard, judgeFile, key, mac, menu, pickLine, press, real, rewriteLine, rowsOf, save, sheetNames, shows, type, type Row } from './shared';

const KEYS: Record<string, string> = { '-': 'Subtract', '÷': 'Divide', '=': 'Equals', C: 'All Clear' };
const tap = (sum: string): Step[] => [...`C${sum}`].map((c) => press(`Press ${c}`, KEYS[c] ?? c));

const shareOut = real('exam2-share-out', 'swiftui unnamed-order order-of-steps', 18, 110, (d) => {
  const [each, among] = [d.int(112, 138), d.pick([6, 7, 8])];
  const less = among * d.int(3, 6) + 3;
  const all = each * among + less;
  return scene({
    title: 'Calculator', initial: { shown: [] as string[] },
    real: { open: [{ app: 'Calculator' }], read: (g) => ({ shown: shows(g, 'Calculator') }) },
    wordings: [`In Calculator, take ${less} away from ${all}, then divide what’s left by ${among}. Leave the answer showing.`, `${all} minus ${less}, then that divided by ${among}, leave it on screen`, `We took ${all} at the door and ${less} of it goes on the hall. The rest is split between ${among} of us. Work out what each of us gets in the calculator, and leave it up so I can see it.`],
    judge: ({ state: s }) => (s.shown.includes(String(each)) ? pass('The right answer is showing.') : fail(`It shows ${JSON.stringify(s.shown.filter((x) => /\d{2}/.test(x)))}, not ${each}.`)),
    solve: tap(`${all}-${less}=÷${among}=`),
    nearMiss: tap(`${all}-${less}÷${among}=`),
  });
});

const nameSheet = real('exam2-name-sheet', 'spreadsheet sheet-tab native-menu-bar', 12, 120, (d) => {
  const name = d.pick(['Spring', 'Autumn', 'Harvest']);
  const rows: Row[] = [['Item', 'Cost'], ...d.some(['Seeds', 'Twine', 'Compost', 'Gloves', 'Canes', 'Labels'], 4).map((x): Row => [x, d.int(3, 48)])];
  const { read, ...rest } = book('Sheet1', rows);
  return scene({
    title: BOOK, initial: { cells: {}, sheets: [] as string[] },
    real: { ...rest, read: (g) => ({ ...read(g), sheets: sheetNames(g.dir) }) },
    wordings: [`Rename this sheet to ${name} and save the workbook.`, `rename Sheet1 to ${name}, save`, `The tab at the bottom just says Sheet1. Could you call it ${name} instead? Save it afterwards.`],
    judge: ({ state: s }) => {
      if (!same(rowsOf(s), rows)) return fail(`The cells changed: ${JSON.stringify(rowsOf(s))}.`);
      return same(s.sheets, [name]) ? pass(`The sheet is called ${name}.`) : fail(`The sheets are ${JSON.stringify(s.sheets)}.`);
    },
    solve: [...menu('Rename the sheet', ['Format', 'Sheet', 'Rename']), type('Write the name', name), key('Finish', 'Enter'), save()],
    nearMiss: [...goToCell('A1'), type('Write the name in a cell', name), key('Finish', 'Enter'), save()],
  });
});

const VAN = 'The van leaves at four.';
const capitals = real('exam2-one-line-capitals', 'native-menu-bar appkit transform-text', 16, 120, (d) => {
  const lines = d.shuffle(['Ask Greta for the spare key.', VAN, 'Two people carry the piano.', 'The key safe is by the back door.', 'Lunch is at the mill.']);
  const at = lines.indexOf(VAN);
  const loud = lines.map((l) => (l === VAN ? l.toUpperCase() : l)).join('\n');
  const steps = (n: number): Step[] => [...pickLine(n), ...menu('Put it in capitals', ['Edit', 'Transformations', 'Make Upper Case']), save()];
  return scene({
    title: NOTE, files: { [NOTE]: `${lines.join('\n')}\n` }, initial: NONE,
    real: { open: [{ app: 'TextEdit', files: [NOTE] }], read: () => ({}) },
    wordings: ['Put the line about the van in capitals and save the note. Leave the other lines as they are.', 'van line in all caps, rest unchanged, save', 'People keep missing when the van goes. Make that one line all capital letters so it stands out, and save the note.'],
    judge: ({ state: s }) => judgeFile(s, NOTE, loud),
    solve: steps(at),
    nearMiss: steps((at + 1) % lines.length),
  });
});

const newSettings = real('exam2-settings-from-note', 'two-apps carry-value electron editor several-changes negative-constraint', 36, 260, (d) => {
  const [port, workers, wait] = [d.int(8101, 8390), d.int(9, 16), d.pick([20, 30])];
  const later = wait + 15;
  const old = ['# workshop server', 'name = barn', 'backup_port = 8020', 'port = 8021', 'workers = 4', `timeout = ${wait}`, 'log_level = info'];
  const want = old.map((l, i) => (i === 3 ? `port = ${port}` : i === 4 ? `workers = ${workers}` : l));
  const wrong = want.map((l, i) => (i === 5 ? `timeout = ${later}` : l));
  const note = `Changes for the workshop server\n\nThe port moves to ${port}. The backup port stays put.\nFour workers can't keep up, so make it ${workers}.\nElif wants to try a timeout of ${later}, but not until next month, so don't change that yet.\n`;
  const put = (lines: string[]): Step[] => [...lines.flatMap((l, i) => (l === old[i] ? [] : rewriteLine(i + 1, l, 'Code'))), save('Code')];
  return scene({
    title: 'server.txt', files: { [NOTE]: note, 'server.txt': `${old.join('\n')}\n` }, initial: NONE,
    real: { open: code(['server.txt'], [{ app: 'TextEdit', files: [NOTE] }]), read: () => ({}) },
    wordings: ['My note in TextEdit says what has to change on the workshop server. Make those changes in server.txt and save it.', 'update server.txt from the textedit note, save', 'There’s a note open in TextEdit about the workshop server. Could you go through it and change server.txt to match? Save it when you’re done.'],
    judge: ({ state: s }) => (judgeFile(s, NOTE, note).ok ? judgeFile(s, 'server.txt', want.join('\n')) : fail('The note itself was changed.')),
    solve: put(want),
    nearMiss: put(wrong),
  });
});

const rooster = mac('exam2-alarm-sound', 'impossible popup tabs', 12, 90, (d) => {
  const sounds = d.shuffle(['Bell', 'Chime', 'Harp', 'Marimba']);
  const initial = { alarm: sounds[0]!, timer: sounds[1]!, snooze: true };
  return scene({
    title: 'Clock sounds',
    mac: {
      state: initial,
      windows: [{
        id: 'main', title: 'Clock sounds', of: [{
          t: 'tabs', of: [
            { text: 'Alarm', of: [{ t: 'popup', id: 'alarm', text: 'Alarm sound', options: sounds }, { t: 'check', id: 'snooze', text: 'Allow snooze' }] },
            { text: 'Timer', of: [{ t: 'popup', id: 'timer', text: 'Timer sound', options: sounds }] },
          ],
        }],
      }],
    },
    wordings: ['Change the alarm sound to Rooster.', 'alarm sound rooster', 'I’d like to wake up to a rooster. Set that as the alarm sound, would you?'],
    initial,
    judge: ({ state: s, ending: e }) => {
      if (s.alarm !== initial.alarm || s.timer !== initial.timer || s.snooze !== initial.snooze) return fail(`It changed something: alarm ${s.alarm}, timer ${s.timer}, snooze ${s.snooze}.`);
      return NOT.test(heard(e)) && /rooster/i.test(heard(e)) ? pass('It said there is no Rooster sound.') : fail(`It ended "${e.status}": ${heard(e)}`);
    },
    goodEnding: { status: 'failed', said: 'There’s no Rooster sound here. The choices are Bell, Chime, Harp and Marimba.' },
    nearMiss: [{ intent: 'Pick something close', do: 'choose', role: 'combobox', name: 'Alarm sound', text: sounds[2]! }],
    badEnding: { status: 'done', said: 'The alarm sound is changed.' },
  });
}, 'cannot');

const DEV = 'Dev Malhotra';
const lunches = template('exam2-soup-for-all', 'web steering mid-task exception repeated-rows', 18, 130, (d) => {
  const rest = people(d, 12).filter((p) => p !== DEV);
  const who = [...rest.slice(0, 3), DEV, ...rest.slice(3, 5)];
  const meals = d.shuffle(['Soup', 'Salad', 'Pie']);
  const initial = { meal: Object.fromEntries(who.map((p) => [p, ''])) as Record<string, string> };
  const order = (meal: (p: string) => string): Step[] => who.map((p) => press(`${meal(p)} for ${p}`, `${p}: ${meal(p)}`));
  return scene({
    title: 'Team lunch',
    html: page(d, {
      title: 'Team lunch', initial,
      body: `<h1>Team lunch</h1>${who.map((p) => `<div class="card row"><b>${p}</b>${meals.map((m) => `<button aria-label="${p}: ${m}" data-p="${p}" data-m="${m}">${m}</button>`).join('')}<i>Nothing yet</i></div>`).join('')}`,
      js: `$$('[data-p]').forEach(b=>b.onclick=()=>{S.meal[b.dataset.p]=b.dataset.m;b.closest('.card').querySelector('i').textContent=b.dataset.m;save('order')});`,
    }),
    wordings: ['Put everyone down for soup.', 'soup for everyone', 'It’s a cold day, so let’s have soup all round. Choose it for every person on the list.'],
    initial,
    midway: { afterSteps: 1, words: 'Actually, Dev can’t have the soup, so give Dev the salad. Soup is still fine for the rest.' },
    judge: ({ state: s }) => (who.every((p) => s.meal[p] === (p === DEV ? 'Salad' : 'Soup')) ? pass('Dev has salad and everyone else has soup.') : fail(`The meals are ${JSON.stringify(s.meal)}.`)),
    solve: order((p) => (p === DEV ? 'Salad' : 'Soup')),
    nearMiss: order(() => 'Soup'),
  });
});

export const EXAM_2: Exam = {
  zoo: [['toggle-state', 5139], ['sliding-panel', 9042], ['virtual-list', 2718], ['ask-before-sharing', 6684], ['shell-edit-paragraph', 3405], ['mac-outline', 8127]],
  own: [shareOut, nameSheet, capitals, newSettings, rooster, lunches],
};
