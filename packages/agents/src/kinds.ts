// The coding agents Bungee can give a job to: how each is started on its own, with Bungee's tools and
// nothing else, and how what it prints is read.
//
// Each runs as itself, the program the person installed, with its own sign-in. Bungee never reads that
// sign-in. The agent leads the job and Bungee is its hands; Bungee does not use an agent as a bare model.

export type AgentKind = 'claude-code' | 'codex' | 'antigravity';

/** How an agent starts Bungee's tools. */
export interface Serve {
  command: string;
  args: string[];
}

export interface Start {
  serve: Serve;
  /** An empty folder of Bungee's own, where the agent runs. */
  folder: string;
  /** Empty: the model the agent uses by itself. */
  model: string;
  prompt: string;
  /** The person's own key, for the agent that may only run on one. */
  key: string | null;
  /** The switches this agent's command says it knows, when it was asked. */
  switches?: readonly string[];
}

export interface Launch {
  args: string[];
  stdin: string;
  env?: Record<string, string>;
  /** Files to write in the folder first, by name. */
  files?: Record<string, string>;
}

/** What one line of an agent's output says: its closing words, or why it could not go on. */
export interface Said {
  closing?: string;
  error?: string;
}

export interface AgentSpec {
  kind: AgentKind;
  name: string;
  command: string;
  /** Asks the agent's own command whether it is signed in. */
  signedIn: { args: string[]; read(answer: { ok: boolean; out: string }, key: string | null): string | null };
  /**
   * For a command that stops at a switch it does not know: how to ask it which ones it has. Without the
   * ones in `needs` it can't be kept to Bungee's tools, so it is not started at all.
   */
  switches?: { args: string[]; read(out: string): string[]; needs: readonly string[] };
  start(o: Start): Launch;
  read(line: Record<string, unknown>): Said | null;
}

const words = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const part = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/** A text or a list of texts as TOML, whose basic strings are written like JSON's. */
const toml = (v: string | string[]): string => JSON.stringify(v);

const ROLE = 'You do jobs in the apps on this computer, for the person who uses it, through the tools of Bungee. You have no other tools.';

/** The switches without which Codex can't be kept to Bungee's tools. */
const CODEX_NEEDS: readonly string[] = ['shell_tool'];
/**
 * What Codex is started without: its shell, and everything else that is not Bungee's. Checked on Codex 0.180.0:
 * what is left is a closed box for scripts that can only call Bungee's tools, and a file tool the sandbox refuses.
 */
const CODEX_OFF = ['shell_tool', 'apps', 'view_image', 'multi_agent', 'multi_agent_v2', 'plugins', 'hooks', 'goals', 'browser_use', 'computer_use', 'in_app_browser', 'image_generation', 'memories'] as const;

/** Ways of being signed in to Claude that Anthropic allows another app to run on. A Claude plan is not one of them. */
const CLAUDE_FOR_APPS = new Set(['api_key', 'api_key_helper', 'third_party']);

/**
 * Said when Claude Code is chosen to think for Bungee and is signed in with a Claude plan. It cannot work that way,
 * so the words say so and give what does work: the command, on a line of its own so it can be copied whole, that lets
 * Claude Code use Bungee instead.
 */
export const CLAUDE_PLAN = [
  'Claude Code is signed in with a Claude plan here, and Anthropic does not let other apps run on a plan, so it cannot do the thinking for Bungee.',
  'It does work the other way round. Paste this into Terminal, then ask Claude Code, and it uses Bungee:',
  'npx bungee-irci connect claude-code',
  'To have Claude think for Bungee instead, save an Anthropic API key in Settings › Model.',
].join('\n');

export const AGENTS: Record<AgentKind, AgentSpec> = {
  'claude-code': {
    kind: 'claude-code',
    name: 'Claude Code',
    command: 'claude',
    signedIn: {
      args: ['auth', 'status'],
      read: ({ out }, key) => {
        if (key) return null;
        let how = 'none';
        try {
          how = words((JSON.parse(out) as Record<string, unknown>).authMethod) || 'none';
        } catch {
          // An older one, or one that is not signed in: it can't be told apart from a plan, so it is not used.
        }
        if (CLAUDE_FOR_APPS.has(how)) return null;
        return how === 'none'
          ? 'Claude Code needs an Anthropic API key to work for Bungee. Save one in Settings › Model.'
          : CLAUDE_PLAN;
      },
    },
    start: (o) => ({
      stdin: o.prompt,
      // With a key, --bare: it then uses that key and never looks at another sign-in.
      args: [
        '-p', ...(o.key ? ['--bare'] : []), '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--disable-slash-commands',
        '--setting-sources', '', '--tools', '', '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { bungee: { type: 'stdio', ...o.serve, alwaysLoad: true } } }),
        '--allowedTools', 'mcp__bungee__*', '--permission-prompts', 'none', '--system-prompt', ROLE, '--effort', 'low', ...(o.model ? ['--model', o.model] : []),
      ],
      ...(o.key ? { env: { ANTHROPIC_API_KEY: o.key } } : {}),
    }),
    read: (m) => {
      if (m.type !== 'result') return null;
      const said = words(m.result);
      return m.is_error === true || m.subtype !== 'success' ? { error: said || `it stopped (${words(m.subtype) || 'no reason given'})` } : { closing: said };
    },
  },
  codex: {
    kind: 'codex',
    name: 'Codex',
    command: 'codex',
    signedIn: { args: ['login', 'status'], read: ({ ok }) => (ok ? null : 'Codex is not signed in. Open it once and sign in, or run in a terminal: codex login') },
    // One line for each switch: its name, then how far along it is.
    switches: { args: ['features', 'list'], read: (out) => out.split('\n').flatMap((l) => /^([a-z][a-z0-9_]*)\s/.exec(l)?.[1] ?? []), needs: CODEX_NEEDS },
    start: (o) => {
      // A switch Codex does not know stops it, so those are left out. The ones Bungee needs are never left out:
      // a Codex that does not know them then stops at once, and can't start with a shell.
      const off = CODEX_OFF.filter((f) => CODEX_NEEDS.includes(f) || !o.switches || o.switches.includes(f));
      const settings: Record<string, string> = {
        web_search: '"disabled"',
        ...Object.fromEntries(off.map((f) => [`features.${f}`, 'false'])),
        model_reasoning_effort: '"low"',
        developer_instructions: toml(ROLE),
        'mcp_servers.bungee.command': toml(o.serve.command),
        'mcp_servers.bungee.args': toml(o.serve.args),
        // Bungee asks the person itself before a step that needs a yes.
        'mcp_servers.bungee.default_tools_approval_mode': '"approve"',
        'mcp_servers.bungee.startup_timeout_sec': '30',
        'mcp_servers.bungee.tool_timeout_sec': '300',
      };
      return {
        stdin: o.prompt,
        // The read-only sandbox is what stops its one tool for files; the switches take the others away.
        args: ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--sandbox', 'read-only', ...(o.switches?.includes('multi_agent_v2') ? ['--no-subagents'] : []), '-C', o.folder, ...Object.entries(settings).flatMap(([k, v]) => ['-c', `${k}=${v}`]), ...(o.model ? ['-m', o.model] : []), '-'],
      };
    },
    read: (m) => {
      const item = part(m.item);
      if (m.type === 'item.completed' && item.type === 'agent_message') return { closing: words(item.text) };
      if (m.type === 'turn.failed') return { error: words(part(m.error).message) || 'it stopped' };
      if (m.type === 'error') return { error: words(m.message) };
      return null;
    },
  },
  antigravity: {
    kind: 'antigravity',
    name: 'Antigravity',
    command: 'agy',
    signedIn: { args: ['login', '--status'], read: ({ ok }) => (ok ? null : 'Antigravity’s command line is not signed in. Run this in a terminal: agy login') },
    start: (o) => ({
      stdin: `${JSON.stringify({ event: 'user', message: { content: `${ROLE}\n\n${o.prompt}` } })}\n`,
      args: [
        '--input-format', 'stream-json', '--output-format', 'stream-json', '--effort', 'low',
        '--settings', JSON.stringify({ permissions: { allow: ['mcp(bungee/*)'], deny: ['command(*)', 'write_file(*)', 'read_url(*)'] } }),
        ...(o.model ? ['--model', o.model] : []),
      ],
      files: { '.agents/mcp_config.json': JSON.stringify({ mcpServers: { bungee: { ...o.serve, timeoutSeconds: 300 } } }, null, 2) },
    }),
    read: (m) => {
      const r = m.event === 'result' ? part(m.result) : null;
      if (!r) return null;
      return r.status === 'SUCCESS' ? { closing: words(r.response) } : { error: words(r.error) || `it stopped (${words(r.status) || 'no reason given'})` };
    },
  },
};

export const isAgentKind = (kind: string): kind is AgentKind => Object.hasOwn(AGENTS, kind);
