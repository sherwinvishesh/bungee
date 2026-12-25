// The first-run guide: what Bungee is, a brain, permissions, practice, then a first real task.
// Every step works from the keyboard. A key typed here goes to the main process once and is never shown again.

import type { PermissionView } from '../../shared/ipc';
import { kindInfo, typedUrl, type KeyCheck, type LocalServerView, type ModelChoice, type ModelKind, type ProbeView, type PullProgress, type SettingsView } from '../../shared/models';

interface Bridge {
  get(): Promise<SettingsView>;
  local(): Promise<LocalServerView>;
  setModel(choice: ModelChoice): Promise<SettingsView>;
  setKey(kind: string, key: string, session: boolean): Promise<{ ok: boolean; message: string; view: SettingsView }>;
  test(): Promise<ProbeView>;
  check(): Promise<KeyCheck>;
  pull(model: string): Promise<{ ok: boolean; message: string }>;
  cancelPull(): void;
  permissions(): Promise<PermissionView | null>;
  openPermission(pane: 'accessibility' | 'screenRecording'): void;
  resetPermissions(): Promise<{ ok: boolean; message: string }>;
  openPlayground(): void;
  finish(show: boolean): Promise<boolean>;
  onProgress(cb: (p: PullProgress) => void): void;
  onChanged(cb: (v: SettingsView) => void): void;
}

type Brain = 'local' | 'key' | 'chatgpt' | 'server';

const bungee = (window as unknown as { bungee: Bridge }).bungee;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const steps = [...document.querySelectorAll<HTMLElement>('.step')];
const marks = [...document.querySelectorAll<HTMLElement>('.progress li')];
const back = $<HTMLButtonElement>('back');
const next = $<HTMLButtonElement>('next');
const navMsg = $('nav-msg');
const brainEls = [...document.querySelectorAll<HTMLElement>('.brain')];
const panels: Record<Brain, HTMLElement> = { local: $('panel-local'), key: $('panel-key'), chatgpt: $('panel-chatgpt'), server: $('panel-server') };

const localStatus = $('local-status');
const localMissing = $('local-missing');
const localPick = $('local-pick');
const localModel = $<HTMLSelectElement>('local-model');
const localGet = $('local-get');
const getStart = $<HTMLButtonElement>('get-start');
const getCancel = $<HTMLButtonElement>('get-cancel');
const getBar = $('get-bar');
const getMsg = $('get-msg');

const keyForm = $<HTMLFormElement>('panel-key');
const keyInput = $<HTMLInputElement>('key-input');
const keySave = $<HTMLButtonElement>('key-save');
const keySession = $<HTMLInputElement>('key-session');
const keyHelp = $('key-help');
const keyMsg = $('key-msg');

const serverForm = $<HTMLFormElement>('panel-server');
const serverUrl = $<HTMLInputElement>('server-url');
const serverModel = $<HTMLInputElement>('server-model');
const serverKey = $<HTMLInputElement>('server-key');
const serverSave = $<HTMLButtonElement>('server-save');
const serverMsg = $('server-msg');

let step = 0;
let view: SettingsView | null = null;
let brain: Brain | null = null;
let local: LocalServerView | null = null;
let pulling = false;
/** The brain that was set up on step two, in words, for the last step. */
let chosen = '';
/** Set when the person has been told once that Bungee can't act without Accessibility. */
let warnedAx = false;
let permTimer: ReturnType<typeof setInterval> | null = null;

/** The text of an error from the main process, without Electron's wrapper. */
function plain(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err);
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

function say(el: HTMLElement, text: string, tone: '' | 'good' | 'warn' | 'bad' = ''): void {
  el.textContent = text;
  el.className = `${el.className.replace(/\b(good|warn|bad)\b/g, '').trim()} ${tone}`.trim();
}

// ---- Steps ----

const NEXT_LABEL = ['Get started', 'Continue', 'Continue', 'Continue', 'Finish'];

function show(n: number): void {
  step = Math.max(0, Math.min(steps.length - 1, n));
  steps.forEach((s, i) => (s.hidden = i !== step));
  marks.forEach((m, i) => {
    m.classList.toggle('done', i < step);
    if (i === step) m.setAttribute('aria-current', 'step');
    else m.removeAttribute('aria-current');
  });
  back.hidden = step === 0;
  next.textContent = NEXT_LABEL[step] ?? 'Continue';
  say(navMsg, '');
  if (step === 1 && brain === 'local') void checkLocal();
  if (step === 2) startPermissions();
  else stopPermissions();
  if (step === 4) renderSummary();
  steps[step]?.querySelector<HTMLElement>('h1')?.focus();
}

back.addEventListener('click', () => show(step - 1));
next.addEventListener('click', () => void advance());
$('skip').addEventListener('click', () => void bungee.finish(false));

async function advance(): Promise<void> {
  if (next.disabled) return;
  next.disabled = true;
  try {
    if (step === 1 && !(await setUpBrain())) return;
    if (step === 2 && !permissionsOk()) return;
    if (step === steps.length - 1) {
      await bungee.finish(true);
      return;
    }
    show(step + 1);
  } catch (err) {
    say(navMsg, plain(err), 'bad');
  } finally {
    next.disabled = false;
  }
}

// ---- Step two: the brain ----

function choose(b: Brain, focus = false): void {
  brain = b;
  for (const el of brainEls) {
    const on = el.dataset.brain === b;
    el.setAttribute('aria-checked', String(on));
    el.tabIndex = on ? 0 : -1;
    if (on && focus) el.focus();
  }
  for (const [k, p] of Object.entries(panels)) p.hidden = k !== b;
  say(navMsg, '');
  if (b === 'local') void checkLocal();
  if (b === 'key') renderKeyHelp();
  reveal(panels[b]);
}

/** Brings a panel that opened below the fold into view. */
function reveal(el: HTMLElement): void {
  requestAnimationFrame(() => el.scrollIntoView({ block: 'nearest' }));
}

const enabled = () => brainEls.filter((el) => el.getAttribute('aria-disabled') !== 'true');

for (const el of brainEls) {
  const b = el.dataset.brain as Brain;
  el.addEventListener('click', () => {
    if (el.getAttribute('aria-disabled') === 'true') {
      el.focus();
      return;
    }
    choose(b);
  });
  el.addEventListener('keydown', (e) => {
    const list = enabled();
    const i = list.indexOf(el);
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      if (el.getAttribute('aria-disabled') !== 'true') choose(b);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const dir = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
      const to = list[(Math.max(i, 0) + dir + list.length) % list.length];
      if (to) choose(to.dataset.brain as Brain, true);
    }
  });
}

/** Saves whatever the chosen brain needs. Returns false, with a reason on screen, if it can't be used yet. */
async function setUpBrain(): Promise<boolean> {
  if (!brain) {
    say(navMsg, 'Choose where Bungee’s brain runs.', 'warn');
    (brainEls[0] as HTMLElement).focus();
    return false;
  }
  if (brain === 'chatgpt') {
    say(navMsg, 'ChatGPT sign-in isn’t in this version yet. Choose another option.', 'warn');
    return false;
  }
  if (brain === 'local') {
    if (!local?.running || !localModel.value || pulling) {
      say(navMsg, pulling ? 'Wait for the download to finish.' : 'Bungee needs a local model that can see pictures first.', 'warn');
      return false;
    }
    const v = await bungee.setModel(
      local.server === 'lmstudio' && local.baseUrl ? { kind: 'openai-compatible', model: localModel.value, baseUrl: local.baseUrl } : { kind: 'ollama', model: localModel.value },
    );
    return accept(v, navMsg);
  }
  if (brain === 'key') {
    const kind = provider();
    if (keyInput.value.trim() && !(await saveKey())) return false;
    if (!view?.keys[kind]?.saved) {
      say(navMsg, `Paste your ${kindInfo(kind).label} key first.`, 'warn');
      keyInput.focus();
      return false;
    }
    const v = await bungee.setModel({ kind, model: kindInfo(kind).defaultModel });
    // It failed its check before. The account may have been put right since, so it is tried again rather than turned away.
    if (badKeys.has(kind)) {
      say(navMsg, 'Checking the key…');
      const c = await bungee.check();
      if (!c.ok) {
        say(navMsg, `${c.message} ${c.paste ? 'Paste the key again' : 'Put that right and press Continue again'}, or choose a different brain.`, 'warn');
        keyInput.focus();
        return false;
      }
      badKeys.delete(kind);
    }
    return accept(v, navMsg);
  }
  return connectServer();
}

/** Takes the new settings. A brain with a problem still counts as chosen, with the problem shown. */
function accept(v: SettingsView, where: HTMLElement): boolean {
  view = v;
  chosen = v.model.label;
  if (v.model.problem) say(where, v.model.problem, 'warn');
  return true;
}

// Keep it on this computer

async function checkLocal(): Promise<void> {
  say(localStatus, 'Looking for a local model server…');
  localMissing.hidden = localPick.hidden = localGet.hidden = true;
  try {
    local = await bungee.local();
  } catch {
    local = null;
  }
  renderLocal();
}

function renderLocal(): void {
  localMissing.hidden = localPick.hidden = localGet.hidden = true;
  if (!local?.running) {
    say(localStatus, 'No local model server is running on this computer.', 'warn');
    localMissing.hidden = false;
    return;
  }
  const lm = local.server === 'lmstudio';
  const where = lm ? 'LM Studio is running here.' : `Ollama ${local.version ?? ''} is running here.`.replace('  ', ' ');
  if (local.seeing.length) {
    say(localStatus, `${where} Nothing you ask leaves this computer.`, 'good');
    const keep = localModel.value || (view?.choice.kind === (lm ? 'openai-compatible' : 'ollama') ? view.choice.model : '');
    localModel.replaceChildren(
      ...local.seeing.map((m) => {
        const o = document.createElement('option');
        o.value = o.textContent = m;
        return o;
      }),
    );
    const pick = [keep, local.suggested].find((m) => m && local?.seeing.includes(m));
    if (pick) localModel.value = pick;
    localPick.hidden = false;
    reveal(panels.local);
    return;
  }
  say(localStatus, `${where} ${local.models.length ? 'None of its models can see pictures, and Bungee needs one to read the screen.' : 'It has no models yet.'}`, 'warn');
  if (lm) {
    // LM Studio downloads and loads models itself; Bungee only asks Ollama to.
    say(localStatus, `${where} Load a model that can see pictures in LM Studio (for example Qwen3-VL 2B), then check again.`, 'warn');
    localMissing.hidden = false;
    reveal(panels.local);
    return;
  }
  $('get-name').textContent = local.suggested;
  localGet.hidden = false;
  reveal(panels.local);
}

$('local-recheck').addEventListener('click', () => void checkLocal());

getStart.addEventListener('click', async () => {
  if (!local || local.server !== 'ollama' || pulling) return;
  pulling = true;
  getStart.disabled = true;
  getCancel.hidden = false;
  getBar.hidden = false;
  setBar(0);
  say(getMsg, 'Starting the download…');
  try {
    const r = await bungee.pull(local.suggested);
    if (r.ok) {
      say(getMsg, 'Downloaded.', 'good');
      await checkLocal();
    } else say(getMsg, r.message, 'warn');
  } catch (err) {
    say(getMsg, plain(err), 'bad');
  } finally {
    pulling = false;
    getStart.disabled = false;
    getCancel.hidden = true;
    getStart.textContent = 'Try again';
  }
});
getCancel.addEventListener('click', () => {
  bungee.cancelPull();
  say(getMsg, 'Stopping…');
});

function setBar(fraction: number): void {
  const pct = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
  getBar.setAttribute('aria-valuenow', String(pct));
  (getBar.firstElementChild as HTMLElement).style.width = `${pct}%`;
}

bungee.onProgress((p) => {
  if (!pulling || p.model !== local?.suggested) return;
  setBar(p.fraction);
  say(getMsg, p.fraction > 0 && p.fraction < 1 ? `Downloading… ${Math.round(p.fraction * 100)}%` : 'Preparing the model…');
});

// Use my API key

function provider(): ModelKind {
  const r = keyForm.querySelector<HTMLInputElement>('input[name="provider"]:checked');
  return (r?.value as ModelKind) ?? 'openai';
}

function renderKeyHelp(): void {
  const kind = provider();
  const info = kindInfo(kind);
  const saved = view?.keys[kind];
  let help = info.keyHelp;
  if (saved?.saved) {
    const kept = saved.where === 'session' ? 'is kept until Bungee quits' : saved.where === 'environment' ? 'comes from the development environment' : 'is already saved';
    help = `A key for ${info.label} ${kept}. Paste a new one to replace it, or continue.`;
  }
  keyHelp.textContent = help;
  if (view && view.lockKeys && !view.secureStorage) {
    keySession.checked = true;
    keySession.disabled = true;
    keyHelp.textContent += ' This system has no keychain, so the key is kept only until Bungee quits.';
  }
  keySave.disabled = !keyInput.value.trim();
}

keyForm.addEventListener('change', (e) => {
  if ((e.target as HTMLInputElement).name === 'provider') {
    say(keyMsg, '');
    renderKeyHelp();
  }
});
// "input" covers typing, pasting from the menu and dropping text, so a pasted key always enables saving.
for (const ev of ['input', 'paste', 'change'] as const) {
  keyInput.addEventListener(ev, () => queueMicrotask(() => (keySave.disabled = !keyInput.value.trim())));
}
keyForm.addEventListener('submit', (e) => {
  e.preventDefault();
  void saveKey();
});

/** The providers whose saved key failed its last check. Not something to go on with unasked. */
const badKeys = new Set<ModelKind>();

async function saveKey(): Promise<boolean> {
  const key = keyInput.value.trim();
  if (!key) return true;
  const kind = provider();
  keyInput.value = '';
  keySave.disabled = true;
  try {
    const r = await bungee.setKey(kind, key, keySession.checked || (view?.lockKeys === true && view.secureStorage === false));
    view = r.view;
    if (!r.ok) {
      say(keyMsg, r.message, 'bad');
      keyInput.focus();
      return false;
    }
    const v = await bungee.setModel({ kind, model: kindInfo(kind).defaultModel });
    accept(v, keyMsg);
    if (!v.model.problem) {
      say(keyMsg, 'Checking the key…');
      const c = await bungee.check();
      if (!c.ok) {
        badKeys.add(kind);
        // The help line would say that a key is saved and to continue, which is just what won't work.
        keyHelp.textContent = kindInfo(kind).keyHelp;
        say(keyMsg, c.paste ? `${c.message} Paste the key again.` : `${c.message} When that is sorted out, press Continue: the key is saved and is checked again.`, 'bad');
        keyInput.focus();
        return false;
      }
      badKeys.delete(kind);
      if (c.checked) say(keyMsg, `${r.message} It works: Bungee will use ${v.model.label}.`, 'good');
      else say(keyMsg, `${r.message} Bungee will use ${v.model.label}, but couldn’t check the key just now: ${c.message} It’s tried again with the first task.`, 'warn');
    }
    renderKeyHelp();
    reveal(keyMsg);
    return true;
  } catch (err) {
    say(keyMsg, plain(err), 'bad');
    return false;
  }
}

// Connect my own server

for (const f of [serverUrl, serverModel]) {
  f.addEventListener('input', () => (serverSave.disabled = !serverUrl.value.trim() || !serverModel.value.trim()));
}
serverForm.addEventListener('submit', (e) => {
  e.preventDefault();
  void connectServer();
});

async function connectServer(): Promise<boolean> {
  const baseUrl = typedUrl(serverUrl.value);
  if (baseUrl) serverUrl.value = baseUrl;
  const model = serverModel.value.trim();
  if (!baseUrl || !model) {
    say(serverMsg, baseUrl ? 'Type the model’s name.' : 'Type your server’s address.', 'warn');
    (baseUrl ? serverModel : serverUrl).focus();
    return false;
  }
  try {
    const key = serverKey.value.trim();
    if (key) {
      serverKey.value = '';
      const r = await bungee.setKey('openai-compatible', key, view?.lockKeys === true && view.secureStorage === false);
      view = r.view;
      if (!r.ok) {
        say(serverMsg, r.message, 'bad');
        return false;
      }
    }
    const v = await bungee.setModel({ kind: 'openai-compatible', model, baseUrl });
    accept(v, serverMsg);
    if (!v.model.problem) say(serverMsg, `Bungee will use ${v.model.label}.`, 'good');
    return true;
  } catch (err) {
    say(serverMsg, plain(err), 'bad');
    return false;
  }
}

// ---- Step three: permissions ----

const PERM_WORDS: Record<string, [string, 'good' | 'warn' | 'bad' | '']> = {
  granted: ['On', 'good'],
  denied: ['Off', 'bad'],
  unknown: ['Unknown', ''],
};
let perms: PermissionView | null = null;

function renderPermissions(p: PermissionView | null): void {
  const had = perms;
  perms = p;
  $('perms').hidden = p === null;
  $('perm-none').hidden = p !== null;
  if (!p) return;
  for (const [id, state] of [['perm-ax', p.accessibility], ['perm-sr', p.screenRecording]] as const) {
    const [word, tone] = PERM_WORDS[state] ?? ['Unknown', ''];
    const chip = $(id);
    chip.textContent = word;
    chip.className = `chip ${id === 'perm-sr' && tone === 'bad' ? 'warn' : tone}`.trim();
  }
  $('perm-stuck').hidden = !openedPane || (p.accessibility === 'granted' && p.screenRecording === 'granted');
  if (had && had.accessibility !== 'granted' && p.accessibility === 'granted') {
    say($('perm-msg'), 'Accessibility is on. Bungee can act now.', 'good');
    if (warnedAx) say(navMsg, '');
  }
}

async function pollPermissions(): Promise<void> {
  try {
    renderPermissions(await bungee.permissions());
  } catch {
    /* the next poll tries again */
  }
}

function startPermissions(): void {
  void pollPermissions();
  if (!permTimer) permTimer = setInterval(() => void pollPermissions(), 1500);
}
function stopPermissions(): void {
  if (permTimer) clearInterval(permTimer);
  permTimer = null;
}

/** Continuing without Accessibility is allowed, after one plain warning. */
function permissionsOk(): boolean {
  if (perms?.accessibility === 'granted' || warnedAx) return true;
  warnedAx = true;
  if (!perms) say(navMsg, 'Bungee can’t check its permissions right now. Press Continue again to go on; you can turn them on later in Settings.', 'warn');
  else say(navMsg, 'Bungee can’t click or type until Accessibility is on. You can turn it on later. Press Continue again to go on.', 'warn');
  return false;
}

/** Set once the person has opened a pane, so the stale-entry help shows only when it can apply. */
let openedPane = false;
function openPane(pane: 'accessibility' | 'screenRecording'): void {
  openedPane = true;
  bungee.openPermission(pane);
}
$('open-ax').addEventListener('click', () => openPane('accessibility'));
$('open-sr').addEventListener('click', () => openPane('screenRecording'));
$('reset-perms').addEventListener('click', () => {
  const btn = $('reset-perms') as HTMLButtonElement;
  btn.disabled = true;
  void bungee
    .resetPermissions()
    .then((r) => say($('perm-msg'), r.message, r.ok ? '' : 'warn'))
    .catch(() => say($('perm-msg'), 'Could not reset. Remove Bungee from the list with the minus button instead.', 'warn'))
    .finally(() => (btn.disabled = false));
});

// ---- Steps four and five ----

$('playground').addEventListener('click', () => bungee.openPlayground());

function renderSummary(): void {
  const parts = [chosen ? `Brain: ${chosen}.` : view ? `Brain: ${view.model.label}.` : ''];
  if (perms) parts.push(perms.accessibility === 'granted' ? 'Accessibility is on.' : 'Accessibility is still off, so Bungee can only answer, not act.');
  $('summary').textContent = parts.filter(Boolean).join(' ');
}

function renderShortcut(v: SettingsView): void {
  $('shortcut').textContent = v.shortcut;
  for (const k of document.querySelectorAll('.shortcut-copy')) k.textContent = v.shortcut;
}

// ---- Start ----

bungee.onChanged((v) => {
  view = v;
  renderShortcut(v);
  if (brain === 'key') renderKeyHelp();
});

if (/Mac/.test(navigator.userAgent)) document.body.classList.add('mac');
void bungee.get().then((v) => {
  view = v;
  renderShortcut(v);
  renderPermissions(v.permissions as PermissionView | null);
});
show(0);
