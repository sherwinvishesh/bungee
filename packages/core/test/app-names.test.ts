import { describe, expect, it } from 'vitest';
import { matchAppName, type AppCandidate } from '../src/engine/app-names';

const installed = (...names: string[]): AppCandidate[] => names.map((name) => ({ name, running: false }));
const MAC = installed(
  'Google Chrome',
  'Google Chrome Canary',
  'Safari',
  'Calculator',
  'TextEdit',
  'System Settings',
  'Microsoft Word',
  'Microsoft Excel',
  'Visual Studio Code',
  'Adobe Photoshop 2025',
  'App Store',
  'Activity Monitor',
  'Notes',
  'Brave Browser',
);
const name = (said: string, apps: AppCandidate[] = MAC) => matchAppName(said, apps)?.name ?? null;

describe('app names', () => {
  it('finds an app by its real name, in any case, with or without ".app" and filler words', () => {
    expect(name('Safari')).toBe('Safari');
    expect(name('textedit')).toBe('TextEdit');
    expect(name('Calculator.app')).toBe('Calculator');
    expect(name('the calculator app')).toBe('Calculator');
    expect(name('text edit')).toBe('TextEdit');
  });

  it('finds an app by a word of its name, with no list of nicknames', () => {
    expect(name('chrome')).toBe('Google Chrome');
    expect(name('Chrome browser')).toBe('Google Chrome');
    expect(name('word')).toBe('Microsoft Word');
    expect(name('excel')).toBe('Microsoft Excel');
    expect(name('settings')).toBe('System Settings');
    expect(name('photoshop')).toBe('Adobe Photoshop 2025');
    expect(name('appstore')).toBe('App Store');
    expect(name('brave')).toBe('Brave Browser');
  });

  it('leaves names that share no word with an app to the model', () => {
    expect(name('vs code')).toBeNull();
    expect(name('task manager')).toBeNull();
  });

  it('matches every word or the start of a long word', () => {
    expect(name('activity')).toBe('Activity Monitor');
    expect(name('calc')).toBe('Calculator');
    expect(name('note')).toBe('Notes');
    expect(name('adobe photoshop')).toBe('Adobe Photoshop 2025');
  });

  it('prefers the shorter name, and an app that is running', () => {
    expect(name('google chrome')).toBe('Google Chrome');
    const apps = [...installed('Google Chrome'), { name: 'Google Chrome Canary', running: true }];
    expect(name('canary', apps)).toBe('Google Chrome Canary');
    expect(name('chrome', [...installed('Chromium'), { name: 'Google Chrome', running: true }])).toBe('Google Chrome');
  });

  it('says no rather than guess: sentences, sites and short fragments are not apps', () => {
    expect(name('new chrome tab')).toBeNull();
    expect(name('youtube')).toBeNull();
    expect(name('youtube dot com')).toBeNull();
    expect(name('the link')).toBeNull();
    expect(name('saf')).toBeNull();
    expect(name('open a new document in microsoft word please')).toBeNull();
    expect(name('')).toBeNull();
    expect(name('chrome', [])).toBeNull();
  });
});
