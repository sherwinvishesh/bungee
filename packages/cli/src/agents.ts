// bungee connect: adds Bungee's tools (bungee mcp) to a coding agent the person already uses.
//
// Claude Code and Codex have a command for this, so that command is run and Bungee never opens
// their files. Antigravity's app, editor and command line share one settings file, documented as
// the place to add a server, so one entry in it is written and everything else is kept.
//
// Nothing here loosens anything: the agent still asks its own questions about each tool, and
// Bungee still asks the person before a step that needs a yes.

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

export const AGENT_IDS = ['claude-code', 'codex', 'antigravity'] as const;
export type AgentId = (typeof AGENT_IDS)[number];
export const AGENT_NAMES: Record<AgentId, string> = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };

/** Bungee's name in every agent's list of servers. */
const SERVER = 'bungee';

export interface ServeCommand {
  command: string;
  args: string[];
}

/** Runs an agent's own command. Null when that command is not on this computer. */
export type AgentRun = (cmd: string, args: string[]) => Promise<{ ok: boolean; said: string } | null>;

export interface AgentPlace {
  run: AgentRun;
  home: string;
  /** Folders that hold apps. */
  apps: string[];
}

export function agentPlace(env: NodeJS.ProcessEnv): AgentPlace {
  const home = homedir();
  return {
    home,
    apps: ['/Applications', join(home, 'Applications')],
    // From the home folder, so that no project's own settings take part.
    run: (cmd, args) =>
      new Promise((done) => {
        execFile(cmd, args, { cwd: home, env, timeout: 60_000, maxBuffer: 1024 * 1024 }, (e, out, err) => {
          if (e && (e as NodeJS.ErrnoException).code === 'ENOENT') return done(null);
          done({ ok: !e, said: String(e ? err || out || e.message : out).trim() });
        });
      }),
  };
}

/** How an agent starts Bungee's tools: a command that is still there tomorrow. */
export function serveCommand(o: { self: string | undefined; execPath: string; path: string; dev?: boolean }): ServeCommand {
  const mcp = ['mcp', ...(o.dev ? ['--dev'] : [])];
  // npx keeps its copy in a cache that may be emptied at any time, so the agent goes through npx too.
  if (!o.self || /[\\/]_npx[\\/]/.test(o.self)) return { command: 'npx', args: ['-y', 'bungee-irci', ...mcp] };
  // Agents started from the Dock may not have Node on their path, so it is named in full. The way there
  // from PATH outlives an upgrade of Node; the real file, inside a versioned folder, may not.
  const real = (p: string): string | null => {
    try {
      return realpathSync(p);
    } catch {
      return null;
    }
  };
  const here = real(o.execPath) ?? o.execPath;
  const node = o.path.split(delimiter).filter(Boolean).map((d) => join(d, 'node')).find((p) => real(p) === here);
  return { command: node ?? o.execPath, args: [o.self, ...mcp] };
}

const quoted = (w: string) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`);
const asLine = (words: string[]) => words.map(quoted).join(' ');

const COMMANDS = {
  'claude-code': {
    cmd: 'claude',
    add: (s: ServeCommand) => ['mcp', 'add', '--scope', 'user', SERVER, '--', s.command, ...s.args],
    remove: ['mcp', 'remove', '--scope', 'user', SERVER],
    byHand: (s: ServeCommand) => `Run this where Claude Code’s command is available:\n  ${asLine(['claude', ...COMMANDS['claude-code'].add(s)])}`,
  },
  codex: {
    cmd: 'codex',
    add: (s: ServeCommand) => ['mcp', 'add', SERVER, '--', s.command, ...s.args],
    remove: ['mcp', 'remove', SERVER],
    byHand: (s: ServeCommand) => `Add these lines to ~/.codex/config.toml, which the Codex app, editor extension and command line share:\n  [mcp_servers.${SERVER}]\n  command = ${JSON.stringify(s.command)}\n  args = ${JSON.stringify(s.args)}`,
  },
} as const;

/** Why an agent could not be connected, and what the person can do instead. */
export class AgentError extends Error {
  constructor(
    readonly code: 'not-found' | 'unreadable' | 'refused',
    message: string,
  ) {
    super(message);
  }
}

// ---- Antigravity's settings file ----

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const antigravityFile = (p: AgentPlace) => join(p.home, '.gemini', 'config', 'mcp_config.json');
const antigravityByHand = (p: AgentPlace, s: ServeCommand) =>
  `Add this under "mcpServers" in ${antigravityFile(p)}:\n  ${JSON.stringify(SERVER)}: ${JSON.stringify(s)}`;

/** The whole file, or null when it is not JSON of the documented shape. What is in it is never shown: it may hold keys. */
function readAntigravity(p: AgentPlace): { all: Json; servers: Json } | null {
  const file = antigravityFile(p);
  if (!existsSync(file)) return { all: {}, servers: {} };
  try {
    const text = readFileSync(file, 'utf8');
    const all: unknown = text.trim() ? JSON.parse(text) : {};
    if (!isObject(all)) return null;
    const servers = all.mcpServers ?? {};
    return isObject(servers) ? { all, servers } : null;
  } catch {
    return null;
  }
}

/** Written beside the file and moved into place, so a crash can't leave half of it. */
function writeAntigravity(p: AgentPlace, all: Json, servers: Json): void {
  const named = antigravityFile(p);
  mkdirSync(dirname(named), { recursive: true, mode: 0o700 });
  const file = existsSync(named) ? realpathSync(named) : named;
  const mode = existsSync(file) ? statSync(file).mode & 0o777 : 0o600;
  const next = `${file}.bungee-${process.pid}`;
  try {
    writeFileSync(next, `${JSON.stringify({ ...all, mcpServers: servers }, null, 2)}\n`, { mode });
    renameSync(next, file);
  } finally {
    rmSync(next, { force: true });
  }
}

async function hasAntigravity(p: AgentPlace): Promise<boolean> {
  if (existsSync(join(p.home, '.gemini', 'config')) || existsSync(join(p.home, '.gemini', 'antigravity'))) return true;
  if (p.apps.some((d) => existsSync(join(d, 'Antigravity.app')))) return true;
  return (await p.run('agy', ['--version'])) !== null;
}

// ---- What bungee connect does ----

export interface AgentState {
  agent: AgentId;
  name: string;
  found: boolean;
  connected: boolean;
}

export async function agentState(agent: AgentId, p: AgentPlace): Promise<AgentState> {
  const name = AGENT_NAMES[agent];
  if (agent === 'antigravity') {
    const found = await hasAntigravity(p);
    return { agent, name, found, connected: found && isObject(readAntigravity(p)?.servers[SERVER]) };
  }
  const got = await p.run(COMMANDS[agent].cmd, ['mcp', 'get', SERVER]);
  return { agent, name, found: got !== null, connected: got?.ok === true };
}

/** What connecting would do, in words. */
export function connectPlan(agent: AgentId, p: AgentPlace, s: ServeCommand): string {
  if (agent === 'antigravity') return `Would add "${SERVER}" to ${antigravityFile(p)}, keeping everything else in it:\n  ${JSON.stringify(SERVER)}: ${JSON.stringify(s)}`;
  const c = COMMANDS[agent];
  return `Would run:\n  ${asLine([c.cmd, ...c.add(s)])}`;
}

export async function connectAgent(agent: AgentId, p: AgentPlace, s: ServeCommand): Promise<void> {
  const name = AGENT_NAMES[agent];
  if (agent === 'antigravity') {
    if (!(await hasAntigravity(p))) throw new AgentError('not-found', `${name} was not found on this computer. Once it is installed, run this again.\nOr do it by hand. ${antigravityByHand(p, s)}`);
    const now = readAntigravity(p);
    if (!now) throw new AgentError('unreadable', `${name}’s settings file is not plain JSON, so it was left as it is. ${antigravityByHand(p, s)}`);
    const { disabled: _off, serverUrl: _url, url: _url2, ...kept } = isObject(now.servers[SERVER]) ? now.servers[SERVER] : {};
    writeAntigravity(p, now.all, { ...now.servers, [SERVER]: { ...kept, ...s } });
    return;
  }
  const c = COMMANDS[agent];
  // Claude Code refuses to add a name it already has, so an older entry goes first. None there is fine.
  if ((await p.run(c.cmd, [...c.remove])) === null) throw new AgentError('not-found', `The ${c.cmd} command was not found on this computer. ${c.byHand(s)}`);
  const added = await p.run(c.cmd, c.add(s));
  if (!added?.ok) throw new AgentError('refused', `${name} did not add Bungee: ${added?.said || 'it gave no reason.'}`);
}

/** Whether there was anything to disconnect. */
export async function disconnectAgent(agent: AgentId, p: AgentPlace): Promise<boolean> {
  if (agent === 'antigravity') {
    const now = readAntigravity(p);
    if (!now) throw new AgentError('unreadable', `Antigravity’s settings file is not plain JSON, so it was left as it is. Take "${SERVER}" out of ${antigravityFile(p)} yourself.`);
    if (!(SERVER in now.servers)) return false;
    const { [SERVER]: _gone, ...rest } = now.servers;
    writeAntigravity(p, now.all, rest);
    return true;
  }
  const c = COMMANDS[agent];
  if (!(await agentState(agent, p)).connected) return false;
  const gone = await p.run(c.cmd, [...c.remove]);
  if (!gone?.ok) throw new AgentError('refused', `${AGENT_NAMES[agent]} did not remove Bungee: ${gone?.said || 'it gave no reason.'}`);
  return true;
}
