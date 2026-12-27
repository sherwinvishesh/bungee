// The bar: a small pill at the bottom of the screen. Hold the talk key anywhere and
// it listens; let go and Bungee does what was said, the pill saying what it is doing
// in a few words. Click it, or press the shortcut, and it opens into a panel to type,
// see the steps and snap back.

import { AnswerKeys, isYesNo, SETTLE_MS } from '../../shared/answer';
import type { BackResult, BarView, ModeName, StepMark, TalkAction, TimelineRow, TimelineView, VoiceResult } from '../../shared/ipc';
import { speak } from '../shared/speak';
import { showWords } from '../shared/words';
import { MODE_WORDS, pillFace, pillWords, type Face, type VoiceShow } from './face';
import { HOLD_MS, PushToTalk, type VoiceBridge, type VoicePhase } from './voice';

interface Bridge extends VoiceBridge {
  submit(text: string): void;
  stop(): void;
  /** Carries on now with a paused task. */
  resume(): void;
  /** Closes the panel and gives the keyboard back; the pill stays when it should. */
  hide(): void;
  resize(width: number, height: number, panel: boolean, resting: boolean): void;
  /** Opens the panel with the keyboard, to type. */
  expand(): void;
  setMode(mode: ModeName): void;
  openSettings(pane: 'accessibility' | 'screenRecording'): void;
  showSettings(): void;
  /** Opens the window that saves a write-up of the last task. */
  report(): void;
  painted(): void;
  snapBack(how: 'task' | 'step' | 'to', step?: number): void;
  acceptOffer(): void;
  onView(cb: (v: BarView) => void): void;
  onFocus(cb: () => void): void;
  onTalk(cb: (a: TalkAction) => void): void;
}

const bungee = (window as unknown as { bungee: Bridge }).bungee;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const shell = $<HTMLElement>('shell');
const barEl = $<HTMLElement>('bar');
const pillMain = $<HTMLButtonElement>('pill-main');
const pillStop = $<HTMLButtonElement>('pill-stop');
const pillGo = $<HTMLButtonElement>('pill-go');
const go = $<HTMLButtonElement>('go');
const pillStatus = $<HTMLElement>('pill-status');
const pillText = $<HTMLElement>('pill-text');
const pillMode = $<HTMLElement>('pill-mode');
const panel = $<HTMLElement>('panel');
const live = $<HTMLElement>('live');
const ask = $<HTMLInputElement>('ask');
const mode = $<HTMLSelectElement>('mode');
const stop = $<HTMLButtonElement>('stop');
const collapse = $<HTMLButtonElement>('collapse');
const status = $<HTMLElement>('status');
const state = $<HTMLElement>('state');
const from = $<HTMLElement>('from');
const step = $<HTMLElement>('step');
const message = $<HTMLElement>('message');
const beyond = $<HTMLElement>('beyond');
const offer = $<HTMLButtonElement>('offer');
const offerText = $('offer-text');
const yes = $<HTMLButtonElement>('yes');
const no = $<HTMLButtonElement>('no');
const stopKey = $('stop-key');
const tried = $<HTMLElement>('tried');
const triedRows = $<HTMLUListElement>('tried-rows');
const handSnap = $<HTMLButtonElement>('hand-snap');
const handOver = $<HTMLButtonElement>('hand-over');
const report = $<HTMLButtonElement>('report');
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
const talk = $<HTMLButtonElement>('talk');
const voiceEl = $<HTMLElement>('voice');
const voiceText = $<HTMLElement>('voice-text');
const MAC = navigator.platform.startsWith('Mac');
const TALK_KEY = MAC ? '⌥' : 'Alt';
const still = matchMedia('(prefers-reduced-motion: reduce)');

/** How long a result stays on the pill before it goes back to resting. */
const RESULT_MS = 5000;
/** How long the words heard stay on the pill before it shows the work. */
const HEARD_MS = 1600;
/** A voice problem, long enough to read. */
const NOTE_MS = 6000;
/** A pointer resting on the pill this long shows what it does. */
const HINT_MS = 260;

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
  drive: 'Drive: Bungee uses the real pointer and keyboard. It waits while you use the mouse or keyboard.',
  preview: 'Preview: Bungee shows what it would do and does nothing.',
};

let view: BarView | null = null;
let lastEsc = 0;
/** The panel is open: typing, the steps, anything that needs the person. */
let open = false;
/** What the voice part is showing, for the pill. */
let voiceShow: VoiceShow = 'none';
let heard = '';
let note = '';
let voiceTimer = 0;
/** A finished task's result is on the pill. */
let resultOn = false;
let resultTimer = 0;
let resultSeen = '';
let hovering = false;
let hintTimer = 0;
let face: Face = 'rest';
let lastLive = '';
/** The words heard were put in the box to check: opening the panel keeps them. */
let filled = false;

function render(v: BarView): void {
  const wasBusy = view?.busy ?? false;
  view = v;
  barEl.classList.toggle('busy', v.busy);
  for (const t of ['neutral', 'good', 'warn', 'bad']) barEl.classList.toggle(`tone-${t}`, !v.busy && v.tone === t);
  if (mode.value !== v.mode) mode.value = v.mode;
  mode.title = MODE_HELP[v.mode];
  stop.hidden = !v.busy;
  go.hidden = pillGo.hidden = !(v.busy && v.paused);
  barEl.classList.toggle('paused', v.busy && v.paused);
  const showStatus = v.busy || Boolean(v.message) || Boolean(v.step);
  status.hidden = !showStatus;
  state.textContent = v.status;
  from.textContent = v.busy && v.from === 'command line' ? 'Asked from the command line' : v.busy && v.from === 'connected agent' ? 'Asked by a connected agent' : '';
  step.textContent = v.step;
  showWords(message, v.message);
  beyond.textContent = v.hint;
  beyond.hidden = !v.hint;
  // A task that was not finished comes back to the person with three choices.
  const back = v.busy ? null : v.offer;
  offer.hidden = handOver.hidden = report.hidden = !back;
  offerText.textContent = back?.label ?? '';
  const plainYes = answers(v) === 'question';
  yes.hidden = no.hidden = !plainYes;
  stopKey.hidden = !(v.busy && v.paused);
  handSnap.hidden = !back || !v.timeline?.canSnapBack || v.timeline.snapped !== null;
  tried.hidden = !back?.tried.length;
  triedRows.replaceChildren(
    ...(back?.tried ?? []).map((t) => {
      const li = document.createElement('li');
      li.append(el('span', 'tried-what', t.what), el('span', 'tried-why', t.why));
      return li;
    }),
  );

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
  hint.textContent = answers(v) ? 'Press Y or N, or type an answer' : v.busy ? 'Esc twice, anywhere, stops' : v.voice.on ? `Enter to start · Hold ${TALK_KEY} to talk · Esc to close` : `Enter to start · Esc to close · ${v.shortcut}`;
  talk.hidden = !v.voice.on;
  talk.title = v.voice.ready ? `Hold to talk, or hold ${TALK_KEY} in any app` : 'Push-to-talk needs the speech model. Download it in Settings, under Voice.';
  talk.setAttribute('aria-label', v.voice.ready ? 'Hold to talk' : 'Hold to talk (needs the speech model)');
  document.body.dataset.talkKey = v.voice.on ? (v.voice.globalKey ? 'any-app' : 'here') : 'off';
  if (!v.voice.on && ptt.busy) ptt.release(false);
  // Spoken replies: the result of a task, read aloud by the system's own voice.
  if (wasBusy && !v.busy && v.voice.speakReplies && (v.status || v.message)) speak([v.status, v.message].filter(Boolean).join('. '));
  const m = v.model;
  modelText.textContent = m.problem ? m.problem : m.local ? `${m.label} · on this computer` : `${m.label} · cloud`;
  modelEl.className = `model ${m.problem ? 'problem' : m.local ? 'local' : 'cloud'}`;
  modelEl.title = m.problem ?? (m.local ? 'Runs on this computer. Nothing leaves it.' : 'Uses a cloud service. What you ask and the screen text are sent to it.');
  ask.placeholder = v.busy ? 'Tell Bungee to change course' : v.asking ? 'Answer Bungee' : 'Tell Bungee what to do';
  renderTimeline(v.timeline, v.busy);

  // A task that has just ended, or a new problem: its result stays on the pill a few seconds.
  const told = v.busy ? '' : `${v.status}\n${v.message}\n${v.tone}`;
  if (v.busy) {
    resultOn = false;
    clearTimeout(resultTimer);
    resultTimer = 0;
  } else if (told !== resultSeen && (v.message || v.status !== 'Ready')) showResult();
  resultSeen = told;
  renderPill();
}

// ---------------------------------------------------------------------------
// The pill

function renderPill(): void {
  const next = pillFace({ view, voice: voiceShow, result: resultOn });
  const changed = next !== face;
  face = next;
  barEl.dataset.face = face;
  if (face !== 'rest') setHint(false);
  const w = pillWords(face, view, { mac: MAC, heard, note });
  pillStatus.textContent = w.status;
  pillText.textContent = w.text;
  pillMode.textContent = view ? MODE_WORDS[view.mode] : '';
  pillMode.title = view ? MODE_HELP[view.mode] : '';
  pillMain.setAttribute('aria-label', w.label);
  pillMain.title = face === 'rest' ? '' : [w.status, w.text].filter(Boolean).join(' · ');
  // While the panel is open its own status speaks; the pill speaks only for itself.
  if (!open && w.live && w.live !== lastLive) live.textContent = w.live;
  lastLive = w.live;
  if (changed && !open) enter();
  fit();
}

function showResult(): void {
  resultOn = true;
  clearTimeout(resultTimer);
  resultTimer = window.setTimeout(endResult, RESULT_MS);
}

function endResult(): void {
  resultTimer = 0;
  // Still being read: it goes once the pointer leaves.
  if (hovering) return;
  resultOn = false;
  renderPill();
}

function setHint(on: boolean): void {
  clearTimeout(hintTimer);
  hintTimer = 0;
  if (barEl.classList.contains('hinting') === on) return;
  barEl.classList.toggle('hinting', on);
  fit();
}

// The pill's hint and focus mark follow the Tab key only. On macOS, Chromium puts the
// keyboard on the first button whenever the window is shown, even while another app
// has it; to the page that looks like the person tabbing there, and the resting pill
// would show its hint and grow.
window.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') document.body.dataset.keys = '1';
}, true);
window.addEventListener('pointerdown', () => delete document.body.dataset.keys, true);
pillMain.addEventListener('focus', fit);
pillMain.addEventListener('blur', fit);

function enter(): void {
  barEl.classList.remove('enter');
  void barEl.offsetWidth;
  barEl.classList.add('enter');
}
barEl.addEventListener('animationend', (e) => {
  if (e.target === barEl) barEl.classList.remove('enter');
});

barEl.addEventListener('pointerenter', () => {
  hovering = true;
  if (face === 'rest' && !open) hintTimer = window.setTimeout(() => setHint(face === 'rest' && !open), HINT_MS);
});
barEl.addEventListener('pointerleave', () => {
  hovering = false;
  setHint(false);
  if (resultOn && !resultTimer) resultTimer = window.setTimeout(endResult, 1500);
});

pillMain.addEventListener('click', () => {
  openPanel();
  bungee.expand();
});
pillGo.addEventListener('click', (e) => {
  e.stopPropagation();
  bungee.resume();
});
pillStop.addEventListener('click', (e) => {
  e.stopPropagation();
  bungee.stop();
  // A click on the pill took the keyboard from the app the person is in: give it back.
  if (document.hasFocus() && !open) bungee.hide();
});

// ---------------------------------------------------------------------------
// The panel

function openPanel(): void {
  if (open) return;
  open = true;
  setHint(false);
  panel.hidden = false;
  barEl.classList.add('open');
  // The window grows to fit; the panel is drawn once it has, so nothing shows cut off.
  barEl.classList.add('settling');
  barEl.classList.remove('enter');
  fit();
  clearTimeout(settleTimer);
  settleTimer = window.setTimeout(settled, 180);
}

let settleTimer = 0;
let need = { width: 0, height: 0 };
function settled(): void {
  clearTimeout(settleTimer);
  if (!barEl.classList.contains('settling')) return;
  barEl.classList.remove('settling');
  enter();
}
window.addEventListener('resize', () => {
  if (barEl.classList.contains('settling') && window.innerWidth >= need.width - 1 && window.innerHeight >= need.height - 1) settled();
});

function closePanel(): void {
  if (!open) return;
  open = false;
  panel.hidden = true;
  barEl.classList.remove('open', 'settling');
  if (!ptt.busy && voiceShow !== 'problem') voiceEl.hidden = true;
  lastLive = '';
  renderPill();
  enter();
}

/** Esc, the close button or a click elsewhere: back to the pill, and the keyboard back to the app the person is in. */
function letGo(): void {
  closePanel();
  bungee.hide();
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
  // With a task handed back, Snap back is one of its choices below, and there only.
  if (!handSnap.hidden) tlSnap.hidden = true;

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
  edges();
}

/** The list fades out at an edge with more beyond it, in place of a scroll bar. */
function edges(): void {
  const { scrollTop, scrollHeight, clientHeight } = tlRows;
  tlRows.classList.toggle('more-above', scrollTop > 1);
  tlRows.classList.toggle('more-below', scrollTop + clientHeight < scrollHeight - 1);
}
tlRows.addEventListener('scroll', edges, { passive: true });

// ---------------------------------------------------------------------------
// Voice

const ptt = new PushToTalk(bungee, {
  show: (phase: VoicePhase, text: string) => showVoice(phase, text),
  hide: () => hideVoice(),
  level: (x: number) => setLevel(x),
  result: (r: VoiceResult) => voiceResult(r),
});
void ptt.warm();

function setVoice(s: VoiceShow, ms = 0): void {
  clearTimeout(voiceTimer);
  voiceShow = s;
  if (ms) {
    voiceTimer = window.setTimeout(() => {
      if (voiceShow === s) setVoice('none');
    }, ms);
  }
  renderPill();
}

function showVoice(phase: VoicePhase | 'heard', text: string | Node[]): void {
  voiceEl.hidden = false;
  voiceEl.className = `voice ${phase}`;
  if (typeof text === 'string') voiceText.textContent = text;
  else voiceText.replaceChildren(...text);
  const on = phase === 'starting' || phase === 'listening';
  if (on || phase === 'hearing') setLevel(0, true);
  talk.classList.toggle('on', on);
  talk.setAttribute('aria-pressed', String(on));
  if (phase === 'problem') {
    note = typeof text === 'string' ? text : (voiceText.textContent ?? '');
    setVoice('problem', NOTE_MS);
  } else if (phase !== 'heard') setVoice(phase);
  else fit();
}

function hideVoice(): void {
  voiceEl.hidden = true;
  talk.classList.remove('on');
  talk.setAttribute('aria-pressed', 'false');
  setLevel(0, true);
  setVoice('none');
}

/** The microphone's loudness on the three bars: quick to rise, slower to fall, each bar a little apart. */
let level = 0;
function setLevel(x: number, reset = false): void {
  level = reset ? 0 : Math.max(x, level * 0.8);
  const t = performance.now() / 1000;
  const wobble = still.matches ? [0.72, 1, 0.84] : [0.62 + 0.38 * Math.sin(t * 11.3), 0.85 + 0.15 * Math.sin(t * 7.1 + 1), 0.55 + 0.45 * Math.sin(t * 9.7 + 2)];
  wobble.forEach((w, i) => barEl.style.setProperty(`--l${i + 1}`, Math.min(1, level * (0.45 + 0.55 * Math.abs(w)) * 1.15).toFixed(3)));
}

function quoted(t: string): HTMLElement {
  return el('q', '', t);
}

function voiceResult(r: VoiceResult): void {
  if (r.kind === 'nothing' || r.kind === 'error') return showVoice('problem', r.message);
  const parts: Node[] = [document.createTextNode('Heard '), quoted(r.heard)];
  if (r.corrected) parts.push(document.createTextNode(', taken as '), quoted(r.text));
  if (r.kind === 'ran') {
    showVoice('heard', parts);
    heard = r.text;
    return setVoice('heard', HEARD_MS);
  }
  // Put in the box to check first: the person presses Enter.
  ask.value = r.text;
  // “Scroll down.” then the next sentence, without a second full stop.
  const said = r.corrected ? r.text : r.heard;
  parts.push(document.createTextNode(`${/[.!?]$/.test(said) ? '' : '.'} ${r.message}`));
  showVoice('heard', parts);
  setVoice('none');
  if (open && document.hasFocus()) return caretToEnd();
  filled = true;
  openPanel();
  bungee.expand();
}

function caretToEnd(): void {
  ask.focus();
  ask.setSelectionRange(ask.value.length, ask.value.length);
}

// The voice list fills in after the first ask.
window.speechSynthesis?.getVoices();

function startTalking(by: 'key' | 'button' | 'global'): void {
  if (!view?.voice.on || ptt.busy) return;
  window.speechSynthesis?.cancel();
  void ptt.start(by);
}

// The talk key held in any app: Bungee hears it and tells the page.
bungee.onTalk((a) => {
  if (typeof a === 'object') return ptt.busy ? undefined : showVoice('problem', a.refused);
  if (a === 'start') return startTalking('global');
  if (ptt.by === 'global') ptt.release(a === 'release');
});

// The talk key in this page, when Bungee can't hear it everywhere.
let holdTimer = 0;
function cancelHold(): void {
  clearTimeout(holdTimer);
  holdTimer = 0;
}
const keyHere = () => Boolean(view?.voice.on && !view.voice.globalKey);

window.addEventListener('keydown', (e) => {
  if (e.key === 'Alt') {
    // The talk key on its own, held: not a chord like ⌥E, and not repeated.
    if (keyHere() && !e.repeat && !e.ctrlKey && !e.metaKey && !e.shiftKey && !ptt.busy && !holdTimer) {
      holdTimer = window.setTimeout(() => {
        holdTimer = 0;
        startTalking('key');
      }, HOLD_MS);
    }
    return;
  }
  // Any other key while the talk key is down is a shortcut or a special character.
  cancelHold();
  if (ptt.listening && ptt.by === 'key') ptt.release(false);
});
window.addEventListener('keyup', (e) => {
  if (e.key !== 'Alt') return;
  if (holdTimer) cancelHold();
  else if (ptt.by === 'key') ptt.release(true);
});
window.addEventListener('blur', () => {
  cancelHold();
  if (ptt.listening && (ptt.by === 'key' || ptt.by === 'button')) ptt.release(false);
  // A click in another app: the panel folds back into the pill.
  if (open) closePanel();
});

talk.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  talk.setPointerCapture(e.pointerId);
  startTalking('button');
});
const letGoTalk = () => {
  if (ptt.by === 'button') ptt.release(true);
};
talk.addEventListener('pointerup', letGoTalk);
talk.addEventListener('pointercancel', letGoTalk);
talk.addEventListener('keydown', (e) => {
  if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
    e.preventDefault();
    startTalking('button');
  }
});
talk.addEventListener('keyup', (e) => {
  if (e.key === ' ' || e.key === 'Enter') letGoTalk();
});

// ---------------------------------------------------------------------------
// Size: the window follows the page exactly, standing on the bottom centre.

let lastLayout = '';
function fit(): void {
  const cs = getComputedStyle(document.body);
  const r = shell.getBoundingClientRect();
  const width = Math.ceil(r.width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight));
  const height = Math.ceil(r.height + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom));
  const hinted = barEl.classList.contains('hinting') || (document.body.dataset.keys === '1' && pillMain.matches(':focus-visible'));
  const resting = !open && face === 'rest' && !hinted;
  const key = `${width}x${height}:${open}:${resting}`;
  if (key === lastLayout) return;
  lastLayout = key;
  need = { width, height };
  bungee.resize(width, height, open, resting);
}

// ---------------------------------------------------------------------------
// Y and N answer whatever Bungee waits for, so no mouse is needed.

/** What a yes or a no would answer now. */
function answers(v: BarView | null): 'pause' | 'offer' | 'question' | null {
  if (!v) return null;
  if (v.busy) return v.paused ? 'pause' : null;
  if (v.offer) return 'offer';
  return v.asking && isYesNo(v.message) ? 'question' : null;
}
function answer(a: 'yes' | 'no'): void {
  const to = answers(view);
  if (to === 'pause') return a === 'yes' ? bungee.resume() : bungee.stop();
  if (to === 'offer') return a === 'yes' ? bungee.acceptOffer() : letGo();
  if (to === 'question') bungee.submit(a);
}
yes.addEventListener('click', () => answer('yes'));
no.addEventListener('click', () => answer('no'));

const answerKeys = new AnswerKeys();
/** A letter that may be an answer or the first of a word: "y" on its own, or "yesterday". */
let letterHeld: { key: string; timer: number } | null = null;
window.addEventListener('keydown', (e) => {
  if (letterHeld) {
    // More came: it was typing, so the letter goes where it was meant to.
    clearTimeout(letterHeld.timer);
    ask.value = letterHeld.key + ask.value;
    letterHeld = null;
    caretToEnd();
    return;
  }
  if (!open || !answers(view) || ask.value || e.isComposing) return;
  const move = answerKeys.press(e, performance.now(), true);
  if (e.key === 'Escape' || (move !== 'yes' && move !== 'no')) return;
  e.preventDefault();
  letterHeld = {
    key: e.key,
    timer: window.setTimeout(() => {
      letterHeld = null;
      answer(move);
    }, SETTLE_MS),
  };
}, true);

ask.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    const t = ask.value.trim();
    if (!t) return;
    bungee.submit(t);
    ask.value = '';
    filled = false;
  }
});

window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  window.speechSynthesis?.cancel();
  if (ptt.listening && ptt.by !== 'global') {
    ptt.release(false);
    return;
  }
  const now = performance.now();
  // Two presses stop a task, the same as anywhere else on the screen.
  if (view?.busy && now - lastEsc < 600) bungee.stop();
  lastEsc = now;
  letGo();
});

mode.addEventListener('change', () => bungee.setMode(mode.value as ModeName));
stop.addEventListener('click', () => bungee.stop());
go.addEventListener('click', () => bungee.resume());
collapse.addEventListener('click', () => letGo());
offer.addEventListener('click', () => bungee.acceptOffer());
handSnap.addEventListener('click', () => bungee.snapBack('task'));
handOver.addEventListener('click', () => letGo());
report.addEventListener('click', () => bungee.report());
permAx.addEventListener('click', () => bungee.openSettings('accessibility'));
permSr.addEventListener('click', () => bungee.openSettings('screenRecording'));
prefs.addEventListener('click', () => bungee.showSettings());
tlSnap.addEventListener('click', () => bungee.snapBack('task'));
tlStep.addEventListener('click', () => bungee.snapBack('step'));

bungee.onView(render);
// The shortcut, a click on the pill, or a question to answer: the panel opens, ready to type.
bungee.onFocus(() => {
  openPanel();
  if (filled) {
    filled = false;
    caretToEnd();
  } else {
    if (!ptt.busy && voiceShow !== 'problem') hideVoice();
    ask.focus();
    ask.select();
  }
  requestAnimationFrame(() => requestAnimationFrame(() => bungee.painted()));
});

new ResizeObserver(fit).observe(shell);
renderPill();
