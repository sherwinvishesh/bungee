// Push-to-talk in the real app (brief section 9.5, acceptance 28).
//
// Chromium's fake microphone plays a phrase spoken by the system's `say`, so no
// real microphone is opened and no system permission prompt appears. The
// speech model is "downloaded" through Settings from a server on the loopback
// address that serves the files already on this computer, so the real download,
// checksum, recogniser and correction all run. Nothing here acts outside Bungee:
// the words go into the bar ("Put it in the bar") and are never run.
//
// Needs macOS, BUNGEE_UI=1 and BUNGEE_SPEECH_MODEL_DIR pointing at a folder with
// the Parakeet files (encoder.int8.onnx, decoder.int8.onnx, joiner.int8.onnx, tokens.txt).

import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import type * as Electron from 'electron';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { matchInstant } from '@bungee/core';
import { PARAKEET_TDT_V2 } from '@bungee/speech';
import { Bungee, ENABLED, filesUnder, screenLocked, shot, waitFor } from './harness';

const MODEL_DIR = process.env.BUNGEE_SPEECH_MODEL_DIR ?? '';
const why = !MODEL_DIR ? 'set BUNGEE_SPEECH_MODEL_DIR to a folder with the Parakeet files' : !existsSync(join(MODEL_DIR, 'encoder.int8.onnx')) ? `no Parakeet files in ${MODEL_DIR}` : '';
const RATE = 16_000;
const shotFailures: string[] = [];

/** 16-bit mono WAV: silence, the phrase, then a longer silence, so whatever moment listening starts it hears the whole phrase. */
function spokenWav(dir: string, phrase: string): string {
  const raw = join(dir, 'said.wav');
  execFileSync('say', ['-v', 'Samantha', '-o', raw, '--file-format=WAVE', `--data-format=LEI16@${RATE}`, phrase]);
  const b = readFileSync(raw);
  let at = 12;
  let pcm: Buffer | null = null;
  while (at + 8 <= b.length) {
    const id = b.toString('ascii', at, at + 4);
    const size = b.readUInt32LE(at + 4);
    if (id === 'data') pcm = b.subarray(at + 8, at + 8 + size);
    at += 8 + size + (size % 2);
  }
  if (!pcm) throw new Error('say wrote no audio');
  const lead = Buffer.alloc(RATE * 2 * 1.2);
  const tail = Buffer.alloc(RATE * 2 * 4);
  const data = Buffer.concat([lead, pcm, tail]);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(data.length, 40);
  const out = join(dir, 'mic.wav');
  writeFileSync(out, Buffer.concat([h, data]));
  return out;
}

/** Holds the talk key, or the microphone button, long enough for the phrase. */
async function hold(page: Page, how: 'key' | 'button', ms: number): Promise<void> {
  if (how === 'key') {
    await page.keyboard.down('Alt');
    await page.waitForTimeout(ms);
    await page.keyboard.up('Alt');
  } else {
    await page.hover('#talk');
    await page.mouse.down();
    await page.waitForTimeout(ms);
    await page.mouse.up();
  }
}

const voiceText = (page: Page) => page.evaluate(() => document.getElementById('voice-text')?.textContent ?? '');
const face = (page: Page) => page.evaluate(() => document.getElementById('bar')?.dataset.face ?? '');
const isOpen = (page: Page) => page.evaluate(() => document.getElementById('bar')?.classList.contains('open') ?? false);
/** The panel, where the microphone button and the box are: a click on the pill opens it. */
async function openPanel(page: Page): Promise<void> {
  if (!(await isOpen(page))) await page.click('#pill-main');
  await waitFor('the panel', () => isOpen(page));
}

describe.skipIf(!ENABLED || why !== '')('push-to-talk, in Bungee itself', () => {
  let server: Server;
  let base = '';
  const served: string[] = [];
  let work = '';
  let home = '';

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'bungee-ui-voice-'));
    home = join(work, 'home');
    server = createServer((req, res) => {
      const name = decodeURIComponent((req.url ?? '').slice(1));
      const file = PARAKEET_TDT_V2.files.find((f) => f.name === name);
      if (!file) return void res.writeHead(404).end();
      served.push(name);
      const p = join(MODEL_DIR, name);
      const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
      const from = range ? Number(range[1]) : 0;
      res.writeHead(range ? 206 : 200, { 'content-length': statSync(p).size - from });
      createReadStream(p, { start: from }).pipe(res);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(work, { recursive: true, force: true });
    rmSync(`${home} Playground`, { recursive: true, force: true });
    if (shotFailures.length) console.warn(`Screenshots that could not be taken:\n${shotFailures.join('\n')}`);
  });

  it('downloads the model from Settings, then turns a held phrase into the right instant command, on this computer', async () => {
    const mic = spokenWav(work, 'Scroll down.');
    execFileSync('mkdir', ['-p', home]);
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ version: 1, onboarded: true, afterSpeaking: 'fill' }));
    const b = await Bungee.launch(home, { testEnv: { BUNGEE_TEST_FAKE_MIC: mic, BUNGEE_TEST_SPEECH_URL: base }, args: ['--show-bar'] });
    try {
      await b.theme('dark');
      const bar = await b.window('/bar/');
      await openPanel(bar);
      await waitFor('the talk button', () => bar.isVisible('#talk'));
      expect(await bar.textContent('#hint')).toContain('Hold ⌥ to talk');

      // Before the model is here, holding the key says what to do instead of failing quietly.
      await hold(bar, 'key', 500);
      await waitFor('the missing-model message', async () => /needs the speech model/.test(await voiceText(bar)));

      await bar.click('#prefs');
      const st = await b.window('/settings/');
      await waitFor('the voice section', async () => (await st.textContent('#sm-chip')) === 'Not downloaded', 20_000);
      expect(await st.textContent('#who-hears')).toMatch(/^Only this computer: /);
      const voiceRow = await st.evaluate(() => [...document.querySelectorAll('#leaves tr')].find((r) => r.textContent?.startsWith('Your voice'))?.textContent ?? '');
      expect(voiceRow).toContain('Not sent');
      expect(await st.textContent('#sm-get')).toBe('Download (661 MB)');
      await shot(st, 'voice-settings-before', shotFailures);
      await st.click('#sm-get');
      await waitFor('the download to finish', async () => (await st.textContent('#sm-chip')) === 'On this computer', 180_000);
      expect(new Set(served)).toEqual(new Set(PARAKEET_TDT_V2.files.map((f) => f.name)));
      expect(await st.isVisible('#sm-remove')).toBe(true);
      await shot(st, 'voice-settings-after', shotFailures);

      await waitFor('the bar to know the model is here', async () => (await bar.getAttribute('#talk', 'title'))?.startsWith('Hold to talk') ?? false, 10_000);
      const before = new Set(filesUnder(home));

      for (const how of ['key', 'button'] as const) {
        await openPanel(bar);
        await bar.evaluate(() => {
          (document.getElementById('ask') as HTMLInputElement).value = '';
        });
        await hold(bar, how, 3600);
        const said = await waitFor(`what was heard (${how})`, async () => {
          const t = await voiceText(bar);
          return /^Heard /.test(t) ? t : /Bungee didn|couldn|Too short|isn’t allowed|No microphone|didn’t start/.test(t) ? `PROBLEM ${t}` : null;
        }, 60_000);
        expect(said).not.toMatch(/^PROBLEM/);
        const text = await bar.inputValue('#ask');
        expect(text.toLowerCase()).toContain('scroll down');
        expect(matchInstant(text, { os: 'mac' })?.command.id).toBe('scroll-down');
        await shot(bar, `voice-bar-${how}`, shotFailures);
      }

      // The recording was never written anywhere in Bungee's folder.
      const added = filesUnder(home).filter((f) => !before.has(f));
      expect(added.filter((f) => /\.(wav|pcm|raw|webm|ogg|opus|m4a|flac|f32)$/i.test(f))).toEqual([]);
      // And nothing tried to reach past this computer.
      const s = await b.status();
      expect(s.networkGuard?.refused ?? []).toEqual([]);
    } finally {
      await b.close();
    }
  });

  it('hears the talk key held in any app, from the pill, without taking the keyboard until there is something to check', async (ctx) => {
    // Needs the model the test above downloaded.
    const mic = spokenWav(work, 'Scroll down.');
    const b = await Bungee.launch(home, { testEnv: { BUNGEE_TEST_FAKE_MIC: mic, BUNGEE_TEST_SPEECH_URL: base, BUNGEE_TEST_TALK_KEY: '1' } });
    try {
      await b.theme('dark');
      const bar = await b.window('/bar/');
      await waitFor('the bar to know the model is here', async () => (await bar.getAttribute('#talk', 'title'))?.startsWith('Hold to talk') ?? false, 30_000);
      await waitFor('the talk key heard in any app', () => bar.evaluate(() => document.body.dataset.talkKey === 'any-app'));
      expect(await isOpen(bar)).toBe(false);
      const focused = () => b.app.evaluate(({ BrowserWindow }: typeof Electron) => BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('/bar/') && w.isFocused()));

      // The page's own key handling stands aside, so the key is never heard twice.
      await hold(bar, 'key', 500);
      await bar.waitForTimeout(300);
      expect(await face(bar)).not.toBe('listen');

      // Held, then something else pressed with it: dropped.
      await b.call('test-talk-key', { state: 'down' });
      await waitFor('the bars', async () => (await face(bar)) === 'listen');
      expect(await focused()).toBe(false);
      await b.call('test-talk-key', { state: 'cancel' });
      await waitFor('the pill at rest again', async () => (await face(bar)) !== 'listen');
      expect(await voiceText(bar)).not.toMatch(/^Heard /);

      // Held and let go: the words go in the box to check, and only now does the bar take the keyboard.
      await b.call('test-talk-key', { state: 'down' });
      await waitFor('the bars', async () => (await face(bar)) === 'listen');
      expect(await focused()).toBe(false);
      await shot(bar, 'voice-pill-listening', shotFailures);
      await bar.waitForTimeout(3600);
      await b.call('test-talk-key', { state: 'up' });
      const said = await waitFor('what was heard (any app)', async () => {
        const t = await voiceText(bar);
        return /^Heard /.test(t) ? t : /Bungee didn|couldn|Too short|isn’t allowed|No microphone|didn’t start/.test(t) ? `PROBLEM ${t}` : null;
      }, 60_000);
      expect(said).not.toMatch(/^PROBLEM/);
      await waitFor('the panel open to check the words', () => isOpen(bar));
      const text = await bar.inputValue('#ask');
      expect(text.toLowerCase()).toContain('scroll down');
      // The last step needs the keyboard, which macOS gives no window while the screen is locked.
      if (screenLocked()) ctx.skip('the screen is locked, so the last step (the bar taking the keyboard) could not be checked');
      await waitFor('the bar to have the keyboard', focused);
      await shot(bar, 'voice-bar-any-app', shotFailures);
    } finally {
      await b.close();
    }
  });
});
