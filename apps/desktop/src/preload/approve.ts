// The approval prompt's bridge. Whether an answer came from the person is
// decided here, in the preload's own isolated world, from the DOM's isTrusted
// flag: the page's scripts can't forge it. The main process checks again that
// the answer came from this window, after the arming delay, while it had focus.

import { contextBridge, ipcRenderer } from 'electron';
import { APPROVE, type ApprovalPicture, type ApprovalView } from '../shared/ipc';

/** How long after a real click or key press an answer may still be sent. */
const FRESH_MS = 1000;

let last: { at: number; trusted: boolean; target: string } = { at: -Infinity, trusted: false, target: '' };

function note(e: Event): void {
  const t = e.target as { id?: unknown } | null;
  last = { at: performance.now(), trusted: e.isTrusted, target: typeof t?.id === 'string' ? t.id : '' };
}

window.addEventListener('click', note, true);
window.addEventListener('keydown', note, true);

contextBridge.exposeInMainWorld('bungee', {
  answer: (id: string, answer: 'yes' | 'no') => {
    const real = last.trusted && performance.now() - last.at <= FRESH_MS && (answer === 'no' || last.target === 'yes');
    ipcRenderer.send(APPROVE.answer, { id: String(id), answer: answer === 'yes' ? 'yes' : 'no', trusted: real });
  },
  onShow: (cb: (v: ApprovalView) => void) => {
    ipcRenderer.on(APPROVE.show, (_e, v: ApprovalView) => cb(v));
  },
  onPicture: (cb: (p: ApprovalPicture) => void) => {
    ipcRenderer.on(APPROVE.picture, (_e, p: ApprovalPicture) => cb(p));
  },
});
