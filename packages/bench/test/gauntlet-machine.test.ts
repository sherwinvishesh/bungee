import { describe, expect, it } from 'vitest';
import { screenReaderOn, settingsChanged } from '../gauntlet/machine';

describe('gauntlet: settings of the whole Mac', () => {
  it('says what a run switched on or off', () => {
    expect(settingsChanged({ 'the screen reader': '0', 'sticky keys': '' }, { 'the screen reader': '1', 'sticky keys': '' })).toEqual(['the screen reader was switched on']);
    expect(settingsChanged({ 'the screen reader': '1' }, { 'the screen reader': '0' })).toEqual(['the screen reader was switched off']);
  });

  it('takes never set and off for the same thing', () => {
    expect(settingsChanged({ 'screen zoom': '' }, { 'screen zoom': '0' })).toEqual([]);
    expect(settingsChanged({ 'screen zoom': '0' }, { 'screen zoom': 'false' })).toEqual([]);
  });

  it('knows when the screen reader is on', () => {
    expect(screenReaderOn({ 'the screen reader': '1' })).toBe(true);
    expect(screenReaderOn({ 'the screen reader': '0' })).toBe(false);
    expect(screenReaderOn({})).toBe(false);
  });
});
