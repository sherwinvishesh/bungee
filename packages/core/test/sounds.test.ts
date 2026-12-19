import { describe, expect, it } from 'vitest';
import { soundex, soundsLike } from '../src/engine/sounds';

describe('words that sound like an open app', () => {
  it('gives the standard Soundex codes', () => {
    expect(['Robert', 'Rupert', 'Ashcraft', 'Tymczak', 'Pfister', 'Lee'].map(soundex)).toEqual(['R163', 'R163', 'A261', 'T522', 'P236', 'L000']);
    expect(soundex('caf\u00e9')).toBe('');
  });

  it('finds the app a misheard word may stand for', () => {
    expect(soundsLike('Go to Crown.', ['Finder', 'Google Chrome'])).toEqual([{ word: 'Crown', name: 'Google Chrome' }]);
    expect(soundsLike('open slag', ['Slack', 'Mail'])).toEqual([{ word: 'slag', name: 'Slack' }]);
  });

  it('says nothing when the name was heard right, or nothing is close', () => {
    expect(soundsLike('go to chrome', ['Google Chrome'])).toEqual([]);
    expect(soundsLike('go to fandingo', ['Finder', 'Google Chrome'])).toEqual([]);
  });
});
