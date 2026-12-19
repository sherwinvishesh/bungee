// Bungee's own pointer. It glides to where Bungee is about to click or type, then fades.
// The page never takes clicks, and draws nothing else on the person's screen.

import type { OverlayMark } from '../../shared/ipc';

interface Bridge {
  onMark(cb: (m: OverlayMark) => void): void;
  onClear(cb: () => void): void;
}

const bungee = (window as unknown as { bungee: Bridge }).bungee;
const pointer = document.getElementById('pointer') as HTMLElement;
const tag = document.getElementById('tag') as HTMLElement;

/** Where the pointer comes in from the first time, so it arrives instead of popping up. */
const ARRIVES_FROM = 36;

const place = (x: number, y: number): void => {
  pointer.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
};

function mark(m: OverlayMark): void {
  if (pointer.classList.contains('away')) {
    pointer.classList.add('jump');
    place(m.x + ARRIVES_FROM, m.y + ARRIVES_FROM);
    void pointer.offsetWidth;
    pointer.classList.remove('jump', 'away');
  }
  place(m.x, m.y);
  tag.textContent = m.note ?? 'Bungee';
  // Near an edge the words go on the other side of the arrow.
  pointer.classList.toggle('left', m.x + 30 + tag.offsetWidth > window.innerWidth);
  pointer.classList.toggle('up', m.y + 50 > window.innerHeight);
}

bungee.onMark(mark);
bungee.onClear(() => pointer.classList.add('away'));
