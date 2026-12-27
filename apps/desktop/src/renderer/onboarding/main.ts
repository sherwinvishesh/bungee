// The set-up guide: the two switches, a brain, the voice, four practice jobs, and what to remember.
// One small step at a time, and each has to work before the next: a switch is on, the brain has
// answered, the voice was heard, a job was done. It works from the keyboard alone. A key typed here
// goes to the main process once and is never shown again.

import type { GuideState, GuideTask, ModeName, PermissionView, Practice } from '../../shared/ipc';
import { commandBox, showWords } from '../shared/words';
import { kindInfo, otherWay, typedUrl, type KeyCheck, type LocalServerView, type ModelChoice, type ModelKind, type PullProgress, type SettingsView } from '../../shared/models';

interface Bridge {
  get(): Promise<SettingsView>;
  state(): Promise<GuideState>;
  at(step: number): void;
  local(): Promise<LocalServerView>;
  setModel(choice: ModelChoice): Promise<SettingsView>;
  setKey(kind: string, key: string, session: boolean): Promise<{ ok: boolean; message: string; view: SettingsView }>;
  check(): Promise<KeyCheck>;
  pull(model: string): Promise<{ ok: boolean; message: string }>;
  cancelPull(): void;
  permissions(): Promise<PermissionView | null>;
  openPermission(pane: 'accessibility' | 'screenRecording'): void;
  resetPermissions(): Promise<{ ok: boolean; message: string }>;
  reveal(): void;
  speechDownload(): Promise<{ ok: boolean; message: string }>;
  speechCancel(): void;
  microphone(): Promise<SettingsView>;
  listen(on: boolean): void;
  practice(what: Practice): Promise<{ ok: boolean; message: string }>;
  setMode(mode: ModeName): Promise<SettingsView>;
  finish(show: boolean): Promise<boolean>;
  later(): void;
  onProgress(cb: (p: PullProgress) => void): void;
  onSpeechProgress(cb: (p: { fraction: number }) => void): void;
  onChanged(cb: (v: SettingsView) => void): void;
  onHeard(cb: (text: string) => void): void;
  onTask(cb: (t: GuideTask) => void): void;
}

type Brain = 'local' | 'key' | 'server' | 'agent';
type Tone = '' | 'good' | 'warn' | 'bad';

const bungee = (window as unknown as { bungee: Bridge }).bungee;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const HELLO = 0, SWITCHES = 1, BRAIN = 2, VOICE = 3, PRACTISE = 4, READY = 5;

const steps = [...document.querySelectorAll<HTMLElement>('.step')];
const marks = [...document.querySelectorAll<HTMLElement>('.progress li')];
const back = $<HTMLButtonElement>('back');
const next = $<HTMLButtonElement>('next');
const navMsg = $('nav-msg');
const brainEls = [...document.querySelectorAll<HTMLElement>('.brain')];
const panels: Record<Brain, HTMLElement> = { local: $('panel-local'), key: $('panel-key'), server: $('panel-server'), agent: $('panel-agent') };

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

let step = HELLO;
let guide: GuideState = { for: 'setup', at: 0 };
let view: SettingsView | null = null;
let brain: Brain | null = null;
let local: LocalServerView | null = null;
let pulling = false;
/** The chosen brain has answered. */
let works = false;
let perms: PermissionView | null = null;
/** The person chose to go on without pictures, or without the voice. */
let noPictures = false;
let noVoice = false;
let heard = false;
const practised = new Set<Practice>();

/** The text of an error from the main process, without Electron's wrapper. */
function plain(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err);
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

function say(el: HTMLElement, text: string, tone: Tone = ''): void {
  showWords(el, text);
  el.className = `${el.className.replace(/\b(good|warn|bad)\b/g, '').trim()} ${tone}`.trim();
}

// ---- Steps ----

const JOBS: readonly Practice[] = ['press', 'job', 'back', 'ask'];
const canAct = () => perms?.accessibility === 'granted';
const canSee = () => perms?.screenRecording === 'granted';

/** Whether a step is done, going by what works now and not by what was pressed. */
function isDone(n: number): boolean {
  switch (n) {
    case SWITCHES:
      return canAct() && (canSee() || noPictures);
    case BRAIN:
      return works;
    case VOICE:
      return heard || noVoice;
    case PRACTISE:
      return JOBS.every((j) => practised.has(j));
    case READY:
      return false;
    default:
      return true;
  }
}

/** What is still to do on this step, in a few words. Shown beside the button that waits for it. */
function left(): string {
  if (step === SWITCHES) return canAct() ? 'One more: Screen Recording.' : 'Waiting for Accessibility.';
  if (step === VOICE) return speechReady() ? (micOk() ? 'Say something, so you know it hears you.' : 'Allow the microphone.') : 'Get the listener first.';
  if (step === PRACTISE) return `${JOBS.filter((j) => practised.has(j)).length} of ${JOBS.length} done. You can skip this.`;
  return '';
}

/** Everything that depends on what is done: the ticks, the steps on top and the button. */
function paint(): void {
  marks.forEach((m) => {
    const n = Number(m.dataset.for);
    m.classList.toggle('done', n < READY && isDone(n));
    if (n === step) m.setAttribute('aria-current', 'step');
    else m.removeAttribute('aria-current');
  });
  for (const li of document.querySelectorAll<HTMLElement>('.plan li')) li.classList.toggle('done', isDone(Number(li.dataset.plan)));
  back.hidden = step === HELLO || guide.for === 'switches';
  // The brain is tried when Continue is pressed; the other steps show for themselves whether they are done.
  // Practice is there for whoever wants it, and never in the way.
  const ok = step === BRAIN ? brain !== null : step === PRACTISE || step === READY || isDone(step);
  next.disabled = busy || !ok;
  next.textContent = step === HELLO ? (guide.at > 0 ? 'Carry on' : 'Start') : step === READY || guide.for === 'switches' ? 'Done' : step === PRACTISE && !isDone(PRACTISE) ? 'Skip practice' : 'Continue';
  if (step !== BRAIN && step !== READY) say(navMsg, ok && step !== PRACTISE ? '' : isDone(step) ? '' : left());
}

let busy = false;
/** The person is past the switches, so the step they were on last time no longer matters. */
let passed = false;

function show(n: number): void {
  step = Math.max(HELLO, Math.min(READY, n));
  steps.forEach((s, i) => (s.hidden = i !== step));
  say(navMsg, '');
  if (guide.for === 'setup') bungee.at(step);
  if (step === SWITCHES) startPermissions();
  else if (step !== HELLO) stopPermissions();
  if (step === BRAIN) void enterBrain();
  bungee.listen(step === VOICE);
  if (step === VOICE) renderVoice();
  if (step === PRACTISE) renderJobs();
  if (step === READY) renderReady();
  paint();
  document.querySelector('.stage')!.scrollTop = 0;
  steps[step]?.querySelector<HTMLElement>('h1')?.focus();
}

back.addEventListener('click', () => show(step - 1));
next.addEventListener('click', () => void advance());
$('later').addEventListener('click', () => bungee.later());

async function advance(): Promise<void> {
  if (next.disabled) return;
  busy = true;
  next.disabled = true;
  try {
    if (step === BRAIN && !(await setUpBrain())) return;
    if (step === READY || guide.for === 'switches') {
      await bungee.finish(step === READY);
      return;
    }
    // A guide taken up again goes on where the person was. What already works is still shown, and is quick to pass.
    // After an update only the switches are off, so they are followed by the step the person was on.
    const was = guide.at > SWITCHES && guide.at < READY ? guide.at : 0;
    show(step === HELLO && was && isDone(SWITCHES) ? was : step === SWITCHES && was > step + 1 && !passed ? was : step + 1);
    if (step > SWITCHES) passed = true;
  } catch (err) {
    say(navMsg, plain(err), 'bad');
  } finally {
    busy = false;
    if (step !== BRAIN) paint();
    else next.disabled = brain === null;
  }
}

/** A brain set up before is chosen again and tried at once, so a person who starts over only has to press Continue. */
async function enterBrain(): Promise<void> {
  if (brain || !view) return;
  const kind = view.choice.kind;
  const b: Brain | null = kind === 'ollama' ? null : kind === 'openai-compatible' ? 'server' : kindInfo(kind).agent ? 'agent' : view.keys[kind]?.saved ? 'key' : null;
  if (!b) return;
  if (b === 'key') for (const r of keyForm.querySelectorAll<HTMLInputElement>('input[name="provider"]')) r.checked = r.value === kind;
  if (b === 'agent') for (const r of panels.agent.querySelectorAll<HTMLInputElement>('input[name="agent"]')) r.checked = r.value === kind;
  if (b === 'server') {
    serverUrl.value = view.choice.baseUrl ?? '';
    serverModel.value = view.choice.model;
    serverSave.disabled = !serverUrl.value || !serverModel.value;
  }
  choose(b);
  busy = true;
  try {
    await tried();
  } finally {
    busy = false;
    if (step === BRAIN) next.disabled = false;
  }
}

// ---- The brain ----

function choose(b: Brain, focus = false): void {
  brain = b;
  for (const el of brainEls) {
    const on = el.dataset.brain === b;
    el.setAttribute('aria-checked', String(on));
    el.tabIndex = on ? 0 : -1;
    if (on && focus) el.focus();
  }
  for (const [k, p] of Object.entries(panels)) p.hidden = k !== b;
  brainWorks('');
  say(navMsg, '');
  if (b === 'local') void checkLocal();
  if (b === 'key') renderKeyHelp();
  if (b === 'agent') renderAgentHelp();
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
  if (brain === 'local') {
    if (!local?.running || !localModel.value || pulling) {
      say(navMsg, pulling ? 'Wait for the download to finish.' : 'Bungee needs a local model that can see pictures first.', 'warn');
      return false;
    }
    const v = await bungee.setModel(
      local.server === 'lmstudio' && local.baseUrl ? { kind: 'openai-compatible', model: localModel.value, baseUrl: local.baseUrl } : { kind: 'ollama', model: localModel.value },
    );
    return accept(v, navMsg) && tried();
  }
  if (brain === 'key') {
    const kind = provider();
    if (keyInput.value.trim() && !(await saveKey())) return false;
    if (!view?.keys[kind]?.saved) {
      say(navMsg, `Paste your ${kindInfo(kind).label} key first.`, 'warn');
      keyInput.focus();
      return false;
    }
    const v = await bungee.setModel({ kind, model: view.choice.kind === kind && view.choice.model ? view.choice.model : kindInfo(kind).defaultModel });
    if (!accept(v, navMsg)) return false;
    return tried();
  }
  if (brain === 'agent') {
    say(navMsg, `Looking for ${kindInfo(agentKind()).label}…`);
    const v = await bungee.setModel({ kind: agentKind(), model: view?.choice.kind === agentKind() ? view.choice.model : '' });
    return accept(v, navMsg) && tried();
  }
  return (await connectServer()) && tried();
}

/** Asks the chosen brain for one tiny answer. Only one that answers lets the person go on. */
async function tried(): Promise<boolean> {
  if (works) return true;
  say(navMsg, 'Trying it out…');
  const c = await bungee.check();
  if (!c.ok) {
    const kind = brain === 'key' ? provider() : null;
    if (kind) badKeys.add(kind);
    say(navMsg, `${c.message} ${kind && c.paste ? 'Paste the key again' : 'Put that right and press Continue again'}, or choose another brain.`, 'warn');
    if (kind) keyInput.focus();
    return false;
  }
  brainWorks(view?.model.label ?? '');
  say(navMsg, '');
  return true;
}

/** Whether the chosen brain has answered, and which it is. Empty takes it back. */
function brainWorks(label: string): void {
  works = label !== '';
  const line = $('brain-ok');
  line.hidden = !works;
  line.textContent = works ? `${label} answered. That’s all it needs.` : '';
  paint();
}

/** Takes the new settings. */
function accept(v: SettingsView, where: HTMLElement): boolean {
  view = v;
  if (v.model.problem) say(where, v.model.problem, 'warn');
  return !v.model.problem;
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
      brainWorks(v.model.label);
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

// A coding agent I have

function agentKind(): ModelKind {
  return (panels.agent.querySelector<HTMLInputElement>('input[name="agent"]:checked')?.value as ModelKind | undefined) ?? 'codex';
}

function renderAgentHelp(): void {
  $('agent-help').textContent = `${kindInfo(agentKind()).blurb} It gets Bungee’s tools and nothing else: it can’t read your files or run commands. It takes a few seconds to start.`;
  // The other way round, with the command ready to copy: where someone on a Claude plan finds out what does work.
  const other = otherWay(agentKind());
  const words = document.createElement('p');
  words.className = 'help';
  words.textContent = other?.words ?? '';
  $('agent-other').replaceChildren(...(other ? [words, commandBox(other.command)] : []));
}

panels.agent.addEventListener('change', () => {
  // Another agent has not answered yet.
  brainWorks('');
  say(navMsg, '');
  renderAgentHelp();
});
panels.agent.addEventListener('submit', (e) => e.preventDefault());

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

// ---- The two switches ----

/** The pane the person has open, and since when, so help shows only when it can apply. */
let opened: { pane: 'accessibility' | 'screenRecording'; at: number } | null = null;
let permTimer: ReturnType<typeof setInterval> | null = null;

function renderPermissions(p: PermissionView | null): void {
  const couldAct = canAct();
  const couldSee = canSee();
  perms = p;
  $('perm-none').hidden = p !== null;
  const ax = $('sw-ax');
  const sr = $('sw-sr');
  ax.classList.toggle('done', canAct());
  sr.classList.toggle('done', canSee());
  // One at a time: the second switch is not offered while the first is off.
  ax.classList.toggle('now', !canAct());
  sr.classList.toggle('now', canAct() && !canSee());
  $('open-ax').hidden = canAct();
  $('open-sr').hidden = !canAct() || canSee();
  $('skip-sr').hidden = !canAct() || canSee() || noPictures;
  say($('say-ax'), canAct() ? 'On. Bungee can press and type.' : opened?.pane === 'accessibility' ? 'Waiting for the switch…' : '', canAct() ? 'good' : '');
  say($('say-sr'), canSee() ? 'On.' : noPictures ? 'Left off. You can turn it on later in Settings.' : opened?.pane === 'screenRecording' ? 'Waiting for the switch…' : '', canSee() ? 'good' : '');
  if (opened && (opened.pane === 'accessibility' ? canAct() : canSee())) opened = null;
  $('perm-how').hidden = !opened;
  $('perm-stuck').hidden = !opened || Date.now() - opened.at < 12_000;
  if (step !== SWITCHES) {
    if (step === HELLO) paint();
    return;
  }
  // The switch the person just turned on hands over to the next thing by itself.
  if (!couldAct && canAct() && !canSee()) $('open-sr').focus();
  paint();
  if ((!couldAct || !couldSee) && canAct() && canSee()) next.focus();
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
  if (!permTimer) permTimer = setInterval(() => void pollPermissions(), 1000);
}
function stopPermissions(): void {
  if (permTimer) clearInterval(permTimer);
  permTimer = null;
}

function openPane(pane: 'accessibility' | 'screenRecording'): void {
  opened = { pane, at: Date.now() };
  bungee.openPermission(pane);
  renderPermissions(perms);
}
$('open-ax').addEventListener('click', () => openPane('accessibility'));
$('open-sr').addEventListener('click', () => openPane('screenRecording'));
$('skip-sr').addEventListener('click', () => {
  noPictures = true;
  opened = null;
  renderPermissions(perms);
  next.focus();
});
$('reveal').addEventListener('click', () => bungee.reveal());
$('reset-perms').addEventListener('click', () => {
  const btn = $('reset-perms') as HTMLButtonElement;
  btn.disabled = true;
  void bungee
    .resetPermissions()
    .then((r) => say(navMsg, r.message, r.ok ? '' : 'warn'))
    .catch(() => say(navMsg, 'That did not work. Remove Bungee from the list with the minus button instead.', 'warn'))
    .finally(() => (btn.disabled = false));
});

// ---- The voice ----

const speechReady = () => view?.voice.speech?.installed === true && !view.voice.speech.problem;
const micOk = () => view?.voice.microphone === 'granted' || view?.voice.microphone === 'not-needed';
let fetching = false;

function rung(id: string, state: 'done' | 'now' | 'wait'): void {
  $(id).classList.toggle('done', state === 'done');
  $(id).classList.toggle('now', state === 'now');
}

function renderVoice(): void {
  if (!view) return;
  const sp = view.voice.speech;
  const size = sp ? `${Math.round(sp.bytes / 1e6)} MB` : '';
  const loading = fetching || sp?.downloading === true;
  rung('v-model', speechReady() ? 'done' : 'now');
  rung('v-mic', !speechReady() ? 'wait' : micOk() ? 'done' : 'now');
  rung('v-try', heard ? 'done' : speechReady() && micOk() ? 'now' : 'wait');
  $('v-get').hidden = speechReady() || Boolean(sp?.problem);
  $('v-get').textContent = loading ? 'Stop' : size ? `Download (${size})` : 'Download';
  $('v-bar').hidden = !loading;
  if (!loading && !speechReady()) say($('v-model-help'), sp?.problem ?? 'A one-time download, so Bungee can understand you without the internet.', sp?.problem ? 'warn' : '');
  if (speechReady()) say($('v-model-help'), 'Here. It works without the internet.', 'good');
  $('v-allow').hidden = !speechReady() || micOk();
  $('v-allow').textContent = view.voice.microphone === 'denied' ? 'Open the microphone settings' : 'Allow';
  say($('v-mic-help'), micOk() ? 'Allowed. It is on only while you hold the key.' : view.voice.microphone === 'denied' ? 'It was turned down before. Turn Bungee on in the list that opens.' : 'It is on only while you hold the key.', micOk() ? 'good' : '');
  $('v-skip').hidden = heard || noVoice;
  if (step === VOICE) paint();
}

$('v-get').addEventListener('click', () => {
  if (fetching || view?.voice.speech?.downloading) return bungee.speechCancel();
  fetching = true;
  setSpeechBar(0);
  say($('v-model-help'), 'Starting the download…');
  renderVoice();
  void bungee
    .speechDownload()
    .then((r) => {
      fetching = false;
      renderVoice();
      if (!r.ok) say($('v-model-help'), r.message, 'warn');
    })
    .catch((err: unknown) => {
      fetching = false;
      renderVoice();
      say($('v-model-help'), plain(err), 'bad');
    });
});
function setSpeechBar(fraction: number): void {
  const pct = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
  $('v-bar').setAttribute('aria-valuenow', String(pct));
  ($('v-bar').firstElementChild as HTMLElement).style.width = `${pct}%`;
}
bungee.onSpeechProgress((p) => {
  if (step !== VOICE) return;
  setSpeechBar(p.fraction);
  if (fetching) say($('v-model-help'), p.fraction < 1 ? `Downloading… ${Math.round(p.fraction * 100)}%. You can leave this open and do something else.` : 'Checking it…');
});
$('v-allow').addEventListener('click', () => {
  void bungee.microphone().then((v) => {
    view = v;
    renderVoice();
  }).catch((err: unknown) => say(navMsg, plain(err), 'bad'));
});
bungee.onHeard((text) => {
  heard = true;
  noVoice = false;
  say($('v-heard'), `It heard “${text}”.`, 'good');
  renderVoice();
  next.focus();
});
$('v-skip').addEventListener('click', () => {
  noVoice = true;
  if (fetching) bungee.speechCancel();
  renderVoice();
  next.focus();
});

// ---- Practice ----

/** The job that is running, by its name here. Only its own ending ticks it off. */
let running: Practice | null = null;
let answered: boolean | null = null;
const jobEl = (j: Practice) => document.querySelector<HTMLElement>(`.job[data-job="${j}"]`)!;
const jobSay = (j: Practice, text: string, tone: Tone = '') => say(jobEl(j).querySelector<HTMLElement>('.job-say')!, text, tone);

function renderJobs(): void {
  const now = JOBS.find((j) => !practised.has(j)) ?? null;
  // Snap back takes back the newest job, so until then the form has to stay the newest.
  const again = (j: Practice) => practised.has(j) && j !== 'back' && !(now === 'back' && j === 'press');
  for (const j of JOBS) {
    const el = jobEl(j);
    const done = practised.has(j);
    el.classList.toggle('done', done);
    el.classList.toggle('now', j === now || j === running);
    const b = el.querySelector<HTMLButtonElement>('button')!;
    // One at a time, in order. A job that is done can be done again, except that there is nothing left to take back.
    b.disabled = running !== null || !(j === now || again(j));
    b.classList.toggle('primary', j === now);
  }
  if (step === PRACTISE) paint();
}

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-do]')) {
  b.addEventListener('click', () => void doJob(b.dataset.do as Practice));
}

async function doJob(j: Practice): Promise<void> {
  if (running) return;
  running = j;
  answered = null;
  jobSay(j, j === 'back' ? 'Putting everything back…' : 'Opening the practice app…');
  renderJobs();
  try {
    const r = await bungee.practice(j);
    // The task's own events tell how it went. This only hears that it could not start.
    if (!r.ok) finishJob(j, false, r.message);
  } catch (err) {
    finishJob(j, false, plain(err));
  }
}

function finishJob(j: Practice, ok: boolean, text: string): void {
  if (running !== j) return;
  running = null;
  if (ok) practised.add(j);
  jobSay(j, ok ? text : `${text} Press the button to try again.`, ok ? 'good' : 'warn');
  renderJobs();
  if (step !== PRACTISE) return;
  const then = JOBS.find((x) => !practised.has(x));
  (then ? jobEl(then).querySelector<HTMLButtonElement>('button')! : next).focus();
}

bungee.onTask((t) => {
  if (!running) return;
  const j = running;
  if (t.type === 'start') jobSay(j, j === 'ask' ? 'Watch for Bungee’s question, then press N.' : 'Bungee is on it…');
  else if (t.type === 'doing' && j !== 'ask') jobSay(j, t.text);
  else if (t.type === 'answered') answered = t.yes;
  else if (t.type === 'snapped' && j === 'back') finishJob(j, t.ok, t.ok ? 'All back to how it was.' : t.text);
  else if (t.type === 'end' && j === 'ask') finishJob(j, answered === false || t.ok, answered === false ? 'You said no, so nothing was sent.' : t.ok ? 'You said yes, so it was pressed. N would have stopped it.' : t.text);
  else if (t.type === 'end' && j !== 'back') finishJob(j, t.ok, t.ok ? (j === 'press' ? 'Done, at once.' : 'Done. Look at the form.') : t.text);
});

// ---- Ready ----

function renderReady(): void {
  if (!view) return;
  $('k-talk').hidden = noVoice && !heard;
  for (const r of document.querySelectorAll<HTMLInputElement>('input[name="mode"]')) r.checked = r.value === (view.mode === 'drive' ? 'drive' : 'background');
}
for (const r of document.querySelectorAll<HTMLInputElement>('input[name="mode"]')) {
  r.addEventListener('change', () => void bungee.setMode(r.value as ModeName).then((v) => (view = v)).catch((err: unknown) => say(navMsg, plain(err), 'bad')));
}

function renderKeys(v: SettingsView): void {
  for (const k of document.querySelectorAll('.shortcut-copy')) k.textContent = v.shortcut;
  for (const k of document.querySelectorAll('.talk-key')) k.textContent = v.voice.talkKey;
}

// ---- Start ----

bungee.onChanged((v) => {
  view = v;
  renderKeys(v);
  if (brain === 'key') renderKeyHelp();
  if (step === VOICE) renderVoice();
  if (v.permissions) renderPermissions(v.permissions as PermissionView);
});

if (/Mac/.test(navigator.userAgent)) document.body.classList.add('mac');
void Promise.all([bungee.get(), bungee.state()]).then(([v, g]) => {
  view = v;
  guide = g;
  renderKeys(v);
  document.body.classList.toggle('only-switches', g.for === 'switches');
  if (g.for === 'switches') {
    $('h1').textContent = 'Bungee needs its switches again';
    $('perm-lead').textContent = 'This is a new version of Bungee, and your Mac asks again for each one. Everything else is still set up.';
  }
  renderPermissions(v.permissions as PermissionView | null);
  if (g.for === 'switches') show(SWITCHES);
  else {
    // The ticks on the first page are live while it is open.
    show(HELLO);
    startPermissions();
  }
});
