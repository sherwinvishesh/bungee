import { describe, expect, it, vi } from 'vitest';
import * as fc from 'fast-check';
import { INSTANT_COMMANDS, listInstantCommands, matchInstant, normalise } from '../src/index';

const mac = { os: 'mac' as const };
const win = { os: 'win' as const };
const id = (s: string, o = mac) => matchInstant(s, o)?.command.id ?? null;

describe('instant command table', () => {
  it('ships at least 30 English commands', () => {
    expect(INSTANT_COMMANDS.length).toBeGreaterThanOrEqual(30);
    expect(listInstantCommands().every((c) => c.examples.length > 0)).toBe(true);
  });

  it('has unique ids', () => {
    const ids = INSTANT_COMMANDS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('matches the first example phrase of every command when written plainly', () => {
    const plain = (p: string) =>
      p
        .replace(/\[[^\]]+\]/g, '')
        .replace(/\(([^|)]+)[^)]*\)/g, '$1')
        .replace(/\{n\}/g, '3')
        .replace(/\{folder\}/g, 'downloads')
        .replace(/\{literal\}/g, '"Safari"')
        .replace(/\{[a-z]+\}/g, 'Safari')
        .replace(/\s+/g, ' ')
        .trim();
    for (const c of INSTANT_COMMANDS) {
      const phrase = plain(c.phrases.en[0] ?? '');
      const m = matchInstant(phrase, mac);
      expect(m, `${c.id}: "${phrase}"`).not.toBeNull();
    }
  });
});

describe('matching', () => {
  it.each([
    ['scroll down', 'scroll-down'],
    ['Scroll down.', 'scroll-down'],
    ['please scroll down', 'scroll-down'],
    ['scroll down the page please', 'scroll-down'],
    ['scroll the page up', 'scroll-up'],
    ['page down', 'page-down'],
    ['next tab', 'next-tab'],
    ['go to the previous tab', 'previous-tab'],
    ['open a new tab', 'new-tab'],
    ['close tab', 'close-tab'],
    ['go back', 'back'],
    ['back', 'back'],
    ['zoom in', 'zoom-in'],
    ['copy', 'copy'],
    ['paste it', 'paste'],
    ['undo', 'app-undo'],
    ['undo that', 'undo-step'],
    ['find', 'find'],
    ['volume up', 'volume-up'],
    ['next track', 'next-track'],
    ['show desktop', 'show-desktop'],
    ['show the desktop', 'show-desktop'],
    ['stop', 'stop'],
    ['Stop!', 'stop'],
    ['never mind', 'stop'],
    ['snap back', 'snap-back'],
    ['Hey Bungee, snap back', 'snap-back'],
    // Speech recognisers often write it as one word.
    ['Snapback.', 'snap-back'],
    ['what can I say?', 'help'],
  ])('"%s" runs %s', (input, expected) => {
    expect(id(input)).toBe(expected);
  });

  it('reads the step to snap back to', () => {
    expect(matchInstant('snap back to step 3', mac)?.steps).toEqual([{ kind: 'control', what: 'snap-back-to', step: 3 }]);
    expect(matchInstant('rewind to step two', mac)?.steps).toEqual([{ kind: 'control', what: 'snap-back-to', step: 2 }]);
    expect(matchInstant('Go back to step 12', mac)?.steps).toEqual([{ kind: 'control', what: 'snap-back-to', step: 12 }]);
    expect(matchInstant('Snapback to step four.', mac)?.steps).toEqual([{ kind: 'control', what: 'snap-back-to', step: 4 }]);
  });

  it('counts scroll steps from digits and words', () => {
    expect(matchInstant('scroll down 3', mac)?.steps).toEqual([{ kind: 'scroll', direction: 'down', amount: 3 }]);
    expect(matchInstant('scroll down three times', mac)?.steps).toEqual([{ kind: 'scroll', direction: 'down', amount: 3 }]);
    expect(matchInstant('scroll up a lot', mac)?.steps).toEqual([{ kind: 'scroll', direction: 'up', amount: 15 }]);
    expect(matchInstant('scroll down', mac)?.steps).toEqual([{ kind: 'scroll', direction: 'down', amount: 5 }]);
  });

  it('does not treat a non-count as a count', () => {
    expect(id('scroll down banana')).toBeNull();
  });

  it('opens apps and keeps their spelling', () => {
    expect(matchInstant('open TextEdit', mac)?.steps).toEqual([{ kind: 'openApp', name: 'TextEdit' }]);
    expect(matchInstant('launch the Calculator app', mac)?.steps).toEqual([{ kind: 'openApp', name: 'Calculator' }]);
    expect(matchInstant('switch to Finder', mac)?.steps).toEqual([{ kind: 'activateApp', name: 'Finder' }]);
  });

  it('opens well-known folders, not apps with folder names', () => {
    expect(matchInstant('open my Downloads folder', mac)?.steps).toEqual([{ kind: 'openFolder', folder: 'downloads' }]);
    expect(matchInstant('open downloads', mac)?.steps).toEqual([{ kind: 'openFolder', folder: 'downloads' }]);
    expect(id('open the banana folder')).toBe('open-app'); // not a known folder, so it is an app name
  });

  it('uses the right keys per platform', () => {
    expect(matchInstant('new tab', mac)?.steps).toEqual([{ kind: 'key', combo: 'cmd+t' }]);
    expect(matchInstant('new tab', win)?.steps).toEqual([{ kind: 'key', combo: 'ctrl+t' }]);
    expect(matchInstant('go back', win)?.steps).toEqual([{ kind: 'key', combo: 'alt+left' }]);
    expect(matchInstant('show desktop', { os: 'linux' })?.steps).toEqual([{ kind: 'key', combo: 'super+d' }]);
  });

  it('clicks by name and keeps the name as written', () => {
    expect(matchInstant('click the Create account button', mac)?.steps).toEqual([{ kind: 'clickByName', name: 'Create account' }]);
    expect(matchInstant('press Save', mac)?.steps).toEqual([{ kind: 'clickByName', name: 'Save' }]);
  });

  it('sends anything else to the model', () => {
    expect(id('fill in the sign-up form in the Playground')).toBeNull();
    expect(id('make the plan Monthly')).toBeNull();
    expect(id('')).toBeNull();
    expect(id('   ')).toBeNull();
  });

  it('presses a key that is named, rather than looking for a button with its name', () => {
    expect(matchInstant('hit enter', mac)?.steps).toEqual([{ kind: 'key', combo: 'enter' }]);
    expect(matchInstant('press the return key', mac)?.steps).toEqual([{ kind: 'key', combo: 'enter' }]);
    expect(matchInstant('press esc', mac)?.steps).toEqual([{ kind: 'key', combo: 'escape' }]);
    expect(matchInstant('hit the tab key', mac)?.steps).toEqual([{ kind: 'key', combo: 'tab' }]);
    expect(matchInstant('press backspace', mac)?.steps).toEqual([{ kind: 'key', combo: 'backspace' }]);
    // A button that happens to be called something else is still clicked by name.
    expect(id('click the Enter Store button')).toBe('click');
  });

  it('leaves a search of the web or a website to the model', () => {
    expect(id('search for cats')).toBeNull();
    expect(id('search for the weather in Phoenix')).toBeNull();
    expect(id('find cheap flights to Delhi')).toBeNull();
    expect(matchInstant('find invoices on this page', mac)?.steps[1]).toEqual({ kind: 'typeText', text: 'invoices' });
  });

  it('sends compound requests to the model instead of half-running them', () => {
    expect(id('open Safari and then search for cats')).toBeNull();
    expect(id('click Save and close the window')).toBeNull();
    expect(id('open TextEdit then type hello')).toBeNull();
  });
});

describe('quoted text is literal', () => {
  it('"search for \'undo\'" searches and never undoes', () => {
    const m = matchInstant("search for 'undo'", mac);
    expect(m?.command.id).toBe('find');
    expect(m?.steps).toEqual([
      { kind: 'key', combo: 'cmd+f' },
      { kind: 'typeText', text: 'undo' },
    ]);
  });

  it('keeps case and punctuation inside quotes', () => {
    const m = matchInstant('find "Snap Back, then STOP"', mac);
    expect(m?.steps[1]).toEqual({ kind: 'typeText', text: 'Snap Back, then STOP' });
  });

  it('accepts curly quotes', () => {
    expect(matchInstant('search for “stop”', mac)?.steps[1]).toEqual({ kind: 'typeText', text: 'stop' });
    expect(matchInstant('click ‘Send now’', mac)?.steps).toEqual([{ kind: 'clickByName', name: 'Send now' }]);
  });

  it('a sentence that is only quoted text never runs a command', () => {
    expect(id('"undo"')).toBeNull();
    expect(id("'stop'")).toBeNull();
    expect(id('"snap back"')).toBeNull();
  });

  it('a quoted command word cannot stand in for a fixed word', () => {
    expect(id('"scroll" down')).toBeNull();
    expect(id('"close" tab')).toBeNull();
  });

  it('quoted connective words do not split a slot', () => {
    expect(matchInstant('click "Save and close"', mac)?.steps).toEqual([{ kind: 'clickByName', name: 'Save and close' }]);
  });

  it('apostrophes in words are not quotes', () => {
    expect(normalise("don't stop").quotes).toEqual([]);
    expect(id("don't stop")).toBeNull();
  });
});

describe('near misses go to the model', () => {
  it.each(['scrol down', 'stop the music after this song', 'undo the last three emails', 'close all my tabs except this one', 'stopwatch', 'backup my files', 'copy the second paragraph into Notes'])(
    '"%s" is not an instant command',
    (input) => {
      expect(id(input)).toBeNull();
    },
  );
});

describe('robustness', () => {
  it('never throws on arbitrary input', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (s) => {
        matchInstant(s, mac);
      }),
      { numRuns: 500 },
    );
  });

  it('a match always reproduces quoted text exactly', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z0-9 ,.!?-]{1,40}$/), (text) => {
        const m = matchInstant(`search for "${text}"`, mac);
        if (text.trim() === '') return;
        expect(m?.steps[1]).toEqual({ kind: 'typeText', text: text.trim() });
      }),
      { numRuns: 300 },
    );
  });

  it('types only quoted text', () => {
    expect(matchInstant('type "Hello there, world."', mac)?.steps).toEqual([{ kind: 'typeText', text: 'Hello there, world.' }]);
    expect(matchInstant("please write 'Dear Sam'", mac)?.steps).toEqual([{ kind: 'typeText', text: 'Dear Sam' }]);
    expect(id('type hello world')).toBeNull();
    expect(id('write an email to Sam')).toBeNull();
    expect(id('type "a" and then press enter')).toBeNull();
    expect(id('type "a" "b"')).toBeNull();
  });

  it('matches in well under a millisecond on average', () => {
    const inputs = ['scroll down', 'fill in the sign-up form', 'open TextEdit', "search for 'undo'", 'click the Create account button'];
    matchInstant('warm up', mac);
    const start = performance.now();
    for (let i = 0; i < 1000; i++) matchInstant(inputs[i % inputs.length] ?? '', mac);
    const per = (performance.now() - start) / 1000;
    expect(per).toBeLessThan(1);
  });
});

describe('the first match after start-up', () => {
  it('already prefers fixed phrases over free-text slots', async () => {
    vi.resetModules();
    const fresh = await import('../src/instant/matcher');
    expect(fresh.matchInstant('show desktop', mac)?.command.id).toBe('show-desktop');
  });
});
