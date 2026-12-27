// Parsing the bungee command line. Pure, so it is easy to test.

import { AGENT_IDS, type AgentId } from '@bungee/agents';

export type Command =
  | { cmd: 'run'; task: string; preview: boolean; app: string | null }
  | { cmd: 'stop' | 'status' | 'permissions' | 'show' | 'hide' | 'quit' | 'help' | 'version' | 'playground-close' | 'doctor' | 'selftest' }
  | { cmd: 'mcp'; job: string | null }
  | { cmd: 'permissions-open'; pane: 'accessibility' | 'screenRecording' }
  | { cmd: 'look'; app: string | null; elements: boolean }
  | { cmd: 'playground'; scene: string | null }
  | { cmd: 'mode'; mode: 'preview' | 'background' | 'drive' | null }
  | { cmd: 'model'; set: { kind: string; model: string; baseUrl?: string } | null }
  | { cmd: 'model-test' }
  | { cmd: 'snap-back'; how: 'task' | 'step' | 'to'; step: number | null }
  | { cmd: 'steps' }
  | { cmd: 'report'; to: string | null; note: string; yes: boolean }
  | { cmd: 'key'; kind: string; remove: boolean; session: boolean }
  | { cmd: 'open'; release: string | null; yes: boolean }
  | { cmd: 'install'; release: string | null; yes: boolean; fromSource: boolean }
  | { cmd: 'uninstall'; data: boolean; yes: boolean }
  | { cmd: 'models'; action: 'list' }
  | { cmd: 'models-pull'; name: string; yes: boolean }
  | { cmd: 'connect'; agent: AgentId | null; preview: boolean }
  | { cmd: 'disconnect'; agent: AgentId; preview: boolean }
  | { cmd: 'bench'; args: string[] }
  | { cmd: 'trace'; args: string[] };

export interface Parsed {
  command: Command;
  json: boolean;
  dev: boolean;
  quiet: boolean;
  timeoutMs: number | null;
}

export class UsageError extends Error {}

export const EXIT = {
  ok: 0,
  failed: 1,
  usage: 2,
  notRunning: 3,
  stopped: 4,
  needsPerson: 5,
} as const;

export const HELP = `bungee: talk to Bungee from a terminal

Usage:
  bungee                       Open Bungee. If it is not installed, offer to install it
  bungee install [--yes]       Install Bungee from this package for you only, without admin
                               rights. Downloads Electron and the speech library from where
                               they are published, and checks them
      --release <where>         Install a build from a folder or an address instead
      --from-source              Show how to build it yourself instead
  bungee uninstall [--data] [--yes]
                               Remove the app. --data also removes settings, the journal
                               and downloaded speech models
  bungee models list           Show local model servers here and the models they have
  bungee models pull <name> [--yes]
                               Ask the Ollama on this computer to download a model
  bungee models probe          The same as bungee model test
  bungee run <what to do>      Ask Bungee to do something and wait for the result
      --preview                  Only show what it would do
      --app <name>               Work in this app
  bungee stop                  Stop the current task
  bungee steps                 Show the last task's steps and whether each can be put back
  bungee snap-back             Put back everything the last task changed
  bungee snap-back step        Undo only its last step
  bungee snap-back to <n>      Put back the steps after step n
  bungee report [--to <folder>] [--note "<what went wrong>"] [--yes]
                               Write up the last task so someone can fix what went wrong.
                               Shows you everything first, then saves it in the folder you
                               name, or this one. Nothing is sent anywhere
  bungee status                Show what Bungee is doing
  bungee doctor                Check this computer, permissions and models, and say how
                               to fix what is missing. Works when Bungee is not running
  bungee selftest              Let Bungee do ten practice tasks with your model, and see how
                               many it finishes. It uses its own practice window only
  bungee bench [options]       Run the benchmark on practice scenes. Needs a copy of the
                               source; bungee bench --help lists the options
  bungee trace show|diff|why   Look at recorded benchmark runs. Needs a copy of the source;
                               bungee trace help lists the rest
  bungee look [--app <name>]   Describe what Bungee can see in the front app
  bungee permissions           Show which permissions Bungee has
  bungee permissions open accessibility|screen-recording
                               Ask macOS for it and open its settings pane
  bungee playground [--scene <name>]   Open the practice app
  bungee playground close      Close it
  bungee mode [preview|background|drive]   Show or change how Bungee acts
  bungee model                 Show which model Bungee uses and where it runs
  bungee model <provider> <model> [<address>]
                               Switch model: ollama, openai, anthropic, gemini or
                               openai-compatible
  bungee model codex | claude-code | antigravity [<model>]
                               Let that agent do the thinking for Bungee
  bungee model test            Check the model can see, follow the format, and how fast it is
  bungee key <provider> [--session]
                               Save an API key, read from the keyboard or a pipe, never
                               from the command line. --session keeps it until Bungee quits
  bungee key <provider> remove Remove a saved key
  bungee show | hide           Show or hide the bar
  bungee connect               Show which coding agents are here and can use Bungee
  bungee connect claude-code | codex | antigravity [--preview]
                               Let that agent use your apps through Bungee: type there, and
                               Bungee does it. The agent brings its own model
  bungee disconnect <agent>    Take Bungee out of that agent again
  bungee mcp                   Serve Bungee's tools to any other agent over MCP (stdio).
                               Every step goes through Bungee's rules. If Bungee is closed,
                               the first call that needs it opens it
  bungee quit                  Quit Bungee
  bungee help                  Show this help

Options:
  --json        Print the answer as JSON
  --quiet       Print only the result
  --dev         Talk to the development build (Bungee Dev)
  --timeout <seconds>
  --release <where>   Where a build is. Also BUNGEE_RELEASE_URL. https, a folder,
                      or http on this computer only
  -y, --yes     Say yes to the download or removal question
  -h, --help    Show this help
  --version

Exit codes:
  0  done   1  could not finish   2  wrong usage   3  Bungee is not running
  4  stopped or refused   5  needs you (a question, a limit, or a result it could not confirm)

Approvals are never given from here. Bungee asks you in its own window.
`;

/** An agent by the names people use for it: "claude", "Claude Code", "claude-code". */
function agentNamed(words: string[]): AgentId {
  const said = words.join('-').toLowerCase();
  const id = said === 'claude' ? 'claude-code' : said === 'agy' ? 'antigravity' : said;
  const known = AGENT_IDS.find((a) => a === id);
  if (!known) throw new UsageError(`Bungee can connect to ${AGENT_IDS.join(', ')}.${said ? ` For ${words.join(' ')}, or` : ' For'} any other agent that takes MCP servers, add this command to it: bungee mcp`);
  return known;
}

/** The longest a timer can be set for. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** The commands that take --preview: those with a preview of their own, and those that read their own options or do nothing. */
const TAKES_PREVIEW = new Set<Command['cmd']>(['run', 'connect', 'disconnect', 'help', 'version', 'bench', 'trace']);

export function parseArgs(argv: string[]): Parsed {
  const parsed = parse(argv);
  // On any other command the word would be read past and the real thing done: a snap back, or an uninstall.
  const end = argv.indexOf('--');
  if (!TAKES_PREVIEW.has(parsed.command.cmd) && argv.slice(0, end < 0 ? argv.length : end).includes('--preview')) {
    throw new UsageError('--preview works with run, connect and disconnect only. Nothing was done.');
  }
  return parsed;
}

function parse(argv: string[]): Parsed {
  // The bench and its traces have their own options, so everything after the word goes to them untouched.
  if (argv[0] === 'trace') return { command: { cmd: 'trace', args: argv.slice(1) }, json: false, dev: false, quiet: false, timeoutMs: null };
  if (argv[0] === 'bench') return { command: { cmd: 'bench', args: argv.slice(1) }, json: false, dev: false, quiet: false, timeoutMs: null };
  const flags = { json: false, dev: false, quiet: false, preview: false, elements: false, session: false, yes: false, data: false, fromSource: false };
  let app: string | null = null;
  let release: string | null = null;
  let scene: string | null = null;
  let to: string | null = null;
  let job: string | null = null;
  let note = '';
  let timeoutMs: number | null = null;
  const words: string[] = [];
  let help = false;
  let version = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const value = (): string => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${a} needs a value.`);
      return v;
    };
    if (a === '--') {
      words.push(...argv.slice(i + 1));
      break;
    }
    if (a === '-h' || a === '--help') help = true;
    else if (a === '--version' || a === '-v') version = true;
    else if (a === '--json') flags.json = true;
    else if (a === '--dev') flags.dev = true;
    else if (a === '--quiet' || a === '-q') flags.quiet = true;
    else if (a === '--preview') flags.preview = true;
    else if (a === '--elements') flags.elements = true;
    else if (a === '--session') flags.session = true;
    else if (a === '--yes' || a === '-y') flags.yes = true;
    else if (a === '--data') flags.data = true;
    else if (a === '--from-source') flags.fromSource = true;
    else if (a === '--release') release = value();
    else if (a === '--app') app = value();
    else if (a === '--scene') scene = value();
    else if (a === '--to') to = value();
    else if (a === '--job') job = value();
    else if (a === '--note') note = value();
    else if (a === '--timeout') {
      const n = Number(value());
      if (!Number.isFinite(n) || n <= 0) throw new UsageError('--timeout takes a number of seconds.');
      // Node's timers go off at once past about 24.8 days, so a longer wait is that long and no longer.
      // And never no time at all: a wait of nothing reads as "Bungee is not running".
      timeoutMs = Math.max(1, Math.min(Math.round(n * 1000), MAX_TIMER_MS));
    } else if (a.startsWith('-') && a.length > 1) throw new UsageError(`Unknown option ${a}. Try bungee --help.`);
    else words.push(a);
  }

  const base = { json: flags.json, dev: flags.dev, quiet: flags.quiet, timeoutMs };
  if (version) return { ...base, command: { cmd: 'version' } };
  const [verb, ...rest] = words;
  if (help || verb === 'help') return { ...base, command: { cmd: 'help' } };
  if (verb === undefined || verb === 'open') {
    if (rest.length) throw new UsageError('bungee open takes no words after it.');
    return { ...base, command: { cmd: 'open', release, yes: flags.yes } };
  }

  const PANES: Record<string, 'accessibility' | 'screenRecording'> = { accessibility: 'accessibility', 'screen-recording': 'screenRecording' };
  const noArgs = (cmd: 'stop' | 'status' | 'permissions' | 'show' | 'hide' | 'quit' | 'doctor' | 'selftest'): Parsed => {
    if (rest.length) throw new UsageError(`bungee ${verb} takes no words after it.`);
    return { ...base, command: { cmd } };
  };

  switch (verb) {
    case 'run': {
      const task = rest.join(' ').trim();
      if (!task) throw new UsageError('Say what Bungee should do, for example: bungee run "open Calculator"');
      return { ...base, command: { cmd: 'run', task, preview: flags.preview, app } };
    }
    case 'permissions': {
      if (rest[0] === 'open') {
        const pane = rest.length === 2 ? PANES[rest[1]!] : undefined;
        if (!pane) throw new UsageError('Use bungee permissions open accessibility or bungee permissions open screen-recording.');
        return { ...base, command: { cmd: 'permissions-open', pane } };
      }
      return noArgs(verb);
    }
    case 'stop':
    case 'status':
    case 'doctor':
    case 'show':
    case 'hide':
    case 'quit':
    case 'selftest':
      return noArgs(verb);
    case 'mcp':
      if (rest.length) throw new UsageError('bungee mcp takes no words after it.');
      return { ...base, command: { cmd: 'mcp', job } };
    case 'connect':
      return { ...base, command: { cmd: 'connect', agent: rest.length ? agentNamed(rest) : null, preview: flags.preview } };
    case 'disconnect':
      return { ...base, command: { cmd: 'disconnect', agent: agentNamed(rest), preview: flags.preview } };
    case 'steps':
      if (rest.length) throw new UsageError('bungee steps takes no words after it.');
      return { ...base, command: { cmd: 'steps' } };
    case 'report':
      if (rest.length) throw new UsageError('bungee report takes no words after it. Use --note "<what went wrong>".');
      return { ...base, command: { cmd: 'report', to, note, yes: flags.yes } };
    case 'snap-back': {
      if (rest.length === 0) return { ...base, command: { cmd: 'snap-back', how: 'task', step: null } };
      if (rest.length === 1 && rest[0] === 'step') return { ...base, command: { cmd: 'snap-back', how: 'step', step: null } };
      const n = rest.length === 2 && rest[0] === 'to' && /^\d{1,5}$/.test(rest[1]!) ? Number(rest[1]) : NaN;
      if (!Number.isInteger(n)) throw new UsageError('Use bungee snap-back, bungee snap-back step, or bungee snap-back to <step number>.');
      return { ...base, command: { cmd: 'snap-back', how: 'to', step: n } };
    }
    case 'look':
      if (rest.length) throw new UsageError('bungee look takes no words after it. Use --app <name>.');
      return { ...base, command: { cmd: 'look', app, elements: flags.elements } };
    case 'playground':
      if (rest.length === 1 && rest[0] === 'close') return { ...base, command: { cmd: 'playground-close' } };
      if (rest.length) throw new UsageError('Use bungee playground [--scene <name>] or bungee playground close.');
      return { ...base, command: { cmd: 'playground', scene } };
    case 'mode': {
      if (rest.length > 1) throw new UsageError('Use bungee mode [preview|background|drive].');
      const m = rest[0];
      if (m === undefined) return { ...base, command: { cmd: 'mode', mode: null } };
      if (m !== 'preview' && m !== 'background' && m !== 'drive') throw new UsageError(`${m} is not a mode. Use preview, background or drive.`);
      return { ...base, command: { cmd: 'mode', mode: m } };
    }
    case 'model': {
      if (rest.length === 0) return { ...base, command: { cmd: 'model', set: null } };
      if (rest.length === 1 && rest[0] === 'test') return { ...base, command: { cmd: 'model-test' } };
      // An agent has a model of its own, so its name is enough.
      const agent = AGENT_IDS.find((a) => a === rest[0]);
      if (agent && rest.length <= 2) return { ...base, command: { cmd: 'model', set: { kind: agent, model: rest[1] ?? '' } } };
      if (rest.length < 2 || rest.length > 3) throw new UsageError('Use bungee model, bungee model test, or bungee model <provider> <model> [<address>].');
      const [kind, model, baseUrl] = rest as [string, string, string | undefined];
      return { ...base, command: { cmd: 'model', set: { kind, model, ...(baseUrl ? { baseUrl } : {}) } } };
    }
    case 'install':
      if (rest.length) throw new UsageError('bungee install takes no words after it. Use --release <address or folder>.');
      return { ...base, command: { cmd: 'install', release, yes: flags.yes, fromSource: flags.fromSource } };
    case 'uninstall':
      if (rest.length) throw new UsageError('bungee uninstall takes no words after it. Add --data to remove settings too.');
      return { ...base, command: { cmd: 'uninstall', data: flags.data, yes: flags.yes } };
    case 'models': {
      const action = rest[0] ?? 'list';
      if (action === 'pull') {
        if (rest.length !== 2) throw new UsageError('Use bungee models pull <name>, for example bungee models pull qwen3-vl:2b-instruct.');
        return { ...base, command: { cmd: 'models-pull', name: rest[1]!, yes: flags.yes } };
      }
      if (rest.length > 1 || (action !== 'list' && action !== 'probe')) throw new UsageError('Use bungee models list, bungee models pull <name> or bungee models probe.');
      if (action === 'probe') return { ...base, command: { cmd: 'model-test' } };
      return { ...base, command: { cmd: 'models', action } };
    }
    case 'key': {
      const [kind, what] = rest;
      if (!kind || rest.length > 2 || (what !== undefined && what !== 'remove'))
        throw new UsageError('Use bungee key <provider> [--session], or bungee key <provider> remove. The key is read from the keyboard or a pipe.');
      return { ...base, command: { cmd: 'key', kind, remove: what === 'remove', session: flags.session } };
    }
    default:
      throw new UsageError(`Unknown command ${verb}. Try bungee --help.`);
  }
}

/** Exit code for a finished task's status. */
export function exitForStatus(status: string): number {
  switch (status) {
    case 'done':
    case 'previewed':
      return EXIT.ok;
    case 'stopped':
      return EXIT.stopped;
    case 'needs-person':
    case 'paused':
    case 'limit':
    case 'done-unconfirmed':
      return EXIT.needsPerson;
    default:
      return EXIT.failed;
  }
}
