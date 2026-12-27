// Who has the keyboard while Bungee works.
//
// The bar takes the keyboard to be typed into, and for the answer to a question. A key that
// Bungee presses for the person goes to whatever has the keyboard, so while the bar has it no
// key can reach the app the task is in: Find, Page Down and a switch to that app all fail, and
// the task ends saying the app has stopped responding. So the bar gives the keyboard back when
// the person has said what they want, and while a task works it keeps the keyboard only as long
// as the person is using the bar.

/** How long after a key or a click in the bar the person still counts as using it. */
export const USING_MS = 6000;

/**
 * - `said`: the person sent a request, an answer or a go-ahead from the bar. They are done there.
 * - `working`: a task is starting, or about to act. The person may be in the middle of typing.
 */
export type Moment = 'said' | 'working';

export interface BarKeyboard {
  /** The bar's window has the keyboard. */
  focused: boolean;
  /** When the person last pressed a key or a mouse button in the bar, in milliseconds; 0 for never. */
  usedAt: number;
}

/** Whether the bar gives the keyboard back to the app the person was in. */
export function givesBack(moment: Moment, bar: BarKeyboard, now: number): boolean {
  if (!bar.focused) return false;
  if (moment === 'said') return true;
  // Taking the keyboard from someone who is typing would send the rest of their words into the app.
  return now - bar.usedAt >= USING_MS;
}
