import { describe, expect, it } from 'vitest';
import { canonicalShortcut, parseShortcut, prettyShortcut, shortcutFromKeys, shortcutProblem, type KeyPress } from '../src/shared/shortcut';
import { DEFAULT_SHORTCUT } from '../src/main/settings';
import * as check from '../src/main/validate';

const press = (code: string, mods: Partial<KeyPress> = {}): KeyPress => ({ code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
const mac = (a: string) => shortcutProblem(a, 'darwin', (x) => prettyShortcut(x, 'darwin'));
const win = (a: string) => shortcutProblem(a, 'win32', (x) => prettyShortcut(x, 'win32'));

describe('shortcut from a key press', () => {
  it('uses the physical key, so ⌥ doesn’t turn K into a character', () => {
    expect(shortcutFromKeys(press('KeyK', { metaKey: true, shiftKey: true }), 'darwin')).toBe('Command+Shift+K');
    expect(shortcutFromKeys(press('KeyK', { altKey: true, ctrlKey: true, metaKey: true }), 'darwin')).toBe('Command+Control+Alt+K');
    expect(shortcutFromKeys(press('Space', { ctrlKey: true, altKey: true }), 'win32')).toBe('Control+Alt+Space');
    expect(shortcutFromKeys(press('KeyB', { metaKey: true, ctrlKey: true }), 'linux')).toBe('Control+Super+B');
  });

  it('names digits, function keys, punctuation and arrows the way Electron does', () => {
    expect(shortcutFromKeys(press('Digit7', { ctrlKey: true, shiftKey: true }), 'win32')).toBe('Control+Shift+7');
    expect(shortcutFromKeys(press('F13'), 'darwin')).toBe('F13');
    expect(shortcutFromKeys(press('Slash', { metaKey: true, altKey: true }), 'darwin')).toBe('Command+Alt+/');
    expect(shortcutFromKeys(press('ArrowUp', { metaKey: true, altKey: true }), 'darwin')).toBe('Command+Alt+Up');
    expect(shortcutFromKeys(press('Enter', { metaKey: true, shiftKey: true }), 'darwin')).toBe('Command+Shift+Return');
  });

  it('waits while only modifiers are held, and ignores keys it can’t name', () => {
    expect(shortcutFromKeys(press('MetaLeft', { metaKey: true }), 'darwin')).toBeNull();
    expect(shortcutFromKeys(press('ShiftRight', { shiftKey: true }), 'darwin')).toBeNull();
    expect(shortcutFromKeys(press('IntlYen', { metaKey: true }), 'darwin')).toBeNull();
  });
});

describe('reading and comparing shortcuts', () => {
  it('reads CommandOrControl as ⌘ on a Mac and Ctrl elsewhere', () => {
    expect(canonicalShortcut(DEFAULT_SHORTCUT, 'darwin')).toBe('Command+Shift+Space');
    expect(canonicalShortcut(DEFAULT_SHORTCUT, 'win32')).toBe('Control+Shift+Space');
    expect(canonicalShortcut('shift+cmd+space', 'darwin')).toBe('Command+Shift+Space');
  });

  it('refuses things that aren’t shortcuts', () => {
    for (const bad of ['', 'Command+', '+K', 'Command+Command+K', 'Command+Shift', 'Hyper+K', 'Command+K+J', 'Command+Ä'.repeat(30)]) expect(parseShortcut(bad, 'darwin')).toBeNull();
    expect(parseShortcut('Command+K', 'win32')).toBeNull();
  });
});

describe('which shortcuts Bungee refuses', () => {
  it('accepts the default and ordinary choices', () => {
    expect(mac(DEFAULT_SHORTCUT)).toBeNull();
    expect(win(DEFAULT_SHORTCUT)).toBeNull();
    expect(mac('Command+Control+Alt+J')).toBeNull();
    expect(mac('Command+Shift+B')).toBeNull();
    expect(mac('Control+Alt+B')).toBeNull();
    expect(mac('F13')).toBeNull();
    expect(win('Control+Alt+B')).toBeNull();
  });

  it('refuses Esc, which stops Bungee', () => {
    expect(mac('Command+Escape')).toMatch(/Esc is how you stop Bungee/);
  });

  it('refuses keys without a real modifier, which would type in every app', () => {
    expect(mac('K')).toMatch(/types in every app/);
    expect(mac('Shift+K')).toMatch(/types in every app/);
    expect(win('Space')).toMatch(/Add Ctrl or Alt/);
  });

  it('refuses the system’s own shortcuts', () => {
    expect(mac('Command+Space')).toBe('⌘Space belongs to the system. Pick another.');
    expect(mac('Command+Tab')).toMatch(/belongs to the system/);
    expect(mac('Command+Shift+4')).toMatch(/belongs to the system/);
    expect(mac('Control+Up')).toMatch(/belongs to the system/);
    expect(win('Alt+F4')).toMatch(/belongs to the system/);
    expect(win('Control+Alt+Delete')).toMatch(/belongs to the system/);
  });

  it('refuses one-modifier app commands and ⌥ keys that type characters on a Mac', () => {
    expect(mac('Command+C')).toMatch(/used by many apps/);
    expect(mac('Command+Q')).toMatch(/used by many apps/);
    expect(win('Control+V')).toMatch(/used by many apps/);
    expect(mac('Alt+K')).toMatch(/types a character on a Mac/);
    expect(mac('Alt+Shift+K')).toMatch(/types a character on a Mac/);
    expect(mac('Command+Shift+Z')).toMatch(/common app command/);
    // ⌥ with something else is fine on a Mac; Alt alone is fine elsewhere.
    expect(win('Alt+K')).toBeNull();
  });
});

describe('the Settings message for a new shortcut', () => {
  it('passes a plain accelerator or null for the default, and nothing else', () => {
    expect(check.shortcut({ keys: 'Command+Shift+K' })).toEqual({ keys: 'Command+Shift+K' });
    expect(check.shortcut({ keys: null })).toEqual({ keys: null });
    expect(check.shortcut({ keys: 'Command+Alt+/' })).toEqual({ keys: 'Command+Alt+/' });
    for (const bad of [null, {}, { keys: '' }, { keys: 3 }, { keys: 'K', extra: 1 }, { keys: 'Command+K<script>' }, { keys: 'x'.repeat(81) }]) expect(check.shortcut(bad)).toBeNull();
  });
});
