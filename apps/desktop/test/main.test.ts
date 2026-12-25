import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { pageUrl, resolvePagePath } from '../src/main/page-path';
import { cleanAppName, DEFAULTS, folderProblem, parseSettings, prettyShortcut, SettingsStore } from '../src/main/settings';
import * as check from '../src/main/validate';
import { checkLog, GRID_NAMES, SCENES } from '../src/shared/playground';
import { kindInfo } from '../src/shared/models';
import { DEFAULT_LOCAL_MODEL } from '@bungee/core';

describe('settings', () => {
  let dir = '';
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  it('falls back per value, not all or nothing', () => {
    expect(parseSettings(null)).toEqual(DEFAULTS);
    expect(parseSettings({ mode: 'drive', level: 'reckless', shortcut: '' })).toEqual({ ...DEFAULTS, mode: 'drive' });
    expect(parseSettings({ shortcut: 'x'.repeat(200) }).shortcut).toBe(DEFAULTS.shortcut);
  });

  it('shows the pill unless the person turned it off', () => {
    expect(DEFAULTS.showPill).toBe(true);
    expect(parseSettings({}).showPill).toBe(true);
    expect(parseSettings({ showPill: false }).showPill).toBe(false);
    expect(parseSettings({ showPill: true }).showPill).toBe(true);
    for (const bad of ['false', 0, null, 'no', {}]) expect(parseSettings({ showPill: bad }).showPill).toBe(true);
  });

  it('approves only real folders, never the whole disk or the whole home folder', () => {
    const home = '/Users/someone';
    expect(folderProblem('/Users/someone/Projects/sorted', home)).toBeNull();
    expect(folderProblem('/', home)).toMatch(/whole disk/);
    expect(folderProblem('/Users/someone', home)).toMatch(/not all of it/);
    expect(folderProblem('/Users/someone/', home)).toMatch(/not all of it/);
    expect(folderProblem('/Users/someone/x/..', home)).toMatch(/not all of it/);
    expect(folderProblem('relative/path', home)).toMatch(/not a folder/);
    expect(folderProblem('/a\0b', home)).toMatch(/not a folder/);
    expect(folderProblem(42, home)).toMatch(/not a folder/);
    expect(folderProblem('', home)).toMatch(/not a folder/);
  });

  it('keeps only valid folders and storage limits from the settings file', () => {
    const s = parseSettings({ fileFolders: ['/tmp/a', '/tmp/a/', '/', 'rel', 7, '/tmp/b'], vaultDays: 3, vaultGb: 0.5 });
    expect(s.fileFolders).toEqual(['/tmp/a', '/tmp/b']);
    expect(s.vaultDays).toBe(3);
    expect(s.vaultGb).toBe(0.5);
    expect(parseSettings({ fileFolders: 'nope', vaultDays: 0, vaultGb: 1e9 })).toMatchObject({ fileFolders: [], vaultDays: 7, vaultGb: 2 });
    expect(parseSettings({ fileFolders: Array.from({ length: 50 }, (_, i) => `/tmp/f${i}`) }).fileFolders).toHaveLength(20);
  });

  it('keeps the person’s excluded apps tidy, and the spending limit in range', () => {
    expect(parseSettings({ excludedApps: ['  Banking  App ', 'banking app', 'com.example.bank', '', 7, 'a\u0007b', 'x'.repeat(101)] }).excludedApps).toEqual(['Banking App', 'com.example.bank']);
    expect(parseSettings({ excludedApps: Array.from({ length: 40 }, (_, i) => `App ${i}`) }).excludedApps).toHaveLength(30);
    expect(parseSettings({ maxCostUsd: 2.555 }).maxCostUsd).toBe(2.56);
    expect(parseSettings({ maxCostUsd: 0 }).maxCostUsd).toBe(1);
    expect(parseSettings({ maxCostUsd: 500 }).maxCostUsd).toBe(1);
    expect(parseSettings({ maxCostUsd: Number.NaN }).maxCostUsd).toBe(1);
    expect(cleanAppName('\tNotes\n')).toBe('Notes');
    expect(cleanAppName(null)).toBeNull();
  });

  it('survives a restart, and a broken file', () => {
    dir = mkdtempSync(join(tmpdir(), 'bungee-settings-'));
    new SettingsStore(dir).update({ mode: 'preview', level: 'every-step' });
    const file = join(dir, 'settings.json');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(new SettingsStore(dir).get()).toMatchObject({ mode: 'preview', level: 'every-step' });
    writeFileSync(file, '{ not json');
    expect(new SettingsStore(dir).get()).toEqual(DEFAULTS);
  });

  it('keeps a change and says so when it cannot be written, instead of falling over', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bungee-settings-'));
    const said: string[] = [];
    const s = new SettingsStore(join(dir, 'not-there'), (why) => said.push(why));
    expect(s.update({ mode: 'preview' }).mode).toBe('preview');
    expect(s.get().mode).toBe('preview');
    expect(said).toEqual(['Bungee can’t write in its own folder']);
    rmSync(dir, { recursive: true, force: true });
  });

  it('cannot be talked into an unknown mode', () => {
    dir = mkdtempSync(join(tmpdir(), 'bungee-settings-'));
    const s = new SettingsStore(dir);
    s.update({ mode: 'warp' as never });
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).mode).toBe(DEFAULTS.mode);
  });

  it('shows shortcuts the way people read them', () => {
    expect(prettyShortcut('CommandOrControl+Shift+Space', 'darwin')).toBe('⌘⇧Space');
    expect(prettyShortcut('CommandOrControl+Shift+Space', 'win32')).toBe('Ctrl+Shift+Space');
    expect(prettyShortcut('Alt+K', 'linux')).toBe('Alt+K');
  });
});

describe('window message checks', () => {
  it('accepts only sensible text', () => {
    expect(check.snapBack({ how: 'task' })).toEqual({ how: 'task' });
    expect(check.snapBack({ how: 'step', step: 4 })).toEqual({ how: 'step' });
    expect(check.snapBack({ how: 'to', step: 3 })).toEqual({ how: 'to', step: 3 });
    for (const bad of [null, 'task', { how: 'redo' }, { how: 'to' }, { how: 'to', step: -1 }, { how: 'to', step: 2.5 }, { how: 'to', step: '3' }]) expect(check.snapBack(bad)).toBeNull();
    expect(check.text({ text: '  open Calculator ' })).toBe('open Calculator');
    expect(check.text({ text: '   ' })).toBeNull();
    expect(check.text({ text: 'x'.repeat(4001) })).toBeNull();
    expect(check.text('open Calculator')).toBeNull();
    expect(check.text({ text: 42 })).toBeNull();
  });

  it('accepts only known modes, panes and finite sizes', () => {
    expect(check.mode({ mode: 'drive' })).toBe('drive');
    expect(check.mode({ mode: 'free' })).toBeNull();
    expect(check.pane({ pane: 'screenRecording' })).toBe('screenRecording');
    expect(check.pane({ pane: 'fullDiskAccess' })).toBeNull();
    expect(check.layout({ width: 52, height: 120, panel: false, resting: true })).toEqual({ width: 52, height: 120, panel: false, resting: true });
    expect(check.layout({ width: 52, height: Number.NaN, panel: false, resting: true })).toBeNull();
    expect(check.layout({ width: '52', height: 120, panel: false, resting: true })).toBeNull();
    expect(check.layout({ width: 52, height: 120, panel: 'yes', resting: true })).toBeNull();
    expect(check.layout({ height: 120 })).toBeNull();
    expect(check.layout(null)).toBeNull();
  });

  it('reads approval answers strictly', () => {
    expect(check.answer({ id: 'a3', answer: 'yes', trusted: true })).toEqual({ id: 'a3', answer: 'yes', trusted: true });
    expect(check.answer({ id: 'a3', answer: 'YES', trusted: true })).toBeNull();
    expect(check.answer({ id: '../a3', answer: 'yes', trusted: true })).toBeNull();
    expect(check.answer({ id: 'a3', answer: 'no' })).toBeNull();
  });

  it('counts a yes only from the person, in the window, after the delay, with focus', () => {
    const ok = { fromWindow: true, trusted: true, sinceShownMs: 900, armMs: 700, focused: true };
    expect(check.yesCounts(ok)).toBe(true);
    expect(check.yesCounts({ ...ok, fromWindow: false })).toBe(false);
    expect(check.yesCounts({ ...ok, trusted: false })).toBe(false);
    expect(check.yesCounts({ ...ok, sinceShownMs: 200 })).toBe(false);
    // Not shown yet: the window records an infinite show time until it is on screen.
    expect(check.yesCounts({ ...ok, sinceShownMs: Date.now() - Number.POSITIVE_INFINITY })).toBe(false);
    expect(check.yesCounts({ ...ok, focused: false })).toBe(false);
  });
});

describe('the Playground state log', () => {
  it('keeps plain, small entries', () => {
    expect(checkLog({ event: 'click', data: { scene: 'grid', name: 'Basil', trusted: true } })).toEqual({ event: 'click', data: { scene: 'grid', name: 'Basil', trusted: true } });
    expect(checkLog({ event: 'form-submit', data: { errors: ['Enter your name.'], ok: false } })).not.toBeNull();
  });

  it('drops anything odd', () => {
    expect(checkLog({ event: 'Click', data: {} })).toBeNull();
    expect(checkLog({ event: 'click', data: [] })).toBeNull();
    expect(checkLog({ event: 'click', data: { nested: { a: 1 } } })).toBeNull();
    expect(checkLog({ event: 'click', data: { 'bad key': 1 } })).toBeNull();
    expect(checkLog({ event: 'click', data: { n: Number.POSITIVE_INFINITY } })).toBeNull();
    expect(checkLog({ event: 'click', data: { body: 'x'.repeat(2001) } })).toBeNull();
  });

  it('has twenty different button names and the scenes the tests use', () => {
    expect(new Set(GRID_NAMES.map((n) => n.toLowerCase())).size).toBe(20);
    expect(SCENES).toContain('grid');
    expect(SCENES).toContain('actions');
  });
});

describe('bungee://app pages', () => {
  const root = join(tmpdir(), 'bungee-pages', 'renderer');

  it('maps page URLs to files under the renderer folder', () => {
    expect(pageUrl('bar')).toBe('bungee://app/bar/index.html');
    expect(pageUrl('playground', 'form')).toBe('bungee://app/playground/index.html#form');
    expect(resolvePagePath('bungee://app/bar/index.html', root)).toBe(join(root, 'bar', 'index.html'));
    expect(resolvePagePath('bungee://app/shared/theme.css', root)).toBe(join(root, 'shared', 'theme.css'));
    expect(resolvePagePath('bungee://app/bar/index.html?x=1#top', root)).toBe(join(root, 'bar', 'index.html'));
  });

  it('refuses anything outside it, or not ours', () => {
    for (const url of [
      'bungee://app/../main.cjs',
      'bungee://app/%2e%2e/main.cjs',
      'bungee://app/bar/..%2F..%2Fmain.cjs',
      'bungee://app/..%5Cmain.js',
      'bungee://app/bar/%00.html',
      'bungee://app/bar/main.js.map',
      'bungee://app/preload-bar.cjs',
      'bungee://other/bar/index.html',
      'bungee://user:pw@app/bar/index.html',
      'file:///etc/hosts',
      'https://app/bar/index.html',
      'bungee://app/%E0%A4%A.html',
      'not a url',
    ]) {
      expect(resolvePagePath(url, root), url).toBeNull();
    }
    expect(() => pageUrl('../main')).toThrow();
  });
});

describe('doctor and the app agree', () => {
  it('suggest the same local model', () => {
    expect(kindInfo('ollama').defaultModel).toBe(DEFAULT_LOCAL_MODEL);
  });
});
