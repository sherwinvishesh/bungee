// Acceptance 28, the speech half: spoken phrases become the right instant command,
// on this computer. Clips are made with the macOS `say` command (synthetic voices,
// not a microphone), recognised by the real model through sherpa-onnx, corrected,
// and matched. The network guard is on throughout and must refuse nothing, and the
// process must hold no internet socket after recognising, which also covers the
// native library.
//
// Needs macOS (for `say`) and BUNGEE_SPEECH_MODEL_DIR pointing at a folder holding
// the Parakeet files from the catalog. Skipped otherwise, with the reason printed.

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { matchInstant } from '@bungee/core';
import { afterAll, describe, expect, it } from 'vitest';
import { installNetworkGuard } from '../../../core/src/privacy/network-guard';
import { PARAKEET_TDT_V2 } from '../../src/catalog';
import { nothingSaid, Recognizer, type SherpaModule } from '../../src/recognizer';
import { CommandSnapper, resolveSpoken } from '../../src/snap';

const run = promisify(execFile);
const modelDir = process.env.BUNGEE_SPEECH_MODEL_DIR ?? '';
const why = process.platform !== 'darwin' ? 'needs macOS for the say command' : !modelDir ? 'set BUNGEE_SPEECH_MODEL_DIR to a folder with the Parakeet files' : '';
if (why) console.log(`speech live test skipped: ${why}`);

const PHRASES: [string, string][] = [
  ['help', 'help'],
  ['snap back', 'snap-back'],
  ['snap back to step two', 'snap-back-to'],
  ['scroll down three', 'scroll-down'],
  ['next tab', 'next-tab'],
  ['open Calculator', 'open-app'],
  ['zoom in', 'zoom-in'],
  ['stop', 'stop'],
];
const NOT_COMMANDS = ['tidy up my desktop', 'what is on my screen right now', 'thanks'];
const VOICES = ['Samantha', 'Daniel'];

/** Reads a 16-bit little-endian mono WAV file into samples between -1 and 1. */
function wavSamples(b: Buffer): { samples: Float32Array; sampleRate: number } {
  let at = 12;
  let rate = 0;
  while (at + 8 <= b.length) {
    const id = b.toString('ascii', at, at + 4);
    const size = b.readUInt32LE(at + 4);
    if (id === 'fmt ') rate = b.readUInt32LE(at + 12);
    if (id === 'data') {
      const n = Math.floor(size / 2);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = b.readInt16LE(at + 8 + i * 2) / 32768;
      return { samples: out, sampleRate: rate };
    }
    at += 8 + size + (size % 2);
  }
  throw new Error('No audio in the WAV file.');
}

describe.skipIf(Boolean(why))('push-to-talk speech, on this computer', () => {
  let work = '';
  const guard = why ? null : installNetworkGuard();
  afterAll(async () => {
    guard?.restore();
    if (work) await rm(work, { recursive: true, force: true });
  });

  it('turns spoken phrases into the right instant command, and ordinary sentences into none', async () => {
    work = await mkdtemp(join(tmpdir(), 'bungee-speech-live-'));
    const sherpa = createRequire(import.meta.url)('sherpa-onnx-node') as SherpaModule;
    const rec = new Recognizer(sherpa, PARAKEET_TDT_V2, modelDir);
    const snapper = new CommandSnapper({ os: 'mac' });
    const t0 = performance.now();
    await rec.prepare();
    const loadMs = performance.now() - t0;

    const lines: string[] = [];
    let right = 0;
    let total = 0;
    const times: number[] = [];
    const say = async (voice: string, text: string) => {
      const file = join(work, `${voice}-${text.replace(/\W+/g, '-')}.wav`);
      await run('say', ['-v', voice, '-o', file, '--data-format=LEI16@16000', text]);
      return wavSamples(await readFile(file));
    };

    for (const voice of VOICES) {
      for (const [phrase, want] of PHRASES) {
        const { samples, sampleRate } = await say(voice, phrase);
        expect(nothingSaid(samples, sampleRate)).toBe(false);
        const t = performance.now();
        const heard = await rec.transcribe(samples, sampleRate);
        times.push(performance.now() - t);
        const r = resolveSpoken(heard, snapper, 'mac');
        const got = matchInstant(r.text, { os: 'mac' })?.command.id ?? 'none';
        total++;
        if (got === want) right++;
        lines.push(`${voice}: "${phrase}" heard "${heard}"${r.corrected ? ` → "${r.text}"` : ''} → ${got}${got === want ? '' : `  (wanted ${want})`}`);
      }
      for (const sentence of NOT_COMMANDS) {
        const { samples, sampleRate } = await say(voice, sentence);
        const heard = await rec.transcribe(samples, sampleRate);
        const r = resolveSpoken(heard, snapper, 'mac');
        const got = matchInstant(r.text, { os: 'mac' })?.command.id ?? 'none';
        lines.push(`${voice}: "${sentence}" heard "${heard}" → ${got}`);
        expect(got, `"${sentence}" must not become a command`).toBe('none');
      }
    }

    const { stdout } = await run('lsof', ['-nP', '-a', '-i', '-p', String(process.pid)]).catch((e: { stdout?: string; code?: number }) => ({ stdout: e.stdout ?? '' }));
    times.sort((a, b) => a - b);
    console.log(
      [
        `model loaded in ${(loadMs / 1000).toFixed(1)} s; ${right}/${total} phrases ran the right command`,
        `recognition median ${times[Math.floor(times.length / 2)]!.toFixed(0)} ms, slowest ${times.at(-1)!.toFixed(0)} ms`,
        `network guard: refused ${guard!.refused.length}, allowed ${guard!.allowed.length}; internet sockets held: ${stdout.trim() ? stdout.trim().split('\n').length - 1 : 0}`,
        ...lines,
      ].join('\n'),
    );

    expect(right).toBeGreaterThanOrEqual(total - 1);
    expect(guard!.refused).toEqual([]);
    expect(stdout.trim()).toBe('');
    rec.unload();
  }, 120_000);
});
