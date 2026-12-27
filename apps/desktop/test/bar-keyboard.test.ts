// The bar and the keyboard. Found on 27 December 2026: a task ended with a question, the bar took
// the keyboard for the answer, the answer started the next task, and the bar still had the keyboard.
// Every key Bungee pressed for the next two minutes (Find, Page Down, a switch to the browser) was
// refused, and the task ended saying the browser had stopped responding.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { givesBack, USING_MS } from '../src/main/bar-keyboard';

const NOW = 1_000_000;

describe('who has the keyboard while Bungee works', () => {
  it('the bar gives it back when the person has sent what they wanted, even a moment after their last key', () => {
    expect(givesBack('said', { focused: true, usedAt: NOW - 20 }, NOW)).toBe(true);
    expect(givesBack('said', { focused: true, usedAt: 0 }, NOW)).toBe(true);
  });

  it('a bar left with the keyboard gives it back when a task starts or is about to act', () => {
    // Taken for a question that was answered some other way, or never touched.
    expect(givesBack('working', { focused: true, usedAt: 0 }, NOW)).toBe(true);
    expect(givesBack('working', { focused: true, usedAt: NOW - USING_MS }, NOW)).toBe(true);
  });

  it('a bar the person is typing in keeps it: their next words must not land in the app', () => {
    expect(givesBack('working', { focused: true, usedAt: NOW - 200 }, NOW)).toBe(false);
    expect(givesBack('working', { focused: true, usedAt: NOW - USING_MS + 1 }, NOW)).toBe(false);
  });

  it('there is nothing to give back when the bar does not have it', () => {
    expect(givesBack('said', { focused: false, usedAt: NOW }, NOW)).toBe(false);
    expect(givesBack('working', { focused: false, usedAt: 0 }, NOW)).toBe(false);
  });
});

// The rule above is only as good as the places it is asked. These cannot run without a real screen,
// so what is checked here is that each of them is still in the source.
describe('where the bar is asked to give the keyboard back', () => {
  const app = readFileSync(join(__dirname, '..', 'src', 'main', 'app.ts'), 'utf8');
  const between = (from: string, to: string): string => {
    const a = app.indexOf(from);
    expect(a, from).toBeGreaterThan(-1);
    const b = app.indexOf(to, a + from.length);
    expect(b, to).toBeGreaterThan(a);
    return app.slice(a, b);
  };

  it('before a request, an answer or new words are handed to the engine', () => {
    const submit = between('async function submit(', "engine.call<SubmitOutcome>('submit'");
    expect(submit).toContain("keyboardBack(from === 'bar' ? 'said' : 'working')");
  });

  it('when an offer is taken, a pause is ended or a snap back is asked for in the bar', () => {
    expect(between('function takeOffer(', 'submit(text, from')).toContain("keyboardBack('said')");
    expect(between('ipcMain.on(BAR.resume', "engine.call('resume'")).toContain("keyboardBack('said')");
    expect(between('ipcMain.on(BAR.snapBack', 'snapBackNow(how')).toContain("keyboardBack('said')");
  });

  it('when a task starts, and before each thing it does', () => {
    expect(between("status: 'Starting'", "case 'state':")).toContain("keyboardBack('working')");
    expect(between("case 'acting':\n      //", 'setView(')).toContain("keyboardBack('working')");
  });

  it('gives the box back to the person when nothing was started', () => {
    expect(between("if (out.kind === 'refused') {", "else if (out.kind === 'steered')")).toContain('if (had && !view.busy) void showBar(true)');
  });

  it('the helper says the bar has the keyboard, not that the app stopped answering', () => {
    const act = readFileSync(join(__dirname, '..', 'native', 'macos', 'Sources', 'Act.swift'), 'utf8');
    expect(act).toContain('func notInFront(');
    expect(act.match(/notInFront\("/g)?.length).toBe(3);
  });
});
