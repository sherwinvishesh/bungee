// The approval prompt. "Don't allow" has focus, so a stray Enter is a no. The
// allow button wakes up only after a short delay, and silence counts as a no.

import type { ApprovalView } from '../../shared/ipc';

interface Bridge {
  answer(id: string, answer: 'yes' | 'no'): void;
  onShow(cb: (v: ApprovalView) => void): void;
}

const bungee = (window as unknown as { bungee: Bridge }).bungee;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let current: ApprovalView | null = null;
let answered = false;

function send(a: 'yes' | 'no'): void {
  if (!current || answered) return;
  if (a === 'yes' && $<HTMLButtonElement>('yes').disabled) return;
  answered = true;
  bungee.answer(current.id, a);
}

bungee.onShow((v) => {
  current = v;
  answered = false;
  $('what').textContent = v.action;
  $('app').textContent = v.app ?? '';
  $('app-row').hidden = !v.app;
  $('target').textContent = v.target ?? '';
  $('target-row').hidden = !v.target;
  $('why').textContent = v.why;
  const yes = $<HTMLButtonElement>('yes');
  yes.disabled = true;
  $('no').focus();
  setTimeout(() => (yes.disabled = false), v.armMs);
  const bar = $('bar');
  bar.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: v.timeoutMs, easing: 'linear', fill: 'forwards' });
});

$('no').addEventListener('click', () => send('no'));
$('yes').addEventListener('click', () => send('yes'));
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    send('no');
  }
});
