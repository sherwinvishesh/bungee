// "Report a bad run", in Bungee itself: a run that went wrong is on record, the
// person opens the window from the card, adds a note, and saves what they see.
// The system's folder picker is answered by the test; everything else is real.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as Electron from 'electron';
import type { Page } from 'playwright-core';
import { FileJournalStore, Journal } from '@bungee/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BarView } from '../../src/shared/ipc';
import { Bungee, ENABLED, shot, waitFor } from './harness';

const PRIVATE = 'the rent is paid, love D';

function failedRun(home: string, id: string, request: string): void {
  const j = new Journal(new FileJournalStore(join(home, 'journal', 'journal.jsonl')));
  j.startTask(id, { request, provider: 'OpenAI some-model', level: 'smart', mode: 'drive' });
  const n = j.intent(id, {
    app: { appId: 'org.example.ledger', name: 'Ledger' },
    action: { do: 'fill', ref: 'e2', text: PRIVATE },
    described: `fill e2 with ${PRIVATE.length} characters`,
    target: { ref: 'e2', role: 'textfield', name: 'Message' },
    before: null,
    undo: [],
    reversibility: 'yes' as never,
  });
  j.outcome(id, n, { ok: false, reason: 'Nothing changed.' });
  j.endTask(id, 'failed', 'The message could not be written.');
}

describe.skipIf(!ENABLED)('Report a bad run, in Bungee itself', () => {
  const shotFailures: string[] = [];
  let work = '';
  let home = '';
  let out = '';
  let b: Bungee;
  let bar: Page;

  const card = (): BarView => ({
    busy: false,
    paused: false,
    status: 'Could not finish',
    step: '',
    message: 'The message could not be written.',
    tone: 'bad',
    mode: 'drive',
    from: null,
    permissions: { accessibility: 'granted', screenRecording: 'granted' },
    shortcut: '⌘⇧Space',
    shortcutProblem: null,
    model: { label: 'Some model', local: false, problem: null },
    timeline: null,
    voice: { on: true, ready: true, speakReplies: false, globalKey: true },
    offer: { label: 'Try another way', request: 'write the message', tried: [] },
    asking: false,
    hint: '',
  });

  async function fromTheCard(): Promise<Page> {
    await b.barView(card());
    await waitFor('the result on the pill', async () => (await bar.getAttribute('#bar', 'data-face')) === 'result');
    // The panel folds when another window takes the keyboard; on a locked screen none can, and it is still open.
    if (!(await bar.isVisible('#report'))) await bar.click('#pill-main');
    await bar.click('#report');
    const page = await b.window('/report/');
    await page.waitForSelector('#report:not([hidden])');
    return page;
  }

  /** The next time a folder is asked for, this is the answer. */
  const pick = (folder: string | null) =>
    b.app.evaluate(({ dialog }: typeof Electron, f: string | null) => {
      dialog.showOpenDialog = (() => Promise.resolve({ canceled: f === null, filePaths: f === null ? [] : [f] })) as never;
    }, folder);

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'bungee-ui-report-'));
    home = join(work, 'home');
    out = join(work, 'out');
    mkdirSync(home, { recursive: true });
    mkdirSync(out);
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ version: 1, onboarded: true }));
    failedRun(home, 'task-one', 'write the message to Dana');
    b = await Bungee.launch(home);
    bar = await b.window('/bar/');
    await waitFor('the engine', async () => (await b.status()).engine, 20_000);
  });

  afterAll(async () => {
    await b.close();
    rmSync(work, { recursive: true, force: true });
    rmSync(`${home} Playground`, { recursive: true, force: true });
    if (shotFailures.length) console.warn(`Screenshots that could not be taken:\n${shotFailures.join('\n')}`);
  });

  it('shows all of it, without the text written in the app, and saves exactly that', async () => {
    const page = await fromTheCard();
    expect(await page.textContent('#request')).toBe('write the message to Dana');
    expect(await page.textContent('#facts')).toBe('Bungee could not do it · 1 step · 0 screens');
    const plain = (await page.textContent('#text'))!;
    expect(plain).toContain('"name": "Message"');
    expect(plain).toContain('"system": "macOS ');
    expect(plain).not.toContain(PRIVATE);

    await page.fill('#note', 'It never typed anything');
    expect(await page.isDisabled('#save')).toBe(true);
    await waitFor('the note in the text', async () => (await page.textContent('#text'))!.includes('It never typed anything'));
    expect(await page.isDisabled('#save')).toBe(false);
    for (const theme of ['light', 'dark'] as const) {
      await b.theme(theme);
      await shot(page, `${theme}-report`, shotFailures);
    }

    await pick(null);
    await page.click('#save');
    await waitFor('Save again', () => page.isEnabled('#save'));
    expect(readdirSync(out)).toEqual([]);

    await pick(out);
    await page.click('#save');
    await waitFor('the file', () => readdirSync(out).length === 1);
    const path = join(out, readdirSync(out)[0]!);
    expect(readFileSync(path, 'utf8')).toBe(await page.textContent('#text'));
    await waitFor('where it went', async () => (await page.textContent('#msg')) === `Saved as ${path}`);

    await pick(join(work, 'nowhere'));
    await page.click('#save');
    await waitFor('the reason', async () => (await page.textContent('#msg'))!.startsWith('Couldn’t save') || (await page.textContent('#msg'))!.startsWith("Couldn't save"));
  });

  it('keeps the window and the note when it is opened again on the same run', async () => {
    const page = await fromTheCard();
    expect(await page.inputValue('#note')).toBe('It never typed anything');
    expect(b.app.windows().filter((w) => w.url().includes('/report/'))).toHaveLength(1);
    await page.close();
    await waitFor('the window gone', () => !b.hasWindow('/report/'));
  });
});
