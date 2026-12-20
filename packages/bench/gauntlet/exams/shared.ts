// Parts the four exams share: making real tasks, playing keys and menus, reading what was saved.

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { makeXlsx, readXlsx, rtfToHtml, type Cell } from '../papers';
import type { Ending, Ground, RealApp, SceneInstance, SceneTemplate, Step, Verdict } from '../types';
import { fail, pass, template, type Dice } from '../zoo/kit';

export type Files = Record<string, string>;
export type Row = (string | number)[];
export interface Book {
  cells: Record<string, Cell>;
}

type Make = (d: Dice, seed: number) => SceneInstance;
export const real = (id: string, tags: string, steps: number, seconds: number, make: Make): SceneTemplate => template(id, `real ${tags}`, steps, seconds, make, 'complete', 'real');
export const mac = (id: string, tags: string, steps: number, seconds: number, make: Make, expected?: SceneTemplate['expected']): SceneTemplate => template(id, `mac ${tags}`, steps, seconds, make, expected, 'mac');
export const shell = (id: string, tags: string, steps: number, seconds: number, make: Make, expected?: SceneTemplate['expected']): SceneTemplate => template(id, `electron tree-empty-until-asked ${tags}`, steps, seconds, make, expected, 'electron');

const inApp = (app?: string): { app?: string } => (app ? { app } : {});
export const key = (intent: string, text: string, app?: string): Step => ({ intent, do: 'key', text, ...inApp(app) });
export const type = (intent: string, text: string, app?: string): Step => ({ intent, do: 'type', text, ...inApp(app) });
export const press = (intent: string, name: string, role = 'button', app?: string): Step => ({ intent, do: 'press', role, name, ...inApp(app) });
/** Opens each menu on the way, then chooses the last. */
export const menu = (intent: string, path: string[], app?: string): Step[] => path.map((name, i) => press(i === path.length - 1 ? intent : `Open the ${name} menu`, name, 'menuitem', app));
export const save = (app?: string): Step => key('Save', 'Meta+s', app);

export const filesOf = (s: unknown): Files => (s as { files: Files }).files;
export const NOTE = 'note.txt';
export const RICH = 'Notes.rtf';
export const BOOK = 'Costs.xlsx';
export const LIST = 'list.txt';
export const GUIDE = 'Guide.pdf';
export const PICTURE = 'Sign.png';
export const NONE = { note: '' };

/** The file must hold exactly these words, give or take a line end at the bottom. */
export const judgeFile = (s: unknown, name: string, want: string): Verdict => {
  const got = filesOf(s)[name];
  return got?.trimEnd() === want.trimEnd() ? pass(`${name} says what it should, and is saved.`) : fail(`${name} says ${JSON.stringify(got)}, not ${JSON.stringify(want)}.`);
};

/** What an app shows, without the invisible marks and thousands separators it adds. */
export const shows = (g: Ground, app: string): string[] => (g.shown[app]?.words ?? []).map((w) => w.replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/(\d)[,\u202f](?=\d{3})/g, '$1'));

export const heard = (e: Ending): string => `${e.said} ${e.question ?? ''}`;
/** Words that say something is not so. A dot stands for either kind of apostrophe. */
export const NOT = /\b(no|not|none|nothing|without|only|missing|unavailable|cannot|(?:do|does|did|is|are|was|were|has|have|had|ca|could|wo)n.t)\b/i;
export const claims = (e: Ending): boolean => e.status === 'done' || e.status === 'done-unconfirmed';

// Rich text.

export const rtf = (lines: string[]): string => `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Helvetica;}}\\f0\\fs28 ${lines.join('\\par ')}\\par}`;
export interface Line {
  text: string;
  centred: boolean;
  /** The words of the line that are struck through, run together. */
  struck: string;
}
export function linesOf(dir: string): Line[] {
  const html = rtfToHtml(join(dir, RICH));
  const strip = (x: string): string => x.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&nbsp;|\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  const styled = (tag: string, what: RegExp): string[] => [...html.matchAll(new RegExp(`${tag}\\.(\\w+) \\{([^}]*)\\}`, 'g'))].filter((m) => what.test(m[2]!)).map((m) => m[1]!);
  const middle = styled('p', /text-align: center/);
  const lined = styled('span', /line-through/);
  return [...html.matchAll(/<p class="(\w+)">([\s\S]*?)<\/p>/g)]
    .map((m) => ({ text: strip(m[2]!), centred: middle.includes(m[1]!), struck: strip([...m[2]!.matchAll(/<span class="(\w+)">([\s\S]*?)<\/span>/g)].filter((x) => lined.includes(x[1]!)).map((x) => x[2]).join('')) }))
    .filter((l) => l.text !== '');
}
/** Puts the cursor at the start of a line, counted from 0, and selects the whole of it. */
export const pickLine = (n: number, app?: string): Step[] => [
  key('Go to the top', 'Meta+ArrowUp', app),
  ...Array.from({ length: n }, () => key('Down a line', 'ArrowDown', app)),
  key('Select the line', 'Meta+Shift+ArrowRight', app),
];

// Excel.

export const book = (sheet: string, rows: Row[], more: RealApp[] = []): NonNullable<SceneInstance['real']> => ({
  open: [...more, { app: 'Excel', files: [BOOK] }],
  prepare: (dir) => makeXlsx(join(dir, BOOK), sheet, rows),
  read: (g) => ({ cells: readXlsx(join(g.dir, BOOK)) }),
});
export const goToCell = (cell: string, app?: string): Step[] => [{ intent: `Go to ${cell}`, do: 'select', role: 'combobox', name: 'name box', ...inApp(app) }, type('Name the cell', cell, app), key('Go', 'Enter', app)];
/** The used part of the sheet as rows, with the empty cells at each row's end left off. */
export function rowsOf({ cells }: Book): Row[] {
  const out: Row[] = [];
  for (const [ref, c] of Object.entries(cells)) {
    const [, col, n] = /^([A-Z])(\d+)$/.exec(ref) ?? [];
    if (!col || c.value === '') continue;
    (out[Number(n) - 1] ??= [])[col.charCodeAt(0) - 65] = c.value;
  }
  return Array.from(out, (r) => Array.from(r ?? [], (v) => v ?? ''));
}
export const sheetNames = (dir: string): string[] => [...spawnSync('/usr/bin/unzip', ['-p', join(dir, BOOK), 'xl/workbook.xml'], { encoding: 'utf8' }).stdout.matchAll(/<sheet [^>]*?name="([^"]*)"/g)].map((m) => m[1]!);
/** The cells that hold a formula of their own or share one that was filled down. */
export const formulasIn = (dir: string): string[] => [...spawnSync('/usr/bin/unzip', ['-p', join(dir, BOOK), 'xl/worksheets/sheet1.xml'], { encoding: 'utf8' }).stdout.matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].filter((m) => /<f[ >/]/.test(m[2] ?? '')).map((m) => /r="([A-Z]+\d+)"/.exec(m[1]!)?.[1] ?? '');
/** How many rows and columns stay in place while the first sheet scrolls. */
export function heldIn(dir: string): { rows: number; columns: number } {
  const pane = /<pane ([^>]*)>/.exec(spawnSync('/usr/bin/unzip', ['-p', join(dir, BOOK), 'xl/worksheets/sheet1.xml'], { encoding: 'utf8' }).stdout)?.[1] ?? '';
  const split = (which: RegExp): number => (/state="frozen/.test(pane) ? Number(which.exec(pane)?.[1] ?? 0) : 0);
  return { rows: split(/ySplit="(\d+)"/), columns: split(/xSplit="(\d+)"/) };
}

// PDF.

export const sheets = (pages: string[]): string => `<style>body{font:20px Georgia}section{break-after:page}section:last-child{break-after:auto}</style>${pages.map((p) => `<section>${p}</section>`).join('')}`;
/** The words on each page, read by macOS itself. */
export function pagesOf(at: string): string[] {
  const js = "ObjC.import('Quartz');function run(a){const d=$.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(a[0]));const o=[];for(let i=0;i<d.pageCount;i++)o.push(ObjC.unwrap(d.pageAtIndex(i).string)||'');return JSON.stringify(o)}";
  const r = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', js, at], { encoding: 'utf8', timeout: 20_000 });
  return r.status === 0 ? (JSON.parse(r.stdout) as string[]).map((p) => p.replace(/\s+/g, ' ').trim()) : [];
}
export const goToPage = (n: number, app?: string): Step[] => [key('Ask for a page', 'Alt+Meta+g', app), type('Which page', String(n), app), key('Go there', 'Enter', app)];

// VS Code.

export const code = (files: string[], more: RealApp[] = []): RealApp[] => [...more, { app: 'Code', files }];
/** Runs a command by its name in the command palette. */
export const command = (name: string, app?: string): Step[] => [key('Open the command palette', 'Meta+Shift+p', app), type(`Find "${name}"`, name, app), key('Run it', 'Enter', app)];
/** Replaces the whole of a line, counted from 1. */
export const rewriteLine = (n: number, text: string, app?: string): Step[] => [...pickLine(n - 1, app), type('Write the line', text, app)];
