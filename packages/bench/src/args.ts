// The bench's options. Plain parsing, so a mistake gets a plain message.

export interface BenchArgs {
  models: string[];
  runs: number;
  tasks: string[] | null;
  out: string | null;
  timeLimitS: number;
  baseUrl: string | null;
  help: boolean;
  list: boolean;
  /** Name of the sweep to record under sandbox/traces. */
  record: string | null;
  flags: string[];
}

export const HELP = `npm run bench -- [options]

Runs Bungee's fixed task set on FakeDesktop scenes, several times per model, and
writes RESULTS.md and the raw data. No real app is touched. See docs/bench/METHOD.md.

  --model <kind:model>  A model to run. Give it more than once for more models.
                        Kinds: ollama, openai, anthropic, gemini, openai-compatible.
                        For example ollama:qwen3-vl:2b-instruct or openai:gpt-6-luna.
                        A kind alone means its default model.
                        Without --model: the local default (Ollama) and the default
                        model of each cloud vendor whose key is set.
  --runs <n>            Runs of each task for each model. Default 3.
  --tasks <id,id>       Only these tasks. Default all. See --list.
  --out <dir>           Where RESULTS.md and raw/ go. Default docs/bench.
  --time-limit <s>      Longest one run may take, in seconds. Default 300.
  --base-url <url>      Server address for ollama and openai-compatible models,
                        e.g. http://127.0.0.1:1234/v1 for LM Studio.
  --record <name>       Record every run under sandbox/traces/<name>, with a page to
                        open. Read them with bungee trace.
  --flag <a,no-b>       Turn behaviour flags on, or off with no- in front.
  --list                Print the tasks and stop.
  --help                Print this and stop.

Keys come only from the environment: OPENAI_API_KEY, ANTHROPIC_API_KEY,
GEMINI_API_KEY (or GOOGLE_API_KEY) and BUNGEE_COMPATIBLE_API_KEY. A cloud model
without its key is skipped. Cloud models cost money for every run.
`;

function whole(v: string, flag: string, min: number, max: number): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${flag} takes a whole number from ${min} to ${max}, not "${v}".`);
  return n;
}

function list(v: string): string[] {
  return v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseArgs(argv: readonly string[]): BenchArgs {
  const a: BenchArgs = { models: [], runs: 3, tasks: null, out: null, timeLimitS: 300, baseUrl: null, help: false, list: false, record: null, flags: [] };
  for (let i = 0; i < argv.length; i++) {
    let flag = argv[i]!;
    let inline: string | undefined;
    const eq = flag.indexOf('=');
    if (flag.startsWith('--') && eq > 0) {
      inline = flag.slice(eq + 1);
      flag = flag.slice(0, eq);
    }
    const take = (): string => {
      const v = inline ?? argv[i + 1];
      if (v === undefined || v === '' || (inline === undefined && v.startsWith('--'))) throw new Error(`${flag} needs a value.`);
      if (inline === undefined) i += 1;
      return v;
    };
    switch (flag) {
      case '--help':
      case '-h':
        a.help = true;
        break;
      case '--list':
        a.list = true;
        break;
      case '--model':
        a.models.push(...list(take()));
        break;
      case '--runs':
        a.runs = whole(take(), flag, 1, 100);
        break;
      case '--tasks':
        a.tasks = list(take());
        break;
      case '--out':
        a.out = take();
        break;
      case '--time-limit':
        a.timeLimitS = whole(take(), flag, 5, 3600);
        break;
      case '--record':
        a.record = take();
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(a.record)) throw new Error('--record takes a name of letters, digits, dots and dashes.');
        break;
      case '--flag':
        a.flags.push(...list(take()));
        break;
      case '--base-url':
        a.baseUrl = take();
        break;
      default:
        throw new Error(`Unknown option "${flag}". See --help.`);
    }
  }
  return a;
}
