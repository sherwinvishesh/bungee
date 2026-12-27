// `bungee doctor` and the Settings diagnostics page: what is missing, and how to fix it.
// The checks are pure over a set of probes, so the command line, the app and the tests
// share them. Nothing here reaches past this computer: the only network call a probe
// may make is to a model server on the loopback address.

export type CheckState = 'ok' | 'warn' | 'bad' | 'skip';

export interface DoctorCheck {
  id: string;
  title: string;
  state: CheckState;
  detail: string;
  /** What to do about it, as an exact command or click. */
  fix?: string;
}

/** What a running Bungee reports about itself over the control channel. */
export interface AppReport {
  name: string;
  version: string;
  helper: { version?: string } | null;
  problem: string | null;
  permissions: { accessibility?: string; screenRecording?: string } | null;
  model: { label: string; where: string; endpoint: string; problem: string | null } | null;
  shortcut: { keys: string; problem: string | null } | null;
  secureStorage: boolean | null;
  networkGuard: { blocked?: number } | null;
  /** Whether the push-to-talk speech model is downloaded; null if the app did not say. */
  speech?: boolean | null;
}

export interface LocalServer {
  /** "Ollama" or "LM Studio". Absent from older callers means Ollama. */
  name?: 'Ollama' | 'LM Studio';
  /** The OpenAI-style address for a server that is not Ollama, e.g. http://127.0.0.1:1234/v1. */
  baseUrl?: string;
  version: string;
  models: string[];
  /** The models the server itself says can take pictures. */
  seeing: string[];
}

export interface DoctorProbes {
  os: 'mac' | 'win' | 'linux';
  osVersion: string;
  arch: string;
  dataDir: string;
  /** The data folder's permission bits, or null if it does not exist yet. */
  dataDirMode(): number | null;
  /** Whether a control token exists, which means Bungee has run here before. */
  hasToken(): boolean;
  freeBytes(): number | null;
  /** The running app, null when it is not running, or 'refused' when it would not let us in. */
  app(): Promise<AppReport | null | 'refused'>;
  /** A model server on this computer (Ollama or LM Studio), or null if none answers on loopback. */
  localServer(): Promise<LocalServer | null>;
  /** Whether the push-to-talk speech model is downloaded, or null when that can't be told. */
  speech?(): Promise<boolean | null>;
  /** The model the person chose, from settings, for when the app is not running. */
  defaultLocalModel: string;
}

/** The local model Bungee suggests first; the desktop app's default (a test keeps them equal). */
export const DEFAULT_LOCAL_MODEL = 'qwen3-vl:2b-instruct';

const GB = 1024 ** 3;
const gb = (n: number) => `${(n / GB).toFixed(n < 10 * GB ? 1 : 0)} GB`;

/** Shapes the app's `status` answer into what the checks read. */
export function appReport(s: Record<string, unknown>, permissions: AppReport['permissions']): AppReport {
  return {
    name: String(s.app ?? 'Bungee'),
    version: String(s.version ?? '?'),
    helper: (s.helper as AppReport['helper']) ?? null,
    problem: typeof s.problem === 'string' ? s.problem : null,
    permissions,
    model: (s.model as AppReport['model']) ?? null,
    shortcut: (s.shortcut as AppReport['shortcut']) ?? null,
    secureStorage: typeof s.secureStorage === 'boolean' ? s.secureStorage : null,
    networkGuard: (s.networkGuard as AppReport['networkGuard']) ?? null,
    speech: typeof s.speech === 'boolean' ? s.speech : null,
  };
}

export async function doctor(p: DoctorProbes): Promise<DoctorCheck[]> {
  const out: DoctorCheck[] = [];
  const add = (c: DoctorCheck) => out.push(c);
  const sys = p.os === 'mac' ? 'macOS' : p.os === 'win' ? 'Windows' : 'Linux';

  add(
    p.os === 'mac'
      ? { id: 'system', title: 'System', state: 'ok', detail: `${sys} ${p.osVersion} (${p.arch})` }
      : { id: 'system', title: 'System', state: 'warn', detail: `${sys} ${p.osVersion} (${p.arch}). Bungee is built for ${sys} and has not been tested on it. Watch what it does, and please report what goes wrong.` },
  );

  const mode = p.dataDirMode();
  if (mode === null) add({ id: 'data-folder', title: 'Data folder', state: 'ok', detail: `Not made yet. Bungee makes it, private to you, when it first starts (${p.dataDir}).` });
  else if (p.os !== 'win' && (mode & 0o077) !== 0)
    add({ id: 'data-folder', title: 'Data folder', state: 'bad', detail: `Other users can read ${p.dataDir} (mode ${(mode & 0o777).toString(8)}).`, fix: `chmod 700 "${p.dataDir}"` });
  else add({ id: 'data-folder', title: 'Data folder', state: 'ok', detail: `Private to you (${p.dataDir})` });

  const free = p.freeBytes();
  if (free === null) add({ id: 'disk', title: 'Disk space', state: 'skip', detail: 'Could not read the free space.' });
  else if (free < 0.5 * GB) add({ id: 'disk', title: 'Disk space', state: 'bad', detail: `${gb(free)} free. Snap back needs room to keep copies of files Bungee replaces.`, fix: 'Free some space, or lower Settings › Files › Snap back storage.' });
  else if (free < 3 * GB) add({ id: 'disk', title: 'Disk space', state: 'warn', detail: `${gb(free)} free. A local model needs about 2 to 4 GB.` });
  else add({ id: 'disk', title: 'Disk space', state: 'ok', detail: `${gb(free)} free` });

  const app = await p.app().catch(() => null);
  if (app === 'refused') {
    add({ id: 'app', title: 'Bungee', state: 'bad', detail: 'Bungee is running but refused the connection: its token changed.', fix: 'Quit Bungee and open it again.' });
  } else if (!app) {
    add({ id: 'app', title: 'Bungee', state: 'warn', detail: p.hasToken() ? 'Not running.' : 'Not running, and it has not run on this computer yet.', fix: 'Open Bungee, then run bungee doctor again to check permissions and the model.' });
  } else {
    add({ id: 'app', title: 'Bungee', state: 'ok', detail: `${app.name} ${app.version} is running` });
    add(
      app.helper
        ? { id: 'helper', title: 'Desktop helper', state: 'ok', detail: `Running${app.helper.version ? ` (${app.helper.version})` : ''}` }
        : { id: 'helper', title: 'Desktop helper', state: 'bad', detail: `Not running${app.problem ? `: ${app.problem}` : ''}.`, fix: 'Quit Bungee and open it again. If it keeps happening, reinstall it.' },
    );
    const ax = app.permissions?.accessibility;
    const sr = app.permissions?.screenRecording;
    // "Off" is a claim about a switch in System Settings. When the switch could not be read, that is what is said.
    const unread = (v: string | undefined): boolean => !app.permissions || v === 'unknown' || (!app.helper && v !== 'granted');
    const cantTell = (id: 'accessibility' | 'screen-recording', title: string): DoctorCheck => ({
      id,
      title,
      state: 'warn',
      detail: app.helper ? 'Could not be read just now, so Bungee cannot tell whether it is on.' : 'Could not be read, because the desktop helper is not running. Bungee cannot tell whether it is on.',
      // The pane is opened through the helper, so with the helper down that would fail as well.
      fix: app.helper ? `bungee permissions open ${id}, to see the switch for yourself. Then run bungee doctor again.` : 'Quit Bungee and open it again, then run bungee doctor again.',
    });
    if (p.os === 'mac') {
      add(
        unread(ax)
          ? cantTell('accessibility', 'Accessibility')
          : ax === 'granted'
          ? { id: 'accessibility', title: 'Accessibility', state: 'ok', detail: 'On: Bungee can read controls and act.' }
          : { id: 'accessibility', title: 'Accessibility', state: 'bad', detail: 'Off: Bungee can neither read the screen’s controls nor act.', fix: 'bungee permissions open accessibility, then turn on Bungee. Already on there? That switch belongs to an older copy of Bungee: press Reset under Permissions in Bungee’s Settings, or remove Bungee from the list with the minus button, then turn it on again.' },
      );
      add(
        unread(sr)
          ? cantTell('screen-recording', 'Screen Recording')
          : sr === 'granted'
          ? { id: 'screen-recording', title: 'Screen Recording', state: 'ok', detail: 'On: a picture can go to a model that can see, when the control list is too thin.' }
          : { id: 'screen-recording', title: 'Screen Recording', state: 'warn', detail: 'Off: Bungee works from the list of controls only, which is enough for most apps.', fix: 'bungee permissions open screen-recording' },
      );
    }
    const m = app.model;
    if (!m) add({ id: 'model', title: 'Model', state: 'warn', detail: 'The engine has not reported its model yet.' });
    else if (m.problem) add({ id: 'model', title: 'Model', state: 'bad', detail: `${m.label || 'The model'}: ${m.problem}`, fix: 'Open Settings › Model, or run bungee model to see the choice.' });
    else add({ id: 'model', title: 'Model', state: 'ok', detail: m.where === 'this-computer' ? ((m.label || '').includes('on this computer') ? m.label : `${m.label || 'A model'}, on this computer`) : `${m.label || 'A model'}, sends to ${m.endpoint}` });
    if (app.secureStorage === false)
      add({ id: 'keys', title: 'Key storage', state: 'warn', detail: 'No system keychain is available, so a key can only be kept until Bungee quits.', fix: p.os === 'linux' ? 'Install and unlock a keyring (GNOME Keyring or KWallet), then restart Bungee.' : undefined });
    if (app.shortcut?.problem) add({ id: 'shortcut', title: 'Shortcut', state: 'warn', detail: app.shortcut.problem, fix: 'Pick another shortcut in Settings › Behaviour.' });
  }

  const local = await p.localServer().catch(() => null);
  if (!local) {
    add({
      id: 'local-model',
      title: 'Local model',
      state: 'warn',
      detail: 'No model server answered on this computer (Ollama on 127.0.0.1:11434, LM Studio on 127.0.0.1:1234). Cloud models still work with a key.',
      fix: `Install Ollama from ollama.com, then: ollama pull ${p.defaultLocalModel}`,
    });
  } else {
    const seeing = local.seeing;
    const name = local.name ?? 'Ollama';
    const server = local.version && local.version !== '?' ? `${name} ${local.version}` : name;
    const fix = name === 'Ollama' ? `ollama pull ${p.defaultLocalModel}` : 'Download a model that can see pictures in LM Studio (for example Qwen3-VL 2B), then load it.';
    if (!local.models.length) add({ id: 'local-model', title: 'Local model', state: 'warn', detail: `${server} is running, with no models.`, fix });
    else
      add({
        id: 'local-model',
        title: 'Local model',
        state: 'ok',
        detail: `${server}, ${local.models.length} model${local.models.length === 1 ? '' : 's'}${seeing.length ? `; can see pictures: ${seeing.slice(0, 4).join(', ')}` : '; none can see pictures, so screenshots stay here'}`,
      });
  }

  const speech = p.speech ? await p.speech().catch(() => null) : app && app !== 'refused' ? (app.speech ?? null) : null;
  if (speech === true) add({ id: 'speech', title: 'Push-to-talk', state: 'ok', detail: 'The speech model is downloaded. What you say is turned into text on this computer.' });
  else if (speech === false) add({ id: 'speech', title: 'Push-to-talk', state: 'skip', detail: 'The speech model is not downloaded. Typing always works.', fix: 'Settings › Voice › Download (about 660 MB).' });
  else add({ id: 'speech', title: 'Push-to-talk', state: 'skip', detail: 'Not checked here. Typing always works.' });
  return out;
}

const SIGN: Record<CheckState, string> = { ok: '✓', warn: '!', bad: '✗', skip: '–' };

export function doctorText(checks: DoctorCheck[]): string {
  const lines: string[] = [];
  for (const c of checks) {
    lines.push(`${SIGN[c.state]} ${c.title}: ${c.detail}`);
    if (c.fix && c.state !== 'ok') lines.push(`    Fix: ${c.fix}`);
  }
  const bad = checks.filter((c) => c.state === 'bad').length;
  const warn = checks.filter((c) => c.state === 'warn').length;
  lines.push('', bad ? `${bad} problem${bad === 1 ? '' : 's'} to fix${warn ? `, ${warn} to look at` : ''}.` : warn ? `Nothing broken; ${warn} thing${warn === 1 ? '' : 's'} to look at.` : 'Everything looks right.');
  return lines.join('\n');
}

/** The first model server on this computer that answers: Ollama, then LM Studio. Only ever loopback. */
export async function probeLocal(fetchImpl: typeof fetch = fetch, timeoutMs = 1500): Promise<LocalServer | null> {
  return (await probeOllama(fetchImpl, timeoutMs)) ?? (await probeLmStudio(fetchImpl, timeoutMs));
}

export const LM_STUDIO_URL = 'http://127.0.0.1:1234';

/** LM Studio's server. Its own list says which models can see; the OpenAI-style list, used if that fails, does not. */
export async function probeLmStudio(fetchImpl: typeof fetch = fetch, timeoutMs = 1500): Promise<LocalServer | null> {
  const get = async (path: string): Promise<unknown> => {
    const r = await fetchImpl(`${LM_STUDIO_URL}${path}`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  };
  const ids = (d: unknown) => ((d as { data?: unknown } | null)?.data as { id?: unknown; type?: unknown }[] | undefined) ?? [];
  const base = { name: 'LM Studio' as const, baseUrl: `${LM_STUDIO_URL}/v1`, version: '?' };
  try {
    const rows = ids(await get('/api/v0/models')).filter((m) => typeof m.id === 'string' && m.type !== 'embeddings');
    return { ...base, models: rows.map((m) => m.id as string), seeing: rows.filter((m) => m.type === 'vlm').map((m) => m.id as string) };
  } catch {
    try {
      const rows = ids(await get('/v1/models')).filter((m) => typeof m.id === 'string' && !/embed/i.test(m.id as string));
      return { ...base, models: rows.map((m) => m.id as string), seeing: [] };
    } catch {
      return null;
    }
  }
}

/** Asks a model server on this computer what it has. Only ever the loopback address. */
export async function probeOllama(fetchImpl: typeof fetch = fetch, timeoutMs = 1500): Promise<LocalServer | null> {
  const base = 'http://127.0.0.1:11434';
  const get = async (path: string, body?: unknown): Promise<unknown> => {
    const r = await fetchImpl(`${base}${path}`, {
      signal: AbortSignal.timeout(timeoutMs),
      ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  };
  try {
    const v = (await get('/api/version')) as { version?: unknown };
    const t = (await get('/api/tags')) as { models?: { name?: unknown }[] };
    const models = (t.models ?? []).map((m) => m.name).filter((n): n is string => typeof n === 'string');
    const seeing: string[] = [];
    for (const m of models.slice(0, 30)) {
      const d = (await get('/api/show', { model: m }).catch(() => null)) as { capabilities?: unknown } | null;
      if (Array.isArray(d?.capabilities) && d.capabilities.includes('vision')) seeing.push(m);
    }
    return { name: 'Ollama', version: typeof v.version === 'string' ? v.version : '?', models, seeing };
  } catch {
    return null;
  }
}
