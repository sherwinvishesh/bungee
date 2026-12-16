// The overlay shows where Bungee is about to act. It never takes clicks.

import type { OverlayMark } from '../../shared/ipc';

interface Bridge {
  onMark(cb: (m: OverlayMark) => void): void;
  onClear(cb: () => void): void;
}

const bungee = (window as unknown as { bungee: Bridge }).bungee;
const box = document.getElementById('box') as HTMLElement;
const label = document.getElementById('label') as HTMLElement;
const pointer = document.getElementById('pointer') as HTMLElement;

function px(n: number): string {
  return `${Math.round(n)}px`;
}

function mark(m: OverlayMark): void {
  box.className = `box ${m.kind}`;
  if (m.rect && m.rect.width > 0 && m.rect.height > 0) {
    const pad = 4;
    box.style.left = px(m.rect.x - pad);
    box.style.top = px(m.rect.y - pad);
    box.style.width = px(m.rect.width + pad * 2);
    box.style.height = px(m.rect.height + pad * 2);
    box.hidden = false;
  } else {
    box.hidden = true;
  }
  const at = m.point ?? (m.rect ? { x: m.rect.x + m.rect.width / 2, y: m.rect.y + m.rect.height / 2 } : null);
  pointer.hidden = !(m.ghostPointer && at);
  if (at) {
    pointer.style.left = px(at.x);
    pointer.style.top = px(at.y);
  }
  label.textContent = m.label;
  label.hidden = !m.label || !at;
  if (at) {
    const below = (m.rect ? m.rect.y + m.rect.height : at.y) + 12;
    const y = below + 28 < window.innerHeight ? below : (m.rect ? m.rect.y : at.y) - 36;
    label.style.top = px(Math.max(4, y));
    label.style.left = px(Math.max(4, Math.min(window.innerWidth - 370, at.x - 40)));
  }
}

function clear(): void {
  box.hidden = true;
  label.hidden = true;
  pointer.hidden = true;
}

bungee.onMark(mark);
bungee.onClear(clear);
