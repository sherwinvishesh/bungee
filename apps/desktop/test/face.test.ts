import { describe, expect, it } from 'vitest';
import { attention, hintWords, pillFace, pillWords } from '../src/renderer/bar/face';
import type { BarView } from '../src/shared/ipc';

function view(over: Partial<BarView> = {}): BarView {
  return {
    busy: false,
    paused: false,
    status: 'Ready',
    step: '',
    message: '',
    tone: 'neutral',
    mode: 'background',
    from: null,
    permissions: { accessibility: 'granted', screenRecording: 'granted' },
    shortcut: '⌘⇧Space',
    shortcutProblem: null,
    model: { label: 'Claude', local: false, problem: null },
    timeline: null,
    voice: { on: true, ready: true, speakReplies: false, globalKey: true },
    offer: null,
    asking: false,
    hint: '',
    ...over,
  };
}

describe('the pill', () => {
  it('rests with nothing to show, and listens over everything else', () => {
    expect(pillFace({ view: null, voice: 'none', result: false })).toBe('rest');
    expect(pillFace({ view: view(), voice: 'none', result: false })).toBe('rest');
    const busy = view({ busy: true, status: 'Working', step: 'Opening Chrome' });
    expect(pillFace({ view: busy, voice: 'none', result: false })).toBe('work');
    // Speaking while a task runs steers it: the bars show, not the step.
    expect(pillFace({ view: busy, voice: 'starting', result: false })).toBe('listen');
    expect(pillFace({ view: busy, voice: 'listening', result: false })).toBe('listen');
    expect(pillFace({ view: busy, voice: 'hearing', result: false })).toBe('hear');
    expect(pillFace({ view: busy, voice: 'heard', result: false })).toBe('heard');
    expect(pillFace({ view: view(), voice: 'problem', result: false })).toBe('note');
  });

  it('shows a result for its few seconds, and one with a way to try again until it is seen', () => {
    const done = view({ status: 'Done', tone: 'good', message: 'Opened a new tab.' });
    expect(pillFace({ view: done, voice: 'none', result: true })).toBe('result');
    expect(pillFace({ view: done, voice: 'none', result: false })).toBe('rest');
    const failed = view({ status: 'Could not finish', tone: 'bad', message: 'No video was playing.', offer: { label: 'Try another way', request: 'x', tried: [] } });
    expect(pillFace({ view: failed, voice: 'none', result: false })).toBe('result');
    // Seen and let go: Ready, nothing said.
    expect(pillFace({ view: view(), voice: 'none', result: true })).toBe('rest');
  });

  it('asks for the person when something needs them', () => {
    expect(attention(view())).toBeNull();
    expect(attention(view({ asking: true }))).toMatch(/question/);
    expect(attention(view({ permissions: { accessibility: 'denied', screenRecording: 'granted' } }))).toMatch(/Accessibility/);
    expect(attention(view({ model: { label: 'Claude', local: false, problem: 'Add a key for Claude in Settings' } }))).toBe('Add a key for Claude in Settings');
    expect(attention(view({ shortcutProblem: 'Another app uses ⌘⇧Space' }))).toMatch(/shortcut/);
    expect(pillFace({ view: view({ asking: true }), voice: 'none', result: false })).toBe('attention');
    // Screen Recording is only nice to have: no call for attention.
    expect(attention(view({ permissions: { accessibility: 'granted', screenRecording: 'denied' } }))).toBeNull();
  });

  it('says what it does in plain words', () => {
    expect(hintWords(view(), true)).toBe('Hold ⌥ to talk · Click to type');
    expect(hintWords(view(), false)).toBe('Hold Alt to talk · Click to type');
    expect(hintWords(view({ voice: { on: false, ready: false, speakReplies: false, globalKey: false } }), true)).toBe('Click to type · ⌘⇧Space');
    const o = { mac: true, heard: 'Go to 2:30 in this video', note: '' };
    expect(pillWords('heard', view(), o).text).toBe('“Go to 2:30 in this video”');
    const work = pillWords('work', view({ busy: true, status: 'Working', step: 'Clicking the play bar' }), o);
    expect(work.text).toBe('Clicking the play bar');
    expect(work.label).toMatch(/^Working: Clicking the play bar/);
    expect(pillWords('work', view({ busy: true, status: 'Looking at the screen', step: '' }), o).text).toBe('Looking at the screen');
    expect(pillWords('rest', view(), o).label).toBe('Bungee. Hold ⌥ to talk, or click to type.');
    for (const f of ['rest', 'listen', 'hear', 'heard', 'note', 'work', 'result', 'attention'] as const) {
      const w = pillWords(f, view({ status: 'Done', message: 'Opened it.' }), { ...o, note: 'Too short to hear.' });
      expect(w.label).not.toMatch(/undefined|null/);
    }
  });

  it('says it is paused and what ends the pause, never the step it was on', () => {
    const o = { mac: true, heard: '', note: '' };
    const w = pillWords('work', view({ busy: true, paused: true, status: 'Paused', step: 'Pressing enter' }), o);
    expect(w).toMatchObject({ status: 'Paused', text: 'While you use the Mac' });
    expect(`${w.text} ${w.label} ${w.live}`).not.toMatch(/enter/i);
  });

  it('keeps a short status as a label and writes a long one out', () => {
    const o = { mac: true, heard: '', note: '' };
    const short = pillWords('result', view({ status: 'Done', message: 'Opened a new tab.' }), o);
    expect(short).toMatchObject({ status: 'Done', text: 'Opened a new tab.' });
    const long = pillWords('result', view({ status: 'Finished, but I could not confirm it', message: 'Typed the address.' }), o);
    expect(long).toMatchObject({ status: '', text: 'Finished, but I could not confirm it. Typed the address.' });
  });

  it('reads its name as whole sentences, with one full stop each', () => {
    const o = { mac: true, heard: '', note: '' };
    const label = (f: Parameters<typeof pillWords>[0], over: Parameters<typeof view>[0], note = '') => pillWords(f, view(over), { ...o, note }).label;
    expect(label('result', { status: 'Done', message: 'Did all of it.' })).toBe('Done. Did all of it. Click to open Bungee.');
    expect(label('result', { status: 'Needs you', message: 'There are videos in Chrome and in Brave. Which one?' })).toBe('Needs you. There are videos in Chrome and in Brave. Which one? Click to open Bungee.');
    expect(label('result', { status: 'Stopped', message: '' })).toBe('Stopped. Click to open Bungee.');
    expect(label('note', {}, 'Talking needs the speech model')).toBe('Talking needs the speech model. Click to open Bungee.');
    expect(label('note', {}, 'Too short to hear.')).toBe('Too short to hear. Click to open Bungee.');
    expect(label('work', { busy: true, status: 'Working', step: 'Typing “lofi”.' })).toBe('Working: Typing “lofi”. Click for the steps.');
    expect(label('attention', { model: { label: 'Claude', local: false, problem: 'Add a key for Claude in Settings' } })).toBe('Add a key for Claude in Settings. Click to open Bungee.');
  });
});
