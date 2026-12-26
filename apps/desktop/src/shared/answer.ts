// Answering Bungee without a mouse: the letters Y and N in the approval prompt, and the words
// "yes" and "no" said while the talk key is held.
//
// The prompt takes the keyboard when it opens, and it may open while the person is typing in
// another app. So a Y counts only when it stands alone: nothing typed just before it, and nothing
// typed just after. Space and Enter press the button in focus, so they are left out too while
// someone is typing. A no needs less care, because a no never does anything.

/** A letter this soon after another key is part of typing, not an answer. */
export const QUIET_BEFORE_MS = 600;
/** After a Y, this long without another key before it counts. Someone typing "you" has gone on by then. */
export const SETTLE_MS = 500;

export interface AnswerKey {
  key: string;
  code: string;
  repeat: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/** What a key press means to the prompt. `typing`: it came in the middle of other keys, so it is ignored. */
export type AnswerMove = 'yes' | 'no' | 'typing' | 'early' | null;

/** The letter pressed. On a layout without Latin letters, the key where Y or N sits on a Latin one. */
function letter(k: AnswerKey): string {
  const typed = k.key.toLowerCase();
  if (/^[a-z]$/.test(typed)) return typed;
  return [...typed].length === 1 && /\p{L}/u.test(typed) ? k.code.replace(/^Key/, '').toLowerCase() : '';
}

const HELD = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn', 'AltGraph']);
/** Keys that press the button in focus. */
const PRESS_KEYS = new Set(['Enter', ' ']);

export class AnswerKeys {
  private last = Number.NEGATIVE_INFINITY;
  /** When something was last typed: a letter, a digit, a mark or Backspace. Not Tab, which moves between the buttons. */
  private typed = Number.NEGATIVE_INFINITY;

  /** `armed`: the prompt has been up long enough for a yes. */
  press(k: AnswerKey, now: number, armed: boolean): AnswerMove {
    if (HELD.has(k.key)) return null;
    if (k.key === 'Escape') return 'no';
    // A key held down is one press, and it is no pause in the typing either.
    const alone = !k.repeat && now - this.last >= QUIET_BEFORE_MS;
    this.last = now;
    // The space in "hello there" must not press Don't allow. After a pause, or after Tab, it presses the button as usual.
    if (PRESS_KEYS.has(k.key)) return now - this.typed < QUIET_BEFORE_MS ? 'typing' : null;
    if ([...k.key].length === 1 || k.key === 'Backspace') this.typed = now;
    if (k.repeat || k.ctrlKey || k.metaKey || k.altKey) return null;
    const l = letter(k);
    if (l !== 'y' && l !== 'n') return null;
    if (!alone) return 'typing';
    if (l === 'n') return 'no';
    return armed ? 'yes' : 'early';
  }
}

const YES = /^(yes|yeah|yep|yes please|yes go ahead|go ahead|allow|allow it|allow once|ok|okay|sure|do it)$/;
const NO = /^(no|nope|no thanks|no thank you|don'?t|do not|don'?t allow|don'?t allow it|do not allow|do not allow it|don'?t do it|cancel|cancel it)$/;

/** A whole request that is only a yes or a no. Anything longer is something to do, not an answer. */
export function plainAnswer(text: string): 'yes' | 'no' | null {
  const t = text.toLowerCase().replace(/’/g, "'").replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return YES.test(t) ? 'yes' : NO.test(t) ? 'no' : null;
}

/** How a question that yes or no answers begins. "Which one?" and "What time?" need words. */
const ASKS_YES_NO = /^(?:(?:so|ok|okay|and|now|just to check)[, ]+)?(?:should|shall|do|does|did|is|are|was|were|am|can|could|would|will|may|might|have|has|had|want|ready|continue|proceed|go ahead|carry on|ok to|okay to)\b/i;

/**
 * Whether Y or N answers this. The last question counts, and not one that offers a choice
 * ("Do you want tea or coffee?"): a yes to that says nothing.
 */
export function isYesNo(question: string): boolean {
  const last = question.replace(/["“”][^"“”]*["“”]/g, '…').split(/(?<=[.!?:])\s+/).filter((s) => s.trim().endsWith('?')).at(-1)?.trim();
  return !!last && ASKS_YES_NO.test(last) && !/\bor\b(?! not\b)/i.test(last);
}
