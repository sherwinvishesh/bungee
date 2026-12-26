import { describe, expect, it } from 'vitest';
import { AnswerKeys, isYesNo, plainAnswer, QUIET_BEFORE_MS, type AnswerKey } from '../src/shared/answer';

const key = (k: string, o: Partial<AnswerKey> = {}): AnswerKey => ({ key: k, code: /^[a-z]$/i.test(k) ? `Key${k.toUpperCase()}` : k, repeat: false, ctrlKey: false, metaKey: false, altKey: false, ...o });
/** The prompt has been up for a while, and nothing has been typed. */
const fresh = (k: AnswerKey, armed = true) => new AnswerKeys().press(k, 10_000, armed);

describe('Y and N in the approval prompt', () => {
  it('takes a letter pressed on its own, in either case', () => {
    expect(fresh(key('y'))).toBe('yes');
    expect(fresh(key('Y'))).toBe('yes');
    expect(fresh(key('n'))).toBe('no');
    expect(fresh(key('Escape'))).toBe('no');
  });

  it('never takes a yes before the prompt is armed, and takes a no at any time', () => {
    expect(fresh(key('y'), false)).toBe('early');
    expect(fresh(key('n'), false)).toBe('no');
    expect(fresh(key('Escape'), false)).toBe('no');
  });

  it('ignores letters in the middle of typing', () => {
    const k = new AnswerKeys();
    expect(k.press(key('a'), 1000, true)).toBe(null);
    expect(k.press(key('n'), 1000 + QUIET_BEFORE_MS - 1, true)).toBe('typing');
    expect(k.press(key('y'), 1000 + QUIET_BEFORE_MS + 100, true)).toBe('typing');
    expect(k.press(key('y'), 1000 + 3 * QUIET_BEFORE_MS, true)).toBe('yes');
  });

  it('still lets Esc say no in the middle of typing', () => {
    const k = new AnswerKeys();
    k.press(key('a'), 1000, true);
    expect(k.press(key('Escape'), 1050, true)).toBe('no');
  });

  it('ignores a held key, however long it is held', () => {
    const k = new AnswerKeys();
    for (let t = 1000; t < 4000; t += 80) expect(k.press(key('y', { repeat: true }), t, true)).toBe(null);
    expect(fresh(key('y', { repeat: true }))).toBe(null);
  });

  it('ignores shortcuts, and keys that move between or press the buttons', () => {
    for (const mod of ['ctrlKey', 'metaKey', 'altKey'] as const) expect(fresh(key('y', { [mod]: true }))).toBe(null);
    for (const k of ['Tab', 'Enter', ' ', 'Shift', 'Alt', 'a', '1']) expect(fresh(key(k))).toBe(null);
  });

  it('does not let the space or Enter in a sentence press a button', () => {
    const k = new AnswerKeys();
    let t = 1000;
    for (const c of 'hello there') expect(k.press(key(c), (t += 90), true)).toBe(c === ' ' ? 'typing' : null);
    expect(k.press(key('Enter'), t + 90, true)).toBe('typing');
    // After a pause, and right after Tab, they press the button in focus.
    expect(k.press(key('Enter'), t + 90 + QUIET_BEFORE_MS, true)).toBe(null);
    expect(k.press(key('Tab'), t + 2000, true)).toBe(null);
    expect(k.press(key(' '), t + 2050, true)).toBe(null);
  });

  it('takes no answer from "y" and Enter typed together, as in a terminal', () => {
    const k = new AnswerKeys();
    expect(k.press(key('y'), 5000, true)).toBe('yes');
    expect(k.press(key('Enter'), 5120, true)).toBe('typing');
  });

  it('lets Shift come before a capital Y without calling it typing', () => {
    const k = new AnswerKeys();
    k.press(key('Shift'), 1000, true);
    expect(k.press(key('Y'), 1040, true)).toBe('yes');
  });

  it('goes by the letter typed, and by its place on a layout without Latin letters', () => {
    // A German keyboard has Z where a US one has Y.
    expect(fresh(key('z', { code: 'KeyY' }))).toBe(null);
    expect(fresh(key('y', { code: 'KeyZ' }))).toBe('yes');
    // Russian: the keys marked Y and N on a US keyboard.
    expect(fresh(key('н', { code: 'KeyY' }))).toBe('yes');
    expect(fresh(key('т', { code: 'KeyN' }))).toBe('no');
    expect(fresh(key('ф', { code: 'KeyA' }))).toBe(null);
    expect(fresh(key('Dead', { code: 'KeyY' }))).toBe(null);
  });
});

describe('yes and no in words', () => {
  it('knows a plain yes or no', () => {
    for (const t of ['Yes.', 'yes please', 'Okay', 'go ahead', 'Yes, go ahead!']) expect(plainAnswer(t)).toBe('yes');
    for (const t of ['No', 'no, thanks', 'Don’t', "don't allow it", 'Cancel.']) expect(plainAnswer(t)).toBe('no');
  });

  it('leaves anything longer alone, and anything that is neither', () => {
    for (const t of ['yes and send it to Priya', 'no open Calculator', 'nobody', 'yesterday', 'stop', '', 'open notes', 'ok computer']) expect(plainAnswer(t)).toBe(null);
  });
});

describe('a question that Y or N answers', () => {
  it('is told from one that needs words', () => {
    for (const q of ['Should I press Guess now?', 'I found two files. Do you want me to delete the older one?', 'Is this the right account?', 'The page is open. Shall I go on?', 'So, would you like me to send it?', 'Do you want “Tea or coffee” opened?', 'Continue?']) expect(isYesNo(q), q).toBe(true);
    for (const q of ['Which one did you mean?', 'What time should I set?', 'Do you want tea or coffee?', 'Should I use Monday or Tuesday?', 'Could not find it.', 'Is it done? Which file next?', '']) expect(isYesNo(q), q).toBe(false);
  });
});
