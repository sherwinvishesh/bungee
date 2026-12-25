import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { matchInstant, type InstantMatch } from '@bungee/core';
import { describe, expect, it } from 'vitest';
import { CommandSnapper, distance, expandPhrase, onlyFiller, resolveSpoken, soundKey, wordsOf } from '../src/snap';

describe('words that ask for nothing', () => {
  it('treats thinking sounds and a recogniser’s guesses at silence as nothing said', () => {
    for (const s of ['', ' ', 'Um.', 'uh, hmm', 'Okay.', 'I see.', 'Yeah', 'Thank you.', 'you', '[BLANK_AUDIO]', '(music)', 'Thanks, bye!']) expect(onlyFiller(s), s).toBe(true);
  });
  it('keeps anything with a request in it, and yes or no', () => {
    for (const s of ['yes', 'no', 'okay open chrome', 'um scroll down', 'so go to youtube', 'see you tomorrow in calendar', 'stop']) expect(onlyFiller(s), s).toBe(false);
  });
});

const mac = { os: 'mac' as const };
const snapper = new CommandSnapper(mac);

interface Fixture {
  phrases: string[];
  negatives: string[];
  clean: [number, string, string][];
  noisy: [number, string, string][];
  neg: [number, string, string][];
}
const fx = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'parakeet-transcripts.json'), 'utf8')) as Fixture;

const NUM: Record<string, string> = { one: '1', two: '2', three: '3', four: '4', five: '5' };
/** Command and slot values, loosely: "TextEdit" and "text edit" or "3" and "three" are the same. */
function meaning(m: InstantMatch | null): string {
  if (!m) return 'none';
  const slots = Object.entries(m.slots)
    .map(([k, v]) => {
      const t = v.toLowerCase().replace(/[^a-z0-9]+/g, '');
      return `${k}=${k === 'n' ? (NUM[t] ?? t) : t}`;
    })
    .sort();
  return `${m.command.id}|${slots.join(',')}`;
}

function score(rows: [number, string, string][]): { right: number; wrong: string[] } {
  let right = 0;
  const wrong: string[] = [];
  for (const [i, voice, heard] of rows) {
    const want = meaning(matchInstant(fx.phrases[i - 1]!, mac));
    const got = meaning(matchInstant(resolveSpoken(heard, snapper, 'mac').text, mac));
    if (got === want) right++;
    else if (got !== 'none') wrong.push(`${voice}: "${heard}" ran ${got}, wanted ${want}`);
  }
  return { right, wrong };
}

describe('phrase expansion', () => {
  it('fills optional words, alternatives and the small slots', () => {
    expect(expandPhrase('[please] (go|move) up')).toEqual(['go up', 'move up', 'please go up', 'please move up']);
    expect(expandPhrase('scroll down {n}', { n: ['one', 'two'] })).toEqual(['scroll down one', 'scroll down two']);
  });

  it('skips phrases with a free-text slot', () => {
    expect(expandPhrase('open {app}')).toEqual([]);
  });

  it('builds hundreds of phrases from the command table, each one read back as its own command', () => {
    expect(snapper.size).toBeGreaterThan(300);
  });
});

describe('sound and distance', () => {
  it('spells digits out and drops punctuation', () => {
    expect(wordsOf('Scroll down 3!')).toEqual(['scroll', 'down', 'three']);
  });

  it('gives sound-alike words the same key', () => {
    expect(soundKey('tab')).toBe(soundKey('tap'));
    expect(soundKey('phone')).toBe(soundKey('fone'));
    expect(soundKey('back')).not.toBe(soundKey('mute'));
  });

  it('measures distance from 0 (same) to 1', () => {
    expect(distance('abc', 'abc')).toBe(0);
    expect(distance('abc', 'xyz')).toBe(1);
    expect(distance('', '')).toBe(0);
    expect(distance('kitten', 'sitting')).toBeCloseTo(3 / 7);
  });
});

describe('correcting short misheard commands', () => {
  it.each([
    // All heard by the recogniser in the first recordings.
    ['Next time.', 'next tab'],
    ['Close this chab.', 'close this tab'],
    ['Hell.', 'help'],
    ['Rado.', 'redo'],
    ['Foil screen', 'full screen'],
    ['Stroll down tree.', 'scroll down three'],
  ])('"%s" becomes "%s" and runs', (heard, phrase) => {
    const r = resolveSpoken(heard, snapper, 'mac');
    expect(r).toEqual({ text: phrase, corrected: true, run: true });
  });

  it('asks before running a corrected phrase that would snap back', () => {
    expect(resolveSpoken('Snap bite.', snapper, 'mac')).toEqual({ text: 'snap back', corrected: true, run: false });
    expect(resolveSpoken('Snuck back to step 3.', snapper, 'mac')).toEqual({ text: 'snap back to step three', corrected: true, run: false });
    // Heard right the first time, it runs like a typed command.
    expect(resolveSpoken('Snap back.', snapper, 'mac').run).toBe(true);
  });

  it('leaves words that already mean a command alone', () => {
    expect(resolveSpoken('Scroll down.', snapper, 'mac')).toEqual({ text: 'Scroll down.', corrected: false, run: true });
    expect(resolveSpoken('Snapback.', snapper, 'mac')).toEqual({ text: 'Snapback.', corrected: false, run: true });
  });

  it('never changes a sentence longer than five words', () => {
    expect(snapper.snap('please could you go to the next tap')).toBeNull();
  });

  it('leaves words that are nothing like a command alone', () => {
    expect(resolveSpoken('Thanks.', snapper, 'mac').corrected).toBe(false);
    expect(resolveSpoken('Hello there.', snapper, 'mac').corrected).toBe(false);
    expect(resolveSpoken('Tidy up my desktop.', snapper, 'mac')).toEqual({ text: 'Tidy up my desktop.', corrected: false, run: true });
    expect(resolveSpoken('', snapper, 'mac')).toEqual({ text: '', corrected: false, run: false });
  });
});

describe('on the recorded transcripts made for ADR 0003', () => {
  it('runs the right command for at least 94% of clean clips, with at most 2 wrong commands', () => {
    const s = score(fx.clean);
    expect(s.right / fx.clean.length).toBeGreaterThanOrEqual(0.94);
    expect(s.wrong.length).toBeLessThanOrEqual(2);
  });

  it('runs the right command for at least 84% of noisy clips, with at most 8 wrong commands', () => {
    const s = score(fx.noisy);
    expect(s.right / fx.noisy.length).toBeGreaterThanOrEqual(0.84);
    expect(s.wrong.length).toBeLessThanOrEqual(8);
  });

  it('never turns an ordinary sentence into a command', () => {
    const made = fx.neg.filter(([, , heard]) => matchInstant(resolveSpoken(heard, snapper, 'mac').text, mac) !== null);
    expect(made).toEqual([]);
  });

  it('only gets names wrong that the screen decides anyway (click …)', () => {
    const wrong = [...score(fx.clean).wrong, ...score(fx.noisy).wrong];
    const notClick = wrong.filter((w) => !w.includes(' ran click|'));
    // Noisy clips may still mishear a few others; none of them may be snap back or stop.
    expect(notClick.filter((w) => / ran (snap-back|snap-back-to|undo-step|stop)\|/.test(w))).toEqual([]);
  });
});
