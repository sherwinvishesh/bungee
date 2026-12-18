import { describe, expect, it } from 'vitest';
import { looksPrivate, privateTitle } from '../src/helper/private-window';
import type { SnapshotElement } from '../src/types';

const win = { title: 'YouTube', bounds: { x: 0, y: 25, width: 1200, height: 800 } };
const el = (ref: string, role: SnapshotElement['role'], name: string, y: number, parent?: string): SnapshotElement => ({
  ref, role, name, bounds: { x: 900, y, width: 80, height: 24 }, enabled: true, focused: false, secure: false, actions: ['press'], depth: 2, ...(parent ? { parent } : {}),
});

describe('private browser windows', () => {
  it('recognises the marks browsers put in a private window title', () => {
    expect(privateTitle('Google — Private Browsing')).toBe(true);
    expect(privateTitle('New Tab - Incognito')).toBe(true);
    expect(privateTitle('News (InPrivate)')).toBe(true);
    expect(privateTitle('Mozilla Firefox Private Browsing')).toBe(true);
    expect(privateTitle('Incognito')).toBe(true);
  });

  it('leaves ordinary titles alone, even ones that mention privacy', () => {
    expect(privateTitle('Privacy settings')).toBe(false);
    expect(privateTitle('How to use incognito mode - YouTube')).toBe(false);
    expect(privateTitle('My private notes.txt')).toBe(false);
    expect(privateTitle('')).toBe(false);
    expect(privateTitle(undefined)).toBe(false);
  });

  it('sees the Incognito badge in a Chromium toolbar', () => {
    expect(looksPrivate(win, [el('e1', 'button', 'Incognito', 60)])).toBe(true);
    expect(looksPrivate(win, [el('e1', 'button', 'InPrivate', 60)])).toBe(true);
    expect(looksPrivate(win, [el('e1', 'button', 'Private', 60)])).toBe(true);
  });

  it('ignores a button of that name on the page itself or far below the toolbar', () => {
    const page = el('e1', 'webarea', 'YouTube', 110);
    expect(looksPrivate(win, [page, el('e2', 'button', 'Private', 120, 'e1')])).toBe(false);
    expect(looksPrivate(win, [el('e1', 'button', 'Private', 400)])).toBe(false);
    expect(looksPrivate(win, [el('e1', 'text', 'Incognito', 60)])).toBe(false);
    expect(looksPrivate(win, [el('e1', 'button', 'Go incognito', 60)])).toBe(false);
  });

  it('has nothing to say without a window', () => {
    expect(looksPrivate(null)).toBe(false);
  });
});
