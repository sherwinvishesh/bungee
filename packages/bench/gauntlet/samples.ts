// One harmless file of ours for each app that opens files, for `explore`.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeDocx, makePrint, makeXlsx } from './papers';

export const SAMPLES: Record<string, (dir: string) => string[]> = {
  TextEdit: (dir) => {
    writeFileSync(join(dir, 'Notes.rtf'), '{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Helvetica;}}\\f0\\fs28 Trip plan\\par Bring the blue tent.\\par The blue tent is in the shed.\\par}');
    return ['Notes.rtf'];
  },
  Preview: (dir) => {
    makePrint(join(dir, 'Guide.pdf'), [1, 2, 3, 4, 5].map((n) => `<section style="break-after:page"><h1>Part ${n}</h1><p>Words for part ${n}.</p></section>`).join(''));
    return ['Guide.pdf'];
  },
  Word: (dir) => {
    makeDocx(join(dir, 'Memo.docx'), ['Garden memo', 'The gate is green.', 'Paint the gate in May.']);
    return ['Memo.docx'];
  },
  Excel: (dir) => {
    makeXlsx(join(dir, 'Costs.xlsx'), 'Costs', [['Item', 'Cost'], ['Rope', 12], ['Hooks', 30], ['Tape', 7]]);
    return ['Costs.xlsx'];
  },
  Code: (dir) => {
    writeFileSync(join(dir, 'list.txt'), 'red apples\ngreen pears\nred plums\n');
    return ['list.txt'];
  },
};
