// The bar: one line to tell Bungee what to do, and a few lines of plain status.

import type { BarView, ModeName } from '../../shared/ipc';

interface Bridge {
  submit(text: string): void;
  stop(): void;
  hide(): void;
  resize(height: number): void;
  setMode(mode: ModeName): void;
  openSettings(pane: 'accessibility' | 'screenRecording'): void;
  showSettings(): void;
  painted(): void;
  onView(cb: (v: BarView) => void): void;
  onFocus(cb: () => void): void;
}

const bungee = (window as unknown as { bungee: Bridge }).bungee;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const barEl = $<HTMLElement>('bar');
const ask = $<HTMLInputElement>('ask');
const mode = $<HTMLSelectElement>('mode');
const stop = $<HTMLButtonElement>('stop');
const status = $<HTMLElement>('status');
const state = $<HTMLElement>('state');
const from = $<HTMLElement>('from');
const step = $<HTMLElement>('step');
const message = $<HTMLElement>('message');
const perm = $<HTMLElement>('perm');
const permText = $<HTMLElement>('perm-text');
const permAx = $<HTMLButtonElement>('perm-ax');
const permSr = $<HTMLButtonElement>('perm-sr');
const keys = $<HTMLElement>('keys');
const keysText = $<HTMLElement>('keys-text');
const hint = $<HTMLElement>('hint');
const prefs = $<HTMLButtonElement>('prefs');
const modelEl = $<HTMLElement>('model');
const modelText = $<HTMLElement>('model-text');

const MODE_HELP: Record<ModeName, string> = {
  background: 'Background: Bungee works without moving your pointer or switching apps when it can.',
  drive: 'Drive: Bungee uses the real pointer and keyboard. Move the mouse to pause it.',
  preview: 'Preview: Bungee shows what it would do and does nothing.',
};

let view: BarView | null = null;
let lastEsc = 0;

function render(v: BarView): void {
  view = v;
  barEl.classList.toggle('busy', v.busy);
  for (const t of ['neutral', 'good', 'warn', 'bad']) barEl.classList.toggle(`tone-${t}`, !v.busy && v.tone === t);
  if (mode.value !== v.mode) mode.value = v.mode;
  mode.title = MODE_HELP[v.mode];
  stop.hidden = !v.busy;
  const showStatus = v.busy || Boolean(v.message) || Boolean(v.step);
  status.hidden = !showStatus;
  state.textContent = v.status;
  from.textContent = v.busy && v.from === 'command line' ? 'Asked from the command line' : v.busy && v.from === 'connected agent' ? 'Asked by a connected agent' : '';
  step.textContent = v.step;
  message.textContent = v.message;

  const p = v.permissions;
  const needAx = p?.accessibility === 'denied';
  const needSr = p?.screenRecording === 'denied';
  perm.hidden = !needAx && !needSr;
  permAx.hidden = !needAx;
  permSr.hidden = !needSr;
  permText.textContent = needAx
    ? 'Bungee needs Accessibility permission to read and use other apps. Turn it on for Bungee in System Settings, then come back.'
    : needSr
      ? 'Screen Recording lets Bungee see apps that don’t describe their contents. Bungee works without it, but sees less.'
      : '';

  keys.hidden = !v.shortcutProblem;
  keysText.textContent = v.shortcutProblem ?? '';
  hint.textContent = v.busy ? 'Esc twice, anywhere, stops' : `Enter to start · Esc to close · ${v.shortcut}`;
  const m = v.model;
  modelText.textContent = m.problem ? m.problem : m.local ? `${m.label} · on this computer` : `${m.label} · cloud`;
  modelEl.className = `model ${m.problem ? 'problem' : m.local ? 'local' : 'cloud'}`;
  modelEl.title = m.problem ?? (m.local ? 'Runs on this computer. Nothing leaves it.' : 'Uses a cloud service. What you ask and the screen text are sent to it.');
  ask.placeholder = v.busy ? 'Tell Bungee to change course' : 'Tell Bungee what to do';
  fit();
}

function fit(): void {
  const style = getComputedStyle(document.body);
  const pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  bungee.resize(Math.ceil(barEl.getBoundingClientRect().height + pad));
}

ask.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    const t = ask.value.trim();
    if (!t) return;
    bungee.submit(t);
    ask.value = '';
  }
});

window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  const now = performance.now();
  if (view?.busy) {
    // Two presses stop the task, the same as anywhere else on the screen.
    if (now - lastEsc < 600) bungee.stop();
    lastEsc = now;
    return;
  }
  bungee.hide();
});

mode.addEventListener('change', () => bungee.setMode(mode.value as ModeName));
stop.addEventListener('click', () => bungee.stop());
permAx.addEventListener('click', () => bungee.openSettings('accessibility'));
permSr.addEventListener('click', () => bungee.openSettings('screenRecording'));
prefs.addEventListener('click', () => bungee.showSettings());

bungee.onView(render);
bungee.onFocus(() => {
  ask.focus();
  ask.select();
  requestAnimationFrame(() => requestAnimationFrame(() => bungee.painted()));
});

new ResizeObserver(fit).observe(barEl);
