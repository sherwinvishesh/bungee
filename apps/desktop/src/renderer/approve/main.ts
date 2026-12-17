// The approval prompt. "Don't allow" has focus, so a stray Enter is a no. The
// allow button wakes up only after a short delay, and silence counts as a no.

import type { ApprovalPicture, ApprovalView } from '../../shared/ipc';

interface Bridge {
  answer(id: string, answer: 'yes' | 'no'): void;
  onShow(cb: (v: ApprovalView) => void): void;
  onPicture(cb: (p: ApprovalPicture) => void): void;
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
  $('pic-frame').hidden = true;
  $('pic-note').hidden = false;
  $('pic-note').textContent = 'Taking a picture of it…';
  const yes = $<HTMLButtonElement>('yes');
  yes.disabled = true;
  $('no').focus();
  setTimeout(() => (yes.disabled = false), v.armMs);
  const bar = $('bar');
  bar.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: v.timeoutMs, easing: 'linear', fill: 'forwards' });
});

// The picture's box has a fixed size from the start; the picture is fitted inside it.
bungee.onPicture((p) => {
  if (!current || p.id !== current.id) return;
  const note = $('pic-note');
  if (!p.src || !p.src.startsWith('data:image/png;base64,')) {
    note.textContent = 'No picture of this one. Check the app before you answer.';
    return;
  }
  const box = $('pic').getBoundingClientRect();
  const fitsWide = p.ratio > box.width / box.height;
  const frame = $('pic-frame');
  frame.style.width = `${Math.round(fitsWide ? box.width : box.height * p.ratio)}px`;
  frame.style.height = `${Math.round(fitsWide ? box.width / p.ratio : box.height)}px`;
  const img = $<HTMLImageElement>('pic-img');
  img.src = p.src;
  img.alt = current.target ? `Picture of ${current.target}, with what is around it` : 'Picture of the place Bungee would act on';
  const mark = $('pic-mark');
  mark.hidden = !p.mark;
  if (p.mark) Object.assign(mark.style, { left: `${p.mark.left}%`, top: `${p.mark.top}%`, width: `${p.mark.width}%`, height: `${p.mark.height}%` });
  frame.hidden = false;
  note.hidden = true;
});

$('no').addEventListener('click', () => send('no'));
$('yes').addEventListener('click', () => send('yes'));
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    send('no');
  }
});
