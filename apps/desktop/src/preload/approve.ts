// The approval prompt's bridge. Whether an answer came from the person is
// decided here, in the preload's own isolated world, from the DOM's isTrusted
// flag: the page's scripts can't forge it. The letters Y and N are judged here for
// the same reason, by the rules in shared/answer.ts. The main process checks again
// that the answer came from this window, after the arming delay, while it had focus.

import { contextBridge, ipcRenderer } from 'electron';
import { AnswerKeys, SETTLE_MS } from '../shared/answer';
import { APPROVE, type ApprovalKey, type ApprovalPicture, type ApprovalView } from '../shared/ipc';

/** How long after a real click or key press an answer may still be sent. */
const FRESH_MS = 1000;

let last: { at: number; trusted: boolean; target: string } = { at: -Infinity, trusted: false, target: '' };

function note(e: Event): void {
  const t = e.target as { id?: unknown } | null;
  last = { at: performance.now(), trusted: e.isTrusted, target: typeof t?.id === 'string' ? t.id : '' };
}

const keys = new AnswerKeys();
let asking: { id: string; armedAt: number } | null = null;
let settling: ReturnType<typeof setTimeout> | undefined;
let tell: (k: ApprovalKey) => void = () => undefined;
let ignoredSpace = false;

function answerNow(answer: 'yes' | 'no'): void {
  if (!asking) return;
  ipcRenderer.send(APPROVE.answer, { id: asking.id, answer, trusted: true });
  asking = null;
}

function onKey(e: KeyboardEvent): void {
  note(e);
  if (!e.isTrusted || !asking) return;
  const waiting = settling !== undefined;
  const move = keys.press(e, performance.now(), performance.now() >= asking.armedAt);
  // Shift and the like, and the Y still held down, change nothing. Any other key takes a waiting Y back.
  if (waiting && !(move === null && (e.repeat || /^(Shift|Control|Alt|Meta|CapsLock)$/.test(e.key)))) {
    clearTimeout(settling);
    settling = undefined;
    if (move !== 'no') tell('not-allowing');
  }
  if (move === null) return;
  // A key that is taken as an answer, or as typing, must not also press a button.
  e.preventDefault();
  if (e.key === ' ') ignoredSpace = true;
  if (move === 'no') return answerNow('no');
  if (move === 'yes') {
    settling = setTimeout(() => {
      settling = undefined;
      // The window may have lost the keyboard meanwhile: then the person is no longer looking at this.
      if (document.hasFocus()) answerNow('yes');
      else tell('not-allowing');
    }, SETTLE_MS);
    return tell('allowing');
  }
  if (!waiting) tell(move);
}

window.addEventListener('click', note, true);
window.addEventListener('keydown', onKey, true);
// A button is pressed when Space comes up, not when it goes down, so an ignored Space is stopped there as well.
window.addEventListener('keyup', (e) => {
  if (e.key === ' ' && ignoredSpace) e.preventDefault();
  if (e.key === ' ') ignoredSpace = false;
}, true);
ipcRenderer.on(APPROVE.show, (_e, v: ApprovalView) => {
  asking = { id: v.id, armedAt: performance.now() + v.armMs };
});

contextBridge.exposeInMainWorld('bungee', {
  answer: (id: string, answer: 'yes' | 'no') => {
    const real = last.trusted && performance.now() - last.at <= FRESH_MS && (answer === 'no' || last.target === 'yes');
    ipcRenderer.send(APPROVE.answer, { id: String(id), answer: answer === 'yes' ? 'yes' : 'no', trusted: real });
  },
  onShow: (cb: (v: ApprovalView) => void) => {
    ipcRenderer.on(APPROVE.show, (_e, v: ApprovalView) => cb(v));
  },
  onKey: (cb: (k: ApprovalKey) => void) => {
    tell = cb;
    ipcRenderer.on(APPROVE.note, (_e, k: ApprovalKey) => cb(k));
  },
  onPicture: (cb: (p: ApprovalPicture) => void) => {
    ipcRenderer.on(APPROVE.picture, (_e, p: ApprovalPicture) => cb(p));
  },
});
