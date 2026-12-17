// The bar: one line to tell Bungee what to do, and a few lines of plain status.

import type { BackResult, BarView, ModeName, StepMark, TimelineRow, TimelineView } from '../../shared/ipc';

interface Bridge {
  submit(text: string): void;
  stop(): void;
  hide(): void;
  resize(height: number): void;
  setMode(mode: ModeName): void;
  openSettings(pane: 'accessibility' | 'screenRecording'): void;
  showSettings(): void;
  painted(): void;
  snapBack(how: 'task' | 'step' | 'to', step?: number): void;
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
const tl = $<HTMLElement>('timeline');
const tlRequest = $<HTMLElement>('tl-request');
const tlStep = $<HTMLButtonElement>('tl-step');
const tlSnap = $<HTMLButtonElement>('tl-snap');
const tlSnapText = $<HTMLElement>('tl-snap-text');
const tlResult = $<HTMLElement>('tl-result');
const tlRows = $<HTMLOListElement>('tl-rows');

const MARK_WORDS: Record<StepMark, string> = { can: 'can snap back', cannot: 'can’t be undone', 'may-not': 'may not snap back' };
const MARK_PATHS: Record<StepMark, string[]> = {
  // A hook pulling back; a barred circle; a broken loop.
  can: ['M6 4L3 7l3 3', 'M3.4 7H10a3 3 0 0 1 0 6H8'],
  cannot: ['M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11z', 'M4.2 11.8l7.6-7.6'],
  'may-not': ['M3 8a5 5 0 0 1 9.2-2.7', 'M13 8a5 5 0 0 1-9.2 2.7', 'M12.2 2.8v2.6H9.6'],
};
/** A few words on the row; the reason underneath says the rest. */
const BACK_WORDS: Record<BackResult, string> = {
  reversed: 'Put back',
  already: 'Already back',
  nothing: 'Nothing to undo',
  cannot: 'Can’t be undone',
  'may-not': 'May not be back',
  conflict: 'Kept your change',
  left: 'Left open',
  failed: 'Not put back',
  'not-reached': 'Not tried',
};
const backClass = (r: BackResult): string =>
  r === 'reversed' || r === 'already' || r === 'nothing' ? 'back-ok' : r === 'failed' ? 'back-bad' : r === 'not-reached' ? 'back-none' : 'back-soft';
/** What each row last showed, so only a change animates. */
const seenBack = new Map<string, BackResult | null>();
let seenSummary = '';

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
  renderTimeline(v.timeline, v.busy);
  fit();
}

function svg(paths: string[], cls: string): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const el = document.createElementNS(NS, 'svg');
  el.setAttribute('viewBox', '0 0 16 16');
  el.setAttribute('aria-hidden', 'true');
  el.setAttribute('class', cls);
  for (const d of paths) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    el.appendChild(p);
  }
  return el;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function row(t: TimelineView, r: TimelineRow, last: boolean, idle: boolean): HTMLLIElement {
  const key = `${t.task}#${r.step}`;
  const back = r.back?.result ?? null;
  const changed = seenBack.has(key) && seenBack.get(key) !== back && back !== null;
  seenBack.set(key, back);
  const li = el('li', `tl-row mark-${r.mark}${back ? ` ${backClass(back)}` : ''}${changed ? ' pop' : ''}`);
  const said = back ? `${BACK_WORDS[back]}${r.back?.reason ? `. ${r.back.reason}` : ''}` : MARK_WORDS[r.mark];
  li.setAttribute('aria-label', `Step ${r.step}: ${r.label}. ${said}`);
  li.append(el('span', 'tl-n', String(r.step).padStart(2, '0')), svg(MARK_PATHS[r.mark], 'tl-mark'), el('span', 'tl-label', r.label));
  const end = el('span', 'tl-end');
  if (back) {
    const b = el('span', 'tl-back', backClass(back) === 'back-ok' ? '✓' : '✕');
    b.title = BACK_WORDS[back];
    end.append(el('span', 'tl-chip', BACK_WORDS[back]), b);
  } else {
    if (idle && !last && t.canSnapBack) {
      const here = el('button', 'tl-here', 'Back to here');
      here.type = 'button';
      here.title = `Put back the steps after step ${r.step}`;
      here.setAttribute('aria-label', `Snap back to just after step ${r.step}`);
      here.addEventListener('click', () => bungee.snapBack('to', r.step));
      end.append(here);
    }
    // The hook icon and the legend say "can snap back"; only the exceptions get words.
    if (r.mark !== 'can') end.append(el('span', 'tl-chip', MARK_WORDS[r.mark]));
  }
  li.append(end);
  // Why it can't be undone, or why a snap back left it.
  const why = back && back !== 'reversed' && back !== 'already' && back !== 'not-reached' ? (r.back?.reason ?? '') : !back && r.mark !== 'can' ? (r.why ?? '') : '';
  li.append(el('span', 'tl-why', why));
  return li;
}

function renderTimeline(t: TimelineView | null, busy: boolean): void {
  const show = Boolean(t && (t.rows.length > 0 || t.snapped));
  tl.hidden = !show;
  if (!t || !show) return;
  const idle = !busy;
  tl.classList.toggle('snapping', t.snapping);
  tlRequest.textContent = t.request;
  tlRequest.title = t.request;
  tlSnap.disabled = !idle || !t.canSnapBack;
  tlStep.disabled = !idle || !t.canSnapBack;
  // After a snap back, "Undo last step" would mean something else; the main button carries on instead.
  tlStep.hidden = t.rows.length < 2 || t.snapped !== null || t.snapping;
  tlSnapText.textContent = t.snapping ? 'Snapping back…' : t.snapped && t.canSnapBack ? 'Snap back again' : 'Snap back';
  tlSnap.hidden = Boolean(t.snapped && !t.canSnapBack);
  // Hidden while a task is still running: the buttons appear when it ends.
  if (busy && !t.snapping) tlSnap.hidden = tlStep.hidden = true;

  const summary = t.snapped?.summary ?? '';
  tlResult.hidden = !t.snapped;
  tlResult.textContent = summary;
  tlResult.className = `tl-result${t.snapped ? (t.snapped.ok ? ' ok' : ' part') : ''}`;
  if (summary && summary !== seenSummary) {
    tlResult.classList.add('pop');
    if (t.snapped?.ok) {
      barEl.classList.remove('snapped-ok');
      void barEl.offsetWidth;
      barEl.classList.add('snapped-ok');
    }
  }
  seenSummary = summary;

  const rows = [...t.rows].sort((a, b) => a.step - b.step);
  tlRows.replaceChildren(...rows.map((r, i) => row(t, r, i === rows.length - 1, idle)));
  const latest = tlRows.querySelector('.pop') ?? (busy ? tlRows.lastElementChild : null);
  latest?.scrollIntoView({ block: 'nearest' });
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
tlSnap.addEventListener('click', () => bungee.snapBack('task'));
tlStep.addEventListener('click', () => bungee.snapBack('step'));

bungee.onView(render);
bungee.onFocus(() => {
  ask.focus();
  ask.select();
  requestAnimationFrame(() => requestAnimationFrame(() => bungee.painted()));
});

new ResizeObserver(fit).observe(barEl);
