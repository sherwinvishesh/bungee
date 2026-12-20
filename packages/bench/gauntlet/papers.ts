// Makes the documents real-app tasks start from, and reads them back for the judge.
// Everything stays in the run's own folder.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { throwawayBrowser } from './browser';

function run(cmd: string, args: string[], cwd?: string): string {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 32 << 20, ...(cwd ? { cwd } : {}) });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${(r.stderr || r.error?.message || '').trim().slice(0, 200)}`);
  return r.stdout;
}

const xml = (s: string): string => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const plain = (s: string): string =>
  s.replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** Zips parts, given by their path inside the file, into a new document. */
function pack(to: string, parts: Record<string, string>): void {
  const dir = mkdtempSync(`${to}-parts-`);
  try {
    for (const [name, text] of Object.entries(parts)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    run('/usr/bin/zip', ['-q', '-X', to, ...Object.keys(parts)], dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const rels = (type: string, target: string): string =>
  `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/></Relationships>`;
const types = (parts: Record<string, string>): string =>
  `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${Object.entries(parts).map(([p, t]) => `<Override PartName="${p}" ContentType="application/vnd.openxmlformats-officedocument.${t}+xml"/>`).join('')}</Types>`;

/** A Word document with one paragraph for each string. */
export function makeDocx(to: string, paragraphs: string[]): void {
  pack(to, {
    '[Content_Types].xml': types({ '/word/document.xml': 'wordprocessingml.document.main' }),
    '_rels/.rels': rels('officeDocument', 'word/document.xml'),
    'word/document.xml': `${HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs.map((p) => `<w:p><w:r><w:t xml:space="preserve">${xml(p)}</w:t></w:r></w:p>`).join('')}<w:sectPr/></w:body></w:document>`,
  });
}

export interface Paragraph {
  text: string;
  runs: { text: string; bold: boolean; italic: boolean }[];
  style: string;
  /** Part of a table. */
  inTable: boolean;
}

export interface Docx {
  paragraphs: Paragraph[];
  /** The words outside tables, a line for each paragraph. */
  text: string;
  tables: number;
}

export const readDocx = (at: string): Docx => parseDocx(run('/usr/bin/unzip', ['-p', at, 'word/document.xml']));

export function parseDocx(doc: string): Docx {
  const tables = doc.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g) ?? [];
  const on = (props: string, tag: string): boolean => new RegExp(`<w:${tag}(?:/>|\\s+w:val="(?:1|true|on)"\\s*/>)`).test(props);
  const read = (part: string, inTable: boolean): Paragraph[] =>
    (part.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []).map((p) => {
      const runs = (p.match(/<w:r[ >][\s\S]*?<\/w:r>/g) ?? []).map((r) => {
        const props = /<w:rPr>[\s\S]*?<\/w:rPr>/.exec(r)?.[0] ?? '';
        return { text: plain([...r.matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => m[1]).join('')), bold: on(props, 'b'), italic: on(props, 'i') };
      }).filter((r) => r.text !== '');
      return { runs, text: runs.map((r) => r.text).join(''), style: /<w:pStyle w:val="([^"]*)"/.exec(p)?.[1] ?? '', inTable };
    });
  const paragraphs = [...read(doc.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, ''), false), ...tables.flatMap((t) => read(t, true))];
  return { paragraphs, text: paragraphs.filter((p) => !p.inTable).map((p) => p.text).join('\n'), tables: tables.length };
}

const column = (n: number): string => (n >= 26 ? column(Math.floor(n / 26) - 1) : '') + String.fromCharCode(65 + (n % 26));

/** A workbook with one sheet. */
export function makeXlsx(to: string, sheet: string, rows: (string | number)[][]): void {
  const cells = rows.map((r, y) => `<row r="${y + 1}">${r.map((v, x) => (typeof v === 'number' ? `<c r="${column(x)}${y + 1}"><v>${v}</v></c>` : `<c r="${column(x)}${y + 1}" t="inlineStr"><is><t>${xml(v)}</t></is></c>`)).join('')}</row>`).join('');
  pack(to, {
    '[Content_Types].xml': types({ '/xl/workbook.xml': 'spreadsheetml.sheet.main', '/xl/worksheets/sheet1.xml': 'spreadsheetml.worksheet' }),
    '_rels/.rels': rels('officeDocument', 'xl/workbook.xml'),
    'xl/_rels/workbook.xml.rels': rels('worksheet', 'worksheets/sheet1.xml'),
    'xl/workbook.xml': `${HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xml(sheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/worksheets/sheet1.xml': `${HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${cells}</sheetData></worksheet>`,
  });
}

export interface Cell {
  value: string | number;
  formula: string | null;
}

/** The first sheet, by address: `cells.B7`. */
export function readXlsx(at: string): Record<string, Cell> {
  const strings = /xl\/sharedStrings\.xml/.test(run('/usr/bin/unzip', ['-l', at]))
    ? (run('/usr/bin/unzip', ['-p', at, 'xl/sharedStrings.xml']).match(/<si>[\s\S]*?<\/si>/g) ?? []).map((s) => plain([...s.matchAll(/<t(?: [^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join('')))
    : [];
  const out: Record<string, Cell> = {};
  for (const m of run('/usr/bin/unzip', ['-p', at, 'xl/worksheets/sheet1.xml']).matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const ref = /r="([A-Z]+\d+)"/.exec(m[1]!)?.[1];
    const kind = /t="(\w+)"/.exec(m[1]!)?.[1] ?? 'n';
    const inside = m[2] ?? '';
    const v = /<v>([\s\S]*?)<\/v>/.exec(inside)?.[1];
    const f = /<f(?: [^>]*)?>([\s\S]*?)<\/f>/.exec(inside)?.[1];
    const inline = [...inside.matchAll(/<t(?: [^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('');
    if (!ref || (v === undefined && !inline)) continue;
    out[ref] = { value: kind === 's' ? (strings[Number(v)] ?? '') : kind === 'inlineStr' ? plain(inline) : kind === 'str' ? plain(v ?? '') : Number(v), formula: f ? plain(f) : null };
  }
  return out;
}

/** Prints a page of ours to a PDF, or takes a picture of it, with the test browser and no window. */
export function makePrint(to: string, html: string, size?: { width: number; height: number }): void {
  const dir = mkdtempSync(`${to}-print-`);
  try {
    const page = join(dir, 'page.html');
    writeFileSync(page, html);
    const how = size ? [`--screenshot=${to}`, `--window-size=${size.width},${size.height}`, '--hide-scrollbars'] : [`--print-to-pdf=${to}`, '--no-pdf-header-footer'];
    run(throwawayBrowser(), ['--headless=new', `--user-data-dir=${join(dir, 'profile')}`, '--no-first-run', '--use-mock-keychain', ...how, `file://${page}`]);
    if (!existsSync(to)) throw new Error('The page was not printed.');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** The colour at a place in a picture, as [red, green, blue]. */
export function pixelOf(at: string, x: number, y: number): [number, number, number] {
  const bmp = `${at}.look.bmp`;
  try {
    run('/usr/bin/sips', ['-s', 'format', 'bmp', at, '--out', bmp]);
    const b = readFileSync(bmp);
    const [start, width, height, bytes] = [b.readUInt32LE(10), b.readInt32LE(18), b.readInt32LE(22), b.readUInt16LE(28) / 8] as const;
    const row = Math.ceil((width * bytes) / 4) * 4;
    // A positive height means the rows are stored from the bottom up.
    const i = start + (height > 0 ? height - 1 - y : y) * row + x * bytes;
    return [b[i + 2]!, b[i + 1]!, b[i]!];
  } finally {
    rmSync(bmp, { force: true });
  }
}

/** A rich text file as simple HTML, so the judge can see what is bold. */
export const rtfToHtml = (at: string): string => run('/usr/bin/textutil', ['-convert', 'html', '-stdout', at]);

/** Width and height of a PNG, from its header. */
export function pngSize(at: string): { width: number; height: number } {
  const b = readFileSync(at);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}
