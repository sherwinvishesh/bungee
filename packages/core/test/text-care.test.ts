import { describe, expect, it } from 'vitest';
import { caretGoal, keepBreaks, movingKey, numberReadings, opensSomething, ownSeparators } from '../src/engine/text-care';

describe('keeping the line breaks of a text that is written back', () => {
  const letter = 'Hello Amara,\n\nThe delivery comes on Thursday.\nPlease be in.\n\nThanks,\nJo\n';

  it('puts each break back where it stood when one word was changed', () => {
    const flat = 'Hello Amara, The delivery comes on Friday. Please be in. Thanks, Jo';
    expect(keepBreaks(letter, flat)).toEqual({ text: 'Hello Amara,\n\nThe delivery comes on Friday.\nPlease be in.\n\nThanks,\nJo\n', kept: 5 });
  });

  it('keeps the break before a word that was changed, and after one', () => {
    expect(keepBreaks('Milk\nEggs\nTea', 'Milk Bread Tea')).toEqual({ text: 'Milk\nBread\nTea', kept: 2 });
    expect(keepBreaks('Milk\nEggs\nTea', 'Oats Eggs Tea').text).toBe('Oats\nEggs\nTea');
    expect(keepBreaks('Milk\nEggs', 'Milk Eggs Tea').text).toBe('Milk\nEggs Tea');
  });

  it('leaves a text alone that has line breaks of its own, or that replaces nothing with breaks', () => {
    expect(keepBreaks(letter, 'Hello Amara,\nall on one more line')).toEqual({ text: 'Hello Amara,\nall on one more line', kept: 0 });
    expect(keepBreaks('one line only', 'one line here')).toEqual({ text: 'one line here', kept: 0 });
  });

  it('leaves a new text alone: mostly other words', () => {
    expect(keepBreaks('Milk\nEggs\nTea\nBread', 'Call the plumber about the tap on Monday').kept).toBe(0);
  });

  it('keeps the white space around a break as it was, and a break at the very end', () => {
    expect(keepBreaks('a \n  b\n', 'a b')).toEqual({ text: 'a \n  b\n', kept: 2 });
    expect(keepBreaks('a\r\nb', 'a b').text).toBe('a\nb');
  });

  it('gives up on a very long text', () => {
    const long = Array.from({ length: 1600 }, (_, i) => `w${i}`).join('\n');
    expect(keepBreaks(long, long.replace(/\n/g, ' ')).kept).toBe(0);
  });
});

describe('keys and numbers', () => {
  it('knows the keys that go to an end of a text, and the keys that move', () => {
    expect(caretGoal('cmd+end')).toBe('end');
    expect(caretGoal('cmd+down')).toBe('end');
    expect(caretGoal('home')).toBe('start');
    expect(caretGoal('cmd+s')).toBeNull();
    expect(movingKey('tab')).toBe(true);
    expect(movingKey('right')).toBe(true);
    expect(movingKey('s')).toBe(false);
  });

  it('reads a figure every way it can be meant', () => {
    expect(numberReadings('1369')).toEqual([1369]);
    expect(numberReadings('1,369').sort()).toEqual([1.369, 1369]);
    expect(numberReadings('1.369').sort()).toEqual([1.369, 1369]);
    expect(numberReadings('1,234,567')).toEqual([1234567]);
    expect(numberReadings('1,234.5')).toEqual([1234.5]);
    expect(numberReadings('1.234,5')).toEqual([1234.5]);
    expect(numberReadings('12,5')).toEqual([12.5]);
    expect(numberReadings('abc')).toEqual([]);
  });

  it('knows a shortcut that may open something from one that edits or moves', () => {
    const opens = (keys: string): boolean => { const parts = keys.split('+'); return opensSomething(new Set(parts.slice(0, -1)), parts.at(-1)!); };
    for (const k of ['cmd+f', 'cmd+o', 'cmd+p', 'ctrl+l', 'cmd+shift+p', 'cmd+,', 'cmd+t']) expect(opens(k), k).toBe(true);
    for (const k of ['cmd+a', 'cmd+c', 'cmd+v', 'cmd+z', 'cmd+b', 'cmd+down', 'cmd+enter', 'shift+tab', 'alt+left', 'f', 'cmd+backspace']) expect(opens(k), k).toBe(false);
  });
});

describe('a field that sets its own separators', () => {
  it('holds what was typed when it only added spaces, dashes, slashes or brackets', () => {
    expect(ownSeparators('30417762', '3041-7762')).toBe(true);
    expect(ownSeparators('4000123412341234', '4000 1234 1234 1234')).toBe(true);
    expect(ownSeparators('5550102030', '(555) 010-2030')).toBe(true);
    expect(ownSeparators('01022031', '01/02/2031')).toBe(true);
  });

  it('does not when a character is missing, other, or could change what is meant', () => {
    expect(ownSeparators('30417762', '3041-776')).toBe(false);
    expect(ownSeparators('30417762', '2')).toBe(false);
    expect(ownSeparators('15', '1.5')).toBe(false);
    expect(ownSeparators('1500', '1,500')).toBe(false);
    expect(ownSeparators('5', '-5')).toBe(false);
    expect(ownSeparators('-5', '5')).toBe(false);
    expect(ownSeparators('1/2', '12')).toBe(false);
    expect(ownSeparators('same', 'same')).toBe(false);
    expect(ownSeparators('', '-')).toBe(false);
  });
});
