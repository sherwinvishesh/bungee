// Settings: choose the model, keep its key, see what leaves this computer, and set how Bungee acts.
// A key typed here goes to the main process once and is never shown again, only its state.

import { achieved } from '../../shared/measured';
import { showWords } from '../shared/words';
import { prettyShortcut, shortcutFromKeys, shortcutProblem } from '../../shared/shortcut';
import { kindInfo, typedUrl, type AgentsAnswer, type AgentView, type DiagnosticsView, type ExcludedAnswer, type FolderAnswer, type KeyCheck, type KindInfo, type ModelChoice, type ModelKind, type ProbeView, type SettingsView } from '../../shared/models';

interface Bridge {
  agents(): Promise<AgentsAnswer>;
  connectAgent(agent: string, on: boolean): Promise<AgentsAnswer>;
  get(): Promise<SettingsView>;
  setModel(choice: ModelChoice): Promise<SettingsView>;
  setKey(kind: string, key: string, session: boolean): Promise<{ ok: boolean; message: string; view: SettingsView }>;
  clearKey(kind: string): Promise<SettingsView>;
  setKeyLock(on: boolean): Promise<{ ok: boolean; message: string; view: SettingsView }>;
  test(): Promise<ProbeView>;
  check(): Promise<KeyCheck>;
  localModels(baseUrl: string): Promise<{ name: string; bytes: number }[]>;
  setBehaviour(b: { mode?: string; level?: string; screenshots?: string }): Promise<SettingsView>;
  openPermission(pane: 'accessibility' | 'screenRecording'): void;
  resetPermissions(): Promise<{ ok: boolean; message: string }>;
  openPlayground(): void;
  /** Opens the window that saves a write-up of the last task. */
  report(): void;
  addFolder(): Promise<FolderAnswer>;
  removeFolder(path: string): Promise<SettingsView>;
  setStorage(s: { days: number; gb: number }): Promise<SettingsView>;
  excludeApp(name: string): Promise<ExcludedAnswer>;
  includeApp(name: string): Promise<ExcludedAnswer>;
  setCostCap(usd: number): Promise<SettingsView>;
  diagnostics(): Promise<DiagnosticsView>;
  setVoice(v: { talk?: boolean; afterSpeaking?: string; spokenReplies?: boolean }): Promise<SettingsView>;
  speechDownload(): Promise<{ ok: boolean; message: string }>;
  speechCancel(): void;
  speechRemove(): Promise<SettingsView>;
  openMicrophone(): void;
  setShortcut(keys: string | null): Promise<{ ok: boolean; message: string; view: SettingsView }>;
  pauseShortcut(paused: boolean): void;
  onSpeechProgress(cb: (p: { doneBytes: number; totalBytes: number; fraction: number }) => void): void;
  onChanged(cb: (v: SettingsView) => void): void;
}

const bungee = (window as unknown as { bungee: Bridge }).bungee;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const kindsEl = $('kinds');
const modelName = $<HTMLInputElement>('model-name');
const modelList = $<HTMLDataListElement>('model-list');
const modelHelp = $('model-help');
const modelMeasured = $('model-measured');
const urlField = $('url-field');
const baseUrl = $<HTMLInputElement>('base-url');
const urlHelp = $('url-help');
const keyField = $('key-field');
const keyInput = $<HTMLInputElement>('key');
const keySave = $<HTMLButtonElement>('key-save');
const keySession = $<HTMLButtonElement>('key-session');
const keyChip = $('key-chip');
const keyClear = $<HTMLButtonElement>('key-clear');
const keyHelp = $('key-help');
const configMsg = $('config-msg');
const apply = $<HTMLButtonElement>('apply');
const testBtn = $<HTMLButtonElement>('test');
const probe = $('probe');
const probeChip = $('probe-chip');
const probeMsg = $('probe-msg');
const probeGrid = $('probe-grid');
const probeNotes = $('probe-notes');
const inUse = $('in-use');
const inUseText = $('in-use-text');

const DEFAULT_URL: Partial<Record<ModelKind, string>> = { ollama: 'http://127.0.0.1:11434' };
const WHERE: Record<ModelKind, string> = {
  ollama: 'On this computer',
  openai: 'Cloud',
  anthropic: 'Cloud',
  gemini: 'Cloud',
  'openai-compatible': 'Your server',
  codex: 'Your agent',
  'claude-code': 'Your agent',
  antigravity: 'Your agent',
};

let view: SettingsView | null = null;
/** The provider being looked at, which may not be the one in use yet. */
let draft: ModelKind = 'ollama';
/** What was typed per provider, so moving between cards keeps it. */
const typed: Partial<Record<ModelKind, { model: string; url: string }>> = {};
let installed: string[] = [];

function say(text: string, tone: '' | 'good' | 'bad' | 'warn' = ''): void {
  showWords(configMsg, text);
  configMsg.className = `msg ${tone}`;
}

// ---------------------------------------------------------------------------
// Provider cards

const GROUPS: [string, ModelKind[]][] = [
  ['Runs on your own machines', ['ollama', 'openai-compatible']],
  ['Cloud, with your API key', ['openai', 'anthropic', 'gemini']],
  ['A coding agent you have', ['codex', 'claude-code', 'antigravity']],
];

function renderKinds(): void {
  kindsEl.replaceChildren();
  for (const [title, members] of GROUPS) {
    kindsEl.append(el('div', 'kind-group tag', title));
    for (const kind of members) kindsEl.append(kindCard(kindInfo(kind)));
  }
}

function kindCard(k: KindInfo): HTMLButtonElement {
  const b = el('button', `kind ${k.needsKey || k.agent ? 'cloud' : 'local'}`);
  b.type = 'button';
  b.setAttribute('role', 'radio');
  b.setAttribute('aria-checked', String(k.kind === draft));
  b.tabIndex = k.kind === draft ? 0 : -1;
  b.dataset.kind = k.kind;
  b.append(el('span', 'kind-name', k.label), el('span', 'kind-blurb', k.blurb));
  const meta = el('span', 'kind-meta');
  if (!k.needsKey) meta.append(el('span', `chip${k.kind === 'ollama' ? ' good' : ''}`, WHERE[k.kind]));
  if (view?.choice.kind === k.kind) meta.append(el('span', 'chip on', 'In use'));
  const ks = view?.keys[k.kind];
  if (k.needsKey) meta.append(el('span', ks?.saved ? 'chip' : 'chip warn', !ks?.saved ? 'Needs a key' : ks.where === 'session' ? 'Key until quit' : 'Key saved'));
  b.append(meta);
  b.addEventListener('click', () => pick(k.kind, true));
  return b;
}

kindsEl.addEventListener('keydown', (e) => {
  const order = GROUPS.flatMap(([, m]) => m);
  const i = order.indexOf(draft);
  const next = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? i - 1 : null;
  if (next === null) return;
  e.preventDefault();
  pick(order[(next + order.length) % order.length] ?? draft, true);
  (kindsEl.querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus();
});

function remember(): void {
  typed[draft] = { model: modelName.value.trim(), url: baseUrl.value.trim() };
}

function pick(kind: ModelKind, user: boolean): void {
  if (user) remember();
  draft = kind;
  const info = kindInfo(kind);
  const inUseHere = view?.choice.kind === kind;
  const t = typed[kind];
  modelName.value = t?.model ?? (inUseHere ? view!.choice.model : info.defaultModel);
  baseUrl.value = t?.url ?? (inUseHere ? (view!.choice.baseUrl ?? '') : '');
  if (user) say('');
  renderKinds();
  renderConfig(info);
  if (kind === 'ollama') void loadInstalled();
}

// ---------------------------------------------------------------------------
// The form for the chosen provider

modelName.addEventListener('input', () => renderAchieved(kindInfo(draft)));

/** What the model in the box did in Bungee's own tests, as it is typed or chosen. */
function renderAchieved(info: KindInfo): void {
  modelMeasured.textContent = achieved(info.kind, modelName.value.trim() || info.defaultModel);
  modelMeasured.hidden = !modelMeasured.textContent;
}

function renderConfig(info: KindInfo): void {
  urlField.hidden = !info.takesUrl;
  baseUrl.placeholder = DEFAULT_URL[info.kind] ?? 'http://127.0.0.1:1234/v1';
  urlHelp.textContent =
    info.kind === 'ollama'
      ? 'Leave empty to use Ollama on this computer.'
      : 'The address of a server that speaks the OpenAI Chat Completions format. Use http only on this computer or your own network.';

  modelName.placeholder = info.agent ? 'Leave empty for the model it uses itself' : info.defaultModel || 'The model name your server uses';
  const names = new Set<string>([...info.suggestions, ...(info.kind === 'ollama' ? installed : [])]);
  modelList.replaceChildren(...[...names].map((n) => Object.assign(el('option'), { value: n })));
  modelHelp.textContent =
    info.kind === 'ollama'
      ? installed.length
        ? `Installed here: ${installed.slice(0, 6).join(', ')}${installed.length > 6 ? '…' : ''}. A model that can see images works best.`
        : 'Install a model with Ollama first, for example: ollama pull qwen3-vl:2b-instruct'
      : info.agent
        ? `Bungee starts ${info.label} for each job, with Bungee’s tools and nothing else: it can’t read your files or run commands. It is slower to start than a model.`
      : info.suggestions.length
        ? `Suggested: ${info.suggestions.join(', ')}.`
        : '';
  renderAchieved(info);

  const usesKey = info.needsKey || info.kind === 'openai-compatible';
  keyField.hidden = !usesKey;
  if (usesKey) renderKey(info);
  apply.textContent = view?.choice.kind === info.kind ? 'Save changes' : `Use ${info.label}`;
}

const LOCK: readonly (readonly [string, string, string])[] = [
  ['off', 'Off', 'Saved keys stay in Bungee’s own folder, readable only by your account. Nothing asks for a password.'],
  ['on', 'On', 'Saved keys are encrypted with your system’s keychain. macOS may ask for your login password after Bungee updates.'],
];

function renderKey(info: KindInfo): void {
  const ks = view?.keys[info.kind];
  const locked = view?.lockKeys === true;
  // Only a locked key needs a secret store; without one, the key can be kept until Bungee quits.
  const canSave = !locked || view?.secureStorage !== false;
  keyInput.value = '';
  keyInput.placeholder = ks?.saved ? 'Paste a new key to replace the saved one' : info.needsKey ? 'Paste your key' : 'Only if your server asks for one';
  keySave.hidden = !canSave;
  keySession.hidden = canSave;
  keyClear.hidden = !ks?.saved || ks.where === 'environment';
  keyChip.className = `chip ${ks?.saved ? 'good' : info.needsKey ? 'warn' : ''}`;
  keyChip.textContent = !ks?.saved
    ? 'No key saved'
    : ks.where === 'keychain'
      ? 'Saved, locked by the keychain'
      : ks.where === 'file'
        ? 'Saved on this computer'
        : ks.where === 'session'
          ? 'Kept until Bungee quits'
          : 'From the environment (development)';
  keyHelp.textContent = canSave ? 'The key is never shown again, and only goes to the provider you choose.' : 'This computer has no secret store to lock the key with. Turn the lock off to save it, or keep it until Bungee quits.';
  segment($('lock-seg'), $('lock-help'), LOCK, locked ? 'on' : 'off', (x) => void setLock(x === 'on'));
}

async function setLock(on: boolean): Promise<void> {
  if (on === (view?.lockKeys === true)) return;
  const r = await bungee.setKeyLock(on);
  render(r.view);
  say(r.message, r.ok ? 'good' : 'bad');
  ($('lock-seg').querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus();
}

async function loadInstalled(): Promise<void> {
  try {
    const list = await bungee.localModels(baseUrl.value.trim());
    installed = list.map((m) => m.name);
  } catch {
    installed = [];
  }
  if (draft === 'ollama') renderConfig(kindInfo('ollama'));
}

async function saveKey(session: boolean): Promise<boolean> {
  const key = keyInput.value;
  if (!key.trim()) return true;
  keyInput.value = '';
  const r = await bungee.setKey(draft, key, session);
  render(r.view);
  if (!r.ok) {
    say(r.message, 'bad');
    if (/until Bungee quits/i.test(r.message)) {
      keySession.hidden = false;
    }
    return false;
  }
  say(r.message, 'good');
  // Only the model in use can be checked; a key for another provider is checked once it is chosen.
  if (r.view.choice.kind === draft && !r.view.model.problem) {
    const c = await bungee.check();
    if (!c.ok) {
      say(c.message, 'bad');
      return false;
    }
    if (c.checked) say(`${r.message} It works.`, 'good');
    else say(`${r.message} It couldn’t be checked just now: ${c.message} It’s tried again with the first task.`, 'warn');
  }
  return true;
}

keySave.addEventListener('click', () => void saveKey(false));
keySession.addEventListener('click', () => void saveKey(true));
keyInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    void saveKey(view?.lockKeys === true && view.secureStorage === false);
  }
});
keyClear.addEventListener('click', async () => {
  render(await bungee.clearKey(draft));
  say('Key removed.', 'good');
});
baseUrl.addEventListener('change', () => {
  if (draft === 'ollama') void loadInstalled();
});

apply.addEventListener('click', async () => {
  const info = kindInfo(draft);
  const model = modelName.value.trim() || info.defaultModel;
  if (!model && !info.agent) {
    say('Type the name of the model to use.', 'bad');
    modelName.focus();
    return;
  }
  if (draft === 'openai-compatible' && !baseUrl.value.trim()) {
    say('Type your server’s address.', 'bad');
    baseUrl.focus();
    return;
  }
  apply.disabled = true;
  try {
    if (keyInput.value.trim() && !(await saveKey(view?.lockKeys === true && view.secureStorage === false))) return;
    const choice: ModelChoice = { kind: draft, model };
    if (info.takesUrl && baseUrl.value.trim()) choice.baseUrl = baseUrl.value = typedUrl(baseUrl.value);
    const v = await bungee.setModel(choice);
    delete typed[draft];
    render(v);
    if (v.model.problem) say(v.model.problem, 'warn');
    else say(`Bungee now uses ${v.model.label}. Test it to check it works.`, 'good');
  } catch (err) {
    say(plain(err), 'bad');
  } finally {
    apply.disabled = false;
  }
});

testBtn.addEventListener('click', async () => {
  testBtn.disabled = true;
  testBtn.textContent = 'Testing…';
  probe.hidden = false;
  probeChip.className = 'chip on';
  probeChip.textContent = 'Running';
  probeMsg.textContent = `Asking ${view?.model.label ?? 'the model'} a few short questions. This can take up to a minute for a model on this computer.`;
  probeGrid.replaceChildren(el('div', 'busy-line'));
  probeNotes.replaceChildren();
  try {
    showProbe(await bungee.test());
  } catch (err) {
    showProbe({ ok: false, message: plain(err) });
  } finally {
    testBtn.disabled = false;
    testBtn.textContent = 'Test the model in use';
  }
});

function showProbe(p: ProbeView): void {
  probeChip.className = `chip ${p.ok ? 'good' : 'bad'}`;
  probeChip.textContent = p.ok ? 'Works' : 'Problem';
  probeMsg.textContent = p.message;
  const yn = (v: boolean | 'unknown' | undefined) => (v === true ? ['Yes', 'yes'] : v === false ? ['No', 'no'] : ['Unknown', '']);
  const cells: [string, string, string][] = [];
  if (p.vision !== undefined) cells.push(['Reads images', ...yn(p.vision)] as [string, string, string]);
  if (p.tools !== undefined) cells.push(['Uses tools', ...yn(p.tools)] as [string, string, string]);
  if (p.structuredOutput !== undefined) cells.push(['Reply format', p.structuredOutput === 'none' ? 'Loose' : 'Exact', p.structuredOutput === 'none' ? 'no' : 'yes']);
  if (p.firstTokenMs != null) cells.push(['First word', `${Math.round(p.firstTokenMs)} ms`, '']);
  if (p.tokensPerSecond != null) cells.push(['Speed', `${Math.round(p.tokensPerSecond)} tok/s`, '']);
  if (p.contextWindow != null) cells.push(['Context', `${Math.round(p.contextWindow / 1024)}k tokens`, '']);
  probeGrid.replaceChildren(
    ...cells.map(([k, v, c]) => {
      const d = el('div');
      d.append(el('dt', '', k), el('dd', c, v));
      return d;
    }),
  );
  probeGrid.hidden = cells.length === 0;
  probeNotes.replaceChildren(...(p.notes ?? []).map((n) => el('li', '', n)));
}

function plain(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err);
  // Electron prefixes errors that cross from the main process; people don't need that part.
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

// ---------------------------------------------------------------------------
// What leaves this computer

/** Why pictures of the screen do or don't leave, in one line. */
function shotsWhy(v: SettingsView): string {
  if (v.screenshots === 'never') return 'Turned off below';
  if (v.permissions?.screenRecording !== 'granted') return 'Not without Screen Recording permission';
  if (!v.model.receives.screenshots) return v.model.where === 'none' ? 'A picture of the window' : 'This model reads text only, or has not been tested yet';
  return 'A picture of the window, only when its list of controls is too thin to work from';
}

function renderLeaves(v: SettingsView): void {
  const body = $('leaves');
  const m = v.model;
  const dest = (sent: boolean): HTMLElement => {
    const d = el('span', 'dest');
    if (!sent) {
      d.append(el('span', 'chip good', 'Not sent'));
      return d;
    }
    if (m.where === 'this-computer') d.append(el('span', 'chip good', 'Stays on this computer'));
    else if (m.where === 'local-network') d.append(el('span', 'chip', 'Your server'));
    else if (m.where === 'cloud') d.append(el('span', 'chip on', 'Sent to the cloud'));
    else d.append(el('span', 'chip warn', 'No model yet'));
    if (m.endpoint) d.append(el('span', 'ep', m.endpoint));
    return d;
  };
  const row = (what: string, sub: string, sent: boolean) => {
    const tr = el('tr');
    const a = el('td', '', what);
    a.append(el('span', 'sub', sub));
    const b = el('td');
    b.append(dest(sent));
    tr.append(a, b);
    return tr;
  };
  body.replaceChildren(
    row('Text', 'What you ask, and the names and text of what is on the screen', m.receives.text || m.where === 'none'),
    row('Screenshots', shotsWhy(v), m.receives.screenshots),
    row(
      'Your voice',
      v.voice.talk
        ? 'Turned into text on this computer while you hold the talk key. The recording is never saved or sent; the words are treated like typed text.'
        : 'Push-to-talk is off, so the microphone is never used',
      false,
    ),
  );
}

// ---------------------------------------------------------------------------
// Voice

const TALK = [
  ['on', 'On', 'Hold the talk key in the bar, or its microphone button, and speak. The microphone is on only while you hold it.'],
  ['off', 'Off', 'Bungee never turns on the microphone. The bar shows no microphone button.'],
] as const;
const AFTER = [
  ['run', 'Run it', 'What you say starts at once, as if you had pressed Enter. If Bungee isn’t sure and its best guess would snap back or undo, it puts the words in the bar for you to check instead.'],
  ['fill', 'Put it in the bar', 'The words appear in the bar so you can check or change them, then press Enter.'],
] as const;
const REPLIES = [
  ['off', 'Off', 'Results are shown in the bar.'],
  ['on', 'On', 'When a task ends, the system’s own voice reads the result aloud as well. Only voices on this computer are used. It also reads each approval prompt aloud, with the keys that answer it.'],
] as const;

const smChip = $('sm-chip');
const smLabel = $('sm-label');
const smAbout = $('sm-about');
const smBar = $('sm-bar');
const smMsg = $('sm-msg');
const smGet = $<HTMLButtonElement>('sm-get');
const smStop = $<HTMLButtonElement>('sm-stop');
const smRemove = $<HTMLButtonElement>('sm-remove');
const smCredit = $('sm-credit');
let fetching = false;

const mb = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

function smSay(text: string, tone: '' | 'good' | 'bad' | 'warn' = ''): void {
  smMsg.textContent = text;
  smMsg.className = `msg${tone ? ` ${tone}` : ''}`;
}

function showProgress(fraction: number, done: number, total: number): void {
  smBar.hidden = false;
  const pct = Math.round(fraction * 100);
  smBar.setAttribute('aria-valuenow', String(pct));
  (smBar.firstElementChild as HTMLElement).style.width = `${pct}%`;
  smSay(`Downloading: ${mb(done)} of ${mb(total)}`);
}

async function setVoice(v: { talk?: boolean; afterSpeaking?: string; spokenReplies?: boolean }, host: HTMLElement): Promise<void> {
  render(await bungee.setVoice(v));
  (host.querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus();
}

function renderVoice(v: SettingsView): void {
  const vo = v.voice;
  $('talk-key').textContent = vo.talkKey;
  $('who-hears').textContent = vo.whoHears;
  segment($('talk-seg'), $('talk-help'), TALK, vo.talk ? 'on' : 'off', (x) => void setVoice({ talk: x === 'on' }, $('talk-seg')));
  segment($('after-seg'), $('after-help'), AFTER, vo.afterSpeaking, (x) => void setVoice({ afterSpeaking: x }, $('after-seg')));
  segment($('replies-seg'), $('replies-help'), REPLIES, vo.spokenReplies ? 'on' : 'off', (x) => void setVoice({ spokenReplies: x === 'on' }, $('replies-seg')));
  const sp = vo.speech;
  if (!sp) {
    smChip.className = 'chip';
    smChip.textContent = 'Checking';
    smAbout.textContent = 'Bungee’s engine is starting.';
    smGet.hidden = smStop.hidden = smRemove.hidden = true;
    return;
  }
  smLabel.textContent = sp.label;
  smCredit.textContent = `${sp.credit} ${sp.page}`;
  const downloading = sp.downloading || fetching;
  if (sp.problem) {
    smChip.className = 'chip warn';
    smChip.textContent = 'Not available';
    smAbout.textContent = sp.problem;
  } else if (sp.installed) {
    smChip.className = 'chip good';
    smChip.textContent = 'On this computer';
    smAbout.textContent = `${mb(sp.bytes)}. Turns speech into text here, with no network.`;
  } else if (downloading) {
    smChip.className = 'chip on';
    smChip.textContent = 'Downloading';
    smAbout.textContent = `${mb(sp.bytes)}, once. Turns speech into text on this computer.`;
  } else {
    smChip.className = 'chip';
    smChip.textContent = 'Not downloaded';
    smAbout.textContent =
      sp.presentBytes > 0
        ? `${mb(sp.presentBytes)} of ${mb(sp.bytes)} arrived before the download stopped. Downloading again picks up from there.`
        : `Push-to-talk needs this model: ${mb(sp.bytes)}, downloaded once. After that, speech becomes text on this computer with no network.`;
  }
  smGet.hidden = Boolean(sp.problem) || sp.installed || downloading;
  smGet.textContent = sp.presentBytes > 0 ? 'Carry on downloading' : `Download (${mb(sp.bytes)})`;
  smStop.hidden = !downloading;
  smRemove.hidden = !sp.installed || downloading;
  if (!downloading) smBar.hidden = true;
}

smGet.addEventListener('click', () => {
  if (fetching) return;
  fetching = true;
  smSay('Starting the download…');
  if (view) renderVoice(view);
  void bungee
    .speechDownload()
    .then(
      (r) => smSay(r.message, r.ok ? 'good' : 'warn'),
      (e: unknown) => smSay(plain(e), 'bad'),
    )
    .finally(() => {
      fetching = false;
      smBar.hidden = true;
      void bungee.get().then(render);
    });
});
smStop.addEventListener('click', () => bungee.speechCancel());
smRemove.addEventListener('click', () => {
  smRemove.disabled = true;
  void bungee
    .speechRemove()
    .then(
      (v) => {
        render(v);
        smSay('Removed. Push-to-talk needs the model again before it can hear you.');
      },
      (e: unknown) => smSay(plain(e), 'bad'),
    )
    .finally(() => (smRemove.disabled = false));
});
bungee.onSpeechProgress((p) => showProgress(p.fraction, p.doneBytes, p.totalBytes));
$('open-mic').addEventListener('click', () => bungee.openMicrophone());

// ---------------------------------------------------------------------------
// Behaviour, permissions and about

const MODES = [
  ['background', 'Background', 'Works inside the app without moving your pointer or switching apps, where the system allows it.'],
  ['drive', 'Drive', 'Uses the real pointer and keyboard. Move the mouse or press a key to pause it.'],
  ['preview', 'Preview', 'Shows what it would do on the screen and does nothing.'],
] as const;
const SHOTS = [
  ['when-needed', 'When needed', 'Bungee works from the list of controls. It adds a picture of the window only when that list is too thin, and only for a model that can see. Password fields are painted over; excluded apps, private windows and a focused password field are never captured.'],
  ['never', 'Never', 'Only text leaves this computer. Apps that don’t describe their contents may be harder for Bungee to use.'],
] as const;
const LEVELS = [
  ['every-step', 'Ask every step', 'Every action that changes something waits for your yes.'],
  ['smart', 'Smart', 'Asks before sending, paying, deleting, signing in and anything else that looks risky. The rest runs and can be snapped back.'],
  ['free-run', 'Free run', 'Asks only for the things it always asks about, such as sending, paying, deleting for good and signing in. Those can’t be turned off.'],
] as const;

function segment(host: HTMLElement, help: HTMLElement, items: readonly (readonly [string, string, string])[], current: string, onPick: (v: string) => void): void {
  host.setAttribute('role', 'radiogroup');
  host.replaceChildren(
    ...items.map(([value, label, about]) => {
      const b = el('button', '', label);
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(value === current));
      b.tabIndex = value === current ? 0 : -1;
      b.title = about;
      b.addEventListener('click', () => onPick(value));
      b.addEventListener('keydown', (e) => {
        const i = items.findIndex((x) => x[0] === current);
        const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        const to = items[(i + d + items.length) % items.length];
        if (to) onPick(to[0]);
      });
      return b;
    }),
  );
  help.textContent = items.find((x) => x[0] === current)?.[2] ?? '';
}

async function behaviour(b: { mode?: string; level?: string; screenshots?: string }): Promise<void> {
  render(await bungee.setBehaviour(b));
  const host = b.mode ? $('modes') : b.level ? $('levels') : $('shots');
  (host.querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus();
}

function permChip(id: string, state: string | undefined): void {
  const c = $(id);
  c.className = `chip ${state === 'granted' ? 'good' : state === 'denied' ? 'bad' : ''}`;
  c.textContent = state === 'granted' ? 'On' : state === 'denied' ? 'Off' : 'Unknown';
}

$('open-ax').addEventListener('click', () => bungee.openPermission('accessibility'));
$('open-sr').addEventListener('click', () => bungee.openPermission('screenRecording'));
$('reset-perms').addEventListener('click', () => {
  const btn = $('reset-perms') as HTMLButtonElement;
  const msg = $('perm-msg');
  btn.disabled = true;
  void bungee
    .resetPermissions()
    .then((r) => {
      msg.textContent = r.message;
      msg.className = `msg ${r.ok ? '' : 'warn'}`.trim();
    })
    .catch(() => {
      msg.textContent = 'Could not reset. Remove Bungee from the list with the minus button instead.';
      msg.className = 'msg warn';
    })
    .finally(() => (btn.disabled = false));
});
$('playground').addEventListener('click', () => bungee.openPlayground());
$('report-run').addEventListener('click', () => bungee.report());

// ---------------------------------------------------------------------------
// Diagnostics: the same checks as `bungee doctor`, each with its fix.

const SIGN: Record<string, string> = { ok: '✓', warn: '!', bad: '✗', skip: '–' };
const STATE_WORD: Record<string, string> = { ok: 'Fine', warn: 'Look at this', bad: 'Problem', skip: 'Not checked' };
const runChecks = $<HTMLButtonElement>('run-checks');
const checksSummary = $('checks-summary');
const checksEl = $('checks');

function renderChecks(d: DiagnosticsView): void {
  checksEl.replaceChildren(
    ...d.checks.map((c) => {
      const li = el('li', `check ${c.state}`);
      const sign = el('span', 'sign', SIGN[c.state] ?? '?');
      sign.setAttribute('aria-hidden', 'true');
      const body = el('div', 'check-body');
      const head = el('p', 'check-head');
      head.append(el('strong', undefined, c.title), el('span', 'sr-only', ` (${STATE_WORD[c.state] ?? c.state})`));
      body.append(head, el('p', 'help', c.detail));
      if (c.fix) {
        const fix = el('p', 'fix');
        fix.append(el('span', 'tag', 'Fix'), el('code', undefined, c.fix));
        body.append(fix);
      }
      li.append(sign, body);
      return li;
    }),
  );
  const bad = d.checks.filter((c) => c.state === 'bad').length;
  const warn = d.checks.filter((c) => c.state === 'warn').length;
  checksSummary.className = `msg ${bad ? 'bad' : warn ? 'warn' : ''}`;
  checksSummary.textContent =
    bad || warn
      ? [bad ? `${bad} problem${bad === 1 ? '' : 's'} to fix` : '', warn ? `${warn} to look at` : ''].filter(Boolean).join(', ') + '.'
      : 'Everything looks right.';
}

runChecks.addEventListener('click', async () => {
  runChecks.disabled = true;
  checksSummary.className = 'msg';
  checksSummary.textContent = 'Checking…';
  try {
    renderChecks(await bungee.diagnostics());
  } catch {
    checksSummary.className = 'msg bad';
    checksSummary.textContent = 'The checks could not run. Try bungee doctor in a terminal.';
  } finally {
    runChecks.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Files: the folders the file tools may touch, and how much snap back keeps.

const filesMsg = $('files-msg');
const vaultDays = $<HTMLInputElement>('vault-days');
const vaultGb = $<HTMLInputElement>('vault-gb');

function renderFiles(v: SettingsView): void {
  const list = $('folders');
  list.replaceChildren(
    ...v.fileFolders.map((f) => {
      const li = el('li');
      const name = el('span', 'mono path', f);
      const rm = el('button', 'btn', 'Remove');
      rm.type = 'button';
      rm.setAttribute('aria-label', `Remove ${f}`);
      rm.addEventListener('click', async () => {
        render(await bungee.removeFolder(f));
        filesMsg.textContent = '';
        $('add-folder').focus();
      });
      li.append(name, rm);
      return li;
    }),
  );
  const none = 'No folders yet, so the file tools are off.';
  if (!v.fileFolders.length && !filesMsg.textContent) {
    filesMsg.className = 'msg';
    filesMsg.textContent = none;
  } else if (v.fileFolders.length && filesMsg.textContent === none) filesMsg.textContent = '';
  if (!v.binAvailable) {
    filesMsg.className = 'msg warn';
    filesMsg.textContent = 'Moving to the bin is not available on this system yet. Listing, renaming, moving and copying still work.';
  }
  if (document.activeElement !== vaultDays) vaultDays.value = String(v.vaultDays);
  if (document.activeElement !== vaultGb) vaultGb.value = String(v.vaultGb);
}

$('add-folder').addEventListener('click', async () => {
  const r = await bungee.addFolder();
  filesMsg.className = `msg ${r.message ? 'bad' : ''}`;
  filesMsg.textContent = r.message ?? '';
  render(r.view);
});

async function saveStorage(): Promise<void> {
  const days = Number(vaultDays.value);
  const gb = Number(vaultGb.value);
  if (!Number.isFinite(days) || days < 1 || days > 90 || !Number.isFinite(gb) || gb < 0.1 || gb > 100) {
    filesMsg.className = 'msg bad';
    filesMsg.textContent = 'Keep copies for 1 to 90 days, using 0.1 to 100 GB.';
    return;
  }
  filesMsg.textContent = '';
  render(await bungee.setStorage({ days: Math.round(days), gb }));
}
vaultDays.addEventListener('change', () => void saveStorage());
vaultGb.addEventListener('change', () => void saveStorage());

// ---------------------------------------------------------------------------
// Apps Bungee never sees, and the spending limit.

const excludeMsg = $('exclude-msg');
const excludeInput = $<HTMLInputElement>('exclude-input');
const costCap = $<HTMLInputElement>('cost-cap');

function renderPrivacy(v: SettingsView): void {
  $('always-excluded').textContent = `Always hidden: ${v.alwaysExcluded.join(', ')}.`;
  $('excluded').replaceChildren(
    ...v.excludedApps.map((a) => {
      const li = el('li');
      const rm = el('button', 'btn', 'Remove');
      rm.type = 'button';
      rm.setAttribute('aria-label', `Stop excluding ${a}`);
      rm.addEventListener('click', async () => {
        const r = await bungee.includeApp(a);
        excludeMsg.textContent = '';
        render(r.view);
        excludeInput.focus();
      });
      li.append(el('span', 'path', a), rm);
      return li;
    }),
  );
  if (document.activeElement !== costCap) costCap.value = v.maxCostUsd.toFixed(2);
}

$('exclude-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const r = await bungee.excludeApp(excludeInput.value);
  excludeMsg.className = `msg ${r.ok ? '' : 'bad'}`;
  excludeMsg.textContent = r.message ?? '';
  if (r.ok) excludeInput.value = '';
  render(r.view);
});

costCap.addEventListener('change', async () => {
  const usd = Number(costCap.value);
  const msg = $('cost-msg');
  if (!Number.isFinite(usd) || usd < 0.05 || usd > 50) {
    msg.className = 'help bad';
    msg.textContent = 'Pick an amount from US$0.05 to US$50.';
    return;
  }
  msg.className = 'help';
  msg.textContent = 'Only paid cloud models cost anything. Models on this computer are free.';
  render(await bungee.setCostCap(Math.round(usd * 100) / 100));
});

// ---------------------------------------------------------------------------

// Shortcuts. "Change" listens for the next key press. Meanwhile the current
// shortcut is paused, so pressing it again reaches this window instead of the bar.
const scKbd = $('shortcut');
const scChange = $<HTMLButtonElement>('sc-change');
const scDefault = $<HTMLButtonElement>('sc-default');
const scMsg = $('sc-msg');
let listening = false;
let scSaving = false;
/** What the person did last, so a pushed view doesn't wipe the answer. */
let scNote: { text: string; tone: '' | 'good' | 'bad' } | null = null;

const platform = (): string => view?.platform ?? 'darwin';
const pretty = (a: string): string => prettyShortcut(a, platform());

function scSay(text: string, tone: '' | 'good' | 'bad' = ''): void {
  scNote = text ? { text, tone } : null;
  scMsg.textContent = text;
  scMsg.className = `help${tone ? ` ${tone}` : ''}`;
}

function renderShortcut(v: SettingsView): void {
  if (!listening) scKbd.textContent = v.shortcut;
  scDefault.hidden = listening || v.shortcut === v.shortcutDefault;
  scDefault.textContent = `Use ${v.shortcutDefault}`;
  // Measured: macOS accepts a second app's claim on the same keys without an error.
  $('sc-note').textContent =
    v.platform === 'darwin' ? 'Bungee refuses keys the system or most apps use. macOS doesn’t tell Bungee when another app has the same shortcut, so if the bar doesn’t open, pick another.' : 'Bungee refuses keys the system or most apps use, and says so when the system reports a shortcut as taken.';
  if (!scNote && v.shortcutProblem) {
    scMsg.textContent = v.shortcutProblem;
    scMsg.className = 'help bad';
  } else if (!scNote) scSay('');
}

function listen(on: boolean): void {
  if (listening === on) return;
  listening = on;
  scKbd.classList.toggle('listening', on);
  scChange.textContent = on ? 'Cancel' : 'Change';
  scChange.setAttribute('aria-pressed', String(on));
  if (on) scKbd.textContent = 'Press keys…';
  bungee.pauseShortcut(on);
  if (view) renderShortcut(view);
}

async function saveShortcut(keys: string | null): Promise<void> {
  if (scSaving) return;
  scSaving = true;
  try {
    const r = await bungee.setShortcut(keys);
    if (r.ok) {
      // The main process has the new shortcut working already; don't pause it again.
      listening = false;
      scKbd.classList.remove('listening');
      scChange.textContent = 'Change';
      scChange.setAttribute('aria-pressed', 'false');
      scSay(r.message, 'good');
      render(r.view);
    } else {
      scSay(r.message, 'bad');
      if (!listening) render(r.view);
    }
  } finally {
    scSaving = false;
  }
}

scChange.addEventListener('click', () => {
  if (listening) {
    listen(false);
    scSay(view ? `Kept ${view.shortcut}.` : '');
    return;
  }
  scSay(`Press the new shortcut, for example ${pretty(platform() === 'darwin' ? 'Command+Shift+B' : 'Control+Alt+B')}. Esc cancels.`);
  listen(true);
});
scDefault.addEventListener('click', () => void saveShortcut(null));

// Capture, so nothing else on the page reacts to keys while listening.
window.addEventListener(
  'keydown',
  (e) => {
    if (!listening) return;
    e.preventDefault();
    e.stopPropagation();
    if (scSaving || e.repeat) return;
    if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      listen(false);
      scSay(view ? `Kept ${view.shortcut}.` : '');
      scChange.focus();
      return;
    }
    const acc = shortcutFromKeys(e, platform());
    if (!acc) {
      // Only modifiers so far: show them as they are held.
      const held = [e.metaKey && (platform() === 'darwin' ? 'Command' : 'Super'), e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean).join('+');
      scKbd.textContent = held ? `${pretty(held)}…` : 'Press keys…';
      return;
    }
    scKbd.textContent = pretty(acc);
    const problem = shortcutProblem(acc, platform(), pretty);
    if (problem) {
      scSay(problem, 'bad');
      return;
    }
    void saveShortcut(acc);
  },
  true,
);
window.addEventListener('blur', () => {
  if (listening && !scSaving) {
    listen(false);
    scSay(view ? `Kept ${view.shortcut}.` : '');
  }
});

function render(v: SettingsView): void {
  const first = view === null;
  view = v;
  const m = v.model;
  inUse.className = `in-use chip ${m.problem ? 'problem' : m.where === 'this-computer' ? 'local' : m.where === 'none' ? '' : 'cloud'}`;
  inUseText.textContent = m.problem ? (m.problem.startsWith(m.label) ? m.problem : `${m.label}: ${m.problem}`) : `In use: ${m.label}`;
  inUse.title = inUseText.textContent;
  if (first) pick(v.choice.kind, false);
  else {
    renderKinds();
    renderConfig(kindInfo(draft));
  }
  renderLeaves(v);
  segment($('modes'), $('mode-help'), MODES, v.mode, (mode) => void behaviour({ mode }));
  segment($('levels'), $('level-help'), LEVELS, v.level, (level) => void behaviour({ level }));
  segment($('shots'), $('shots-help'), SHOTS, v.screenshots, (screenshots) => void behaviour({ screenshots }));
  renderShortcut(v);
  permChip('perm-ax', v.permissions?.accessibility);
  permChip('perm-sr', v.permissions?.screenRecording);
  // Settings is where people come back to when a switch seems stuck, so the help shows whenever one is off.
  $('perm-stuck').hidden = !v.permissions || (v.permissions.accessibility === 'granted' && v.permissions.screenRecording === 'granted');
  const mic = v.voice.microphone;
  if (mic === 'not-determined') {
    $('perm-mic').className = 'chip';
    $('perm-mic').textContent = 'Not asked yet';
  } else permChip('perm-mic', mic === 'not-needed' ? 'granted' : mic);
  $('open-mic').hidden = mic === 'not-needed';
  renderVoice(v);
  renderFiles(v);
  renderPrivacy(v);
  $('version').textContent = v.version;
  $('data-dir').textContent = v.dataDir;
}

// ---------------------------------------------------------------------------
// Coding agents

const agentsMsg = $('agents-msg');

function renderAgents(list: AgentView[]): void {
  $('agent-list').replaceChildren(
    ...list.map((a) => {
      const row = el('div', 'perm');
      const about = el('div');
      about.append(el('strong', '', a.name), el('p', 'help', !a.found ? 'Not found on this computer.' : a.connected ? 'Ask it for something in an app, and Bungee does it.' : 'Here, and not connected yet.'));
      const b = el('button', a.connected ? 'btn quiet' : 'btn', a.connected ? 'Disconnect' : 'Connect');
      b.type = 'button';
      b.disabled = !a.found;
      b.setAttribute('aria-label', `${a.connected ? 'Disconnect' : 'Connect'} ${a.name}`);
      b.dataset.agent = a.agent;
      b.addEventListener('click', () => void setAgent(a, !a.connected));
      row.append(about, el('span', `chip${a.connected ? ' good' : ''}`, a.connected ? 'Connected' : a.found ? 'Off' : 'Not here'), b);
      return row;
    }),
  );
}

async function setAgent(a: AgentView, on: boolean): Promise<void> {
  for (const b of $('agent-list').querySelectorAll('button')) b.disabled = true;
  agentsMsg.className = 'msg';
  agentsMsg.textContent = on ? `Connecting ${a.name}…` : `Disconnecting ${a.name}…`;
  try {
    const r = await bungee.connectAgent(a.agent, on);
    renderAgents(r.agents);
    agentsMsg.className = `msg ${r.ok ? 'good' : 'bad'}`;
    agentsMsg.textContent = r.message;
    $('agent-list').querySelector<HTMLButtonElement>(`[data-agent="${a.agent}"]`)?.focus();
  } catch (err) {
    agentsMsg.className = 'msg bad';
    agentsMsg.textContent = plain(err);
    void loadAgents();
  }
}

async function loadAgents(): Promise<void> {
  if (!$('agent-list').childElementCount) agentsMsg.textContent = 'Looking for coding agents…';
  try {
    renderAgents((await bungee.agents()).agents);
    if (agentsMsg.textContent === 'Looking for coding agents…') agentsMsg.textContent = '';
  } catch (err) {
    agentsMsg.className = 'msg bad';
    agentsMsg.textContent = plain(err);
  }
}

// Asking each agent takes a moment, so it waits until the section comes into view.
new IntersectionObserver((entries) => {
  if (entries.some((x) => x.isIntersecting)) void loadAgents();
}).observe($('agents'));

// The rail marks the section in view.
const links = [...document.querySelectorAll<HTMLAnchorElement>('.rail-link')];
const spy = new IntersectionObserver(
  (entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      for (const l of links) {
        const on = l.dataset.for === en.target.id;
        l.classList.toggle('on', on);
        if (on) l.setAttribute('aria-current', 'true');
        else l.removeAttribute('aria-current');
      }
    }
  },
  { root: $('main'), rootMargin: '0px 0px -70% 0px' },
);
for (const s of document.querySelectorAll('.sec')) spy.observe(s);

if (/Mac/.test(navigator.userAgent)) document.body.classList.add('mac');
bungee.onChanged(render);
void bungee.get().then(render);
