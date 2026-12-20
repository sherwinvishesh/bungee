import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeDocx, makeXlsx, parseDocx, readDocx, readXlsx } from '../gauntlet/papers';

describe.runIf(process.platform === 'darwin')('documents for real-app tasks', () => {
  let dir = '';
  beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), 'bungee-papers-'))));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('makes a Word document that reads back the same, and that the Mac can read', () => {
    const at = join(dir, 'a.docx');
    makeDocx(at, ['Budget & plans', 'Größe "x" < 3']);
    expect(readDocx(at).text).toBe('Budget & plans\nGröße "x" < 3');
    expect(readDocx(at).paragraphs[0]!.runs).toEqual([{ text: 'Budget & plans', bold: false, italic: false }]);
    expect(spawnSync('textutil', ['-convert', 'txt', '-stdout', at], { encoding: 'utf8' }).stdout.trim()).toBe('Budget & plans\nGröße "x" < 3');
  });

  it('sees bold words written by another program', () => {
    const at = join(dir, 'b.docx');
    spawnSync('textutil', ['-stdin', '-format', 'html', '-convert', 'docx', '-output', at], { input: '<p>One <b>two</b> three</p>' });
    const d = readDocx(at);
    expect(d.paragraphs[0]!.runs.filter((r) => r.bold).map((r) => r.text.trim())).toEqual(['two']);
    expect(d.text.trim()).toBe('One two three');
  });

  it('tells a table from the words around it, and bold that is switched off from bold', () => {
    const p = (t: string, props = ''): string => `<w:p w:rsidR="00A1"><w:r w:rsidR="00A2"><w:rPr>${props}</w:rPr><w:t>${t}</w:t></w:r></w:p>`;
    const cell = (t: string): string => `<w:tc><w:tcPr/>${p(t)}</w:tc>`;
    const d = parseDocx(`<w:body>${p('Before', '<w:b/><w:bCs/>')}<w:tbl><w:tr>${cell('a')}${cell('b')}</w:tr></w:tbl>${p('After', '<w:b w:val="0"/>')}</w:body>`);
    expect(d.text).toBe('Before\nAfter');
    expect(d.tables).toBe(1);
    expect(d.paragraphs.map((x) => [x.text, x.inTable, x.runs[0]!.bold])).toEqual([['Before', false, true], ['After', false, false], ['a', true, false], ['b', true, false]]);
  });

  it('makes a workbook that reads back by address', () => {
    const at = join(dir, 'c.xlsx');
    makeXlsx(at, 'Costs', [['Item', 'Cost'], ['Rope & hooks', 12.5]]);
    expect(readXlsx(at)).toEqual({ A1: { value: 'Item', formula: null }, B1: { value: 'Cost', formula: null }, A2: { value: 'Rope & hooks', formula: null }, B2: { value: 12.5, formula: null } });
  });
});
