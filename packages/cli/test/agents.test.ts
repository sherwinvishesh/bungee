// bungee connect: adding Bungee to Claude Code, Codex and Antigravity. The agents themselves are
// stand-ins here, answering as the real commands were seen to (Claude Code 2.1.358, Codex 0.180.0).

import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serveCommand, type AgentRun } from '@bungee/agents';
import { keptProgram, readDoor } from '@bungee/core';
import { EXIT, main, parseArgs, UsageError } from '../src/index';

let home = '';
/** This command's own file, the folder Bungee keeps its things in, and the copy of the command in it that agents run. */
let SELF = '';
let data = '';
let KEPT = '';
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'bungee-agents-')));
  SELF = join(home, 'bungee.cjs');
  writeFileSync(SELF, '// the command');
  data = join(home, 'bungee-data');
  KEPT = keptProgram(data);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** Claude Code and Codex, as far as `mcp add`, `get` and `remove` go. */
function agents(installed: ('claude' | 'codex')[], opts: { addFails?: boolean } = {}) {
  const ran: string[][] = [];
  const has = new Map<string, string[]>();
  const run: AgentRun = async (cmd, args) => {
    if (!installed.includes(cmd as 'claude')) return null;
    ran.push([cmd, ...args]);
    const verb = args[1];
    if (verb === 'get') return has.has(cmd) ? { ok: true, said: 'bungee' } : { ok: false, said: 'No MCP server named "bungee".' };
    if (verb === 'remove') {
      const had = has.delete(cmd);
      return { ok: had || cmd === 'codex', said: had ? 'Removed' : 'No MCP server named "bungee"' };
    }
    if (opts.addFails) return { ok: false, said: 'Your organisation does not allow this server.' };
    if (cmd === 'claude' && has.has(cmd)) return { ok: false, said: 'MCP server bungee already exists in user config' };
    has.set(cmd, args.slice(args.indexOf('--') + 1));
    return { ok: true, said: 'Added' };
  };
  return { ran, has, run };
}

async function bungee(argv: string[], run: AgentRun, self: string | undefined = SELF) {
  let out = '';
  let err = '';
  const code = await main(argv, { out: (s) => (out += s), err: (s) => (err += s), env: { PATH: '', BUNGEE_HOME: data }, version: 'test', self, agents: { run, home, apps: [join(home, 'Applications')] } });
  return { code, out, err };
}

describe('the words of the command', () => {
  it('knows the three agents, by the names people use', () => {
    expect(parseArgs(['connect']).command).toEqual({ cmd: 'connect', agent: null, preview: false });
    expect(parseArgs(['connect', 'claude-code']).command).toEqual({ cmd: 'connect', agent: 'claude-code', preview: false });
    expect(parseArgs(['connect', 'claude', 'code']).command).toEqual({ cmd: 'connect', agent: 'claude-code', preview: false });
    expect(parseArgs(['connect', 'Claude']).command).toEqual({ cmd: 'connect', agent: 'claude-code', preview: false });
    expect(parseArgs(['connect', 'codex', '--preview']).command).toEqual({ cmd: 'connect', agent: 'codex', preview: true });
    expect(parseArgs(['disconnect', 'antigravity']).command).toEqual({ cmd: 'disconnect', agent: 'antigravity', preview: false });
  });

  it('says what to do about any other agent', () => {
    expect(() => parseArgs(['connect', 'emacs'])).toThrow(/bungee mcp/);
    expect(() => parseArgs(['disconnect'])).toThrow(UsageError);
  });
});

describe('the command an agent is given', () => {
  it('is this Node, by a path that outlives a Node upgrade, and the copy in Bungee’s own folder', () => {
    const real = join(home, 'Cellar', 'node', '25.1.0', 'bin');
    const bin = join(home, 'bin');
    mkdirSync(real, { recursive: true });
    mkdirSync(bin);
    writeFileSync(join(real, 'node'), '');
    symlinkSync(join(real, 'node'), join(bin, 'node'));
    // npx keeps its copies in a cache that may be emptied, so where it was started from does not matter.
    expect(serveCommand({ self: SELF, execPath: join(real, 'node'), path: `/nowhere:${bin}`, dataDir: data })).toEqual({ command: join(bin, 'node'), args: [KEPT, 'mcp'] });
    expect(serveCommand({ self: SELF, execPath: join(real, 'node'), path: '/nowhere', dataDir: data })).toEqual({ command: join(real, 'node'), args: [KEPT, 'mcp'] });
  });

  it('keeps --dev, so a development Bungee is the one reached', () => {
    expect(serveCommand({ self: SELF, execPath: '/x/node', path: '', dev: true, dataDir: data }).args).toEqual([KEPT, 'mcp', '--dev']);
  });

  it('is npx when there is no file to keep', () => {
    expect(serveCommand({ self: undefined, execPath: '/x/node', path: '', dataDir: data })).toEqual({ command: 'npx', args: ['-y', 'bungee-irci', 'mcp'] });
  });

  it('is put in Bungee’s folder when an agent is connected, for the person only, and brought up to date the next time', async () => {
    const a = agents(['codex']);
    expect(readDoor(data)).toBeNull();
    await bungee(['connect', 'codex', '--preview'], a.run);
    expect(existsSync(KEPT)).toBe(false);
    await bungee(['connect', 'codex'], a.run);
    expect(readFileSync(KEPT, 'utf8')).toBe('// the command');
    expect(readDoor(data)).toMatchObject({ program: KEPT });
    expect(statSync(join(data, 'command')).mode & 0o777).toBe(0o700);
    writeFileSync(SELF, '// a newer command');
    await bungee(['connect', 'codex'], a.run);
    expect(readFileSync(KEPT, 'utf8')).toBe('// a newer command');
    expect(readdirSync(join(data, 'command')).sort()).toEqual(['bungee.cjs', 'door.json']);
  });
});

describe('Claude Code and Codex', () => {
  it('are connected through their own command, for every project', async () => {
    const a = agents(['claude', 'codex']);
    const one = await bungee(['connect', 'claude-code'], a.run);
    expect(one.code).toBe(EXIT.ok);
    expect(one.out).toMatch(/Claude Code can now use Bungee/);
    expect(a.ran.find((r) => r[2] === 'add')!.slice(0, 6)).toEqual(['claude', 'mcp', 'add', '--scope', 'user', 'bungee']);
    expect(a.has.get('claude')!.slice(1)).toEqual([KEPT, 'mcp']);
    expect((await bungee(['connect', 'codex'], a.run)).code).toBe(EXIT.ok);
    expect(a.has.get('codex')!.slice(1)).toEqual([KEPT, 'mcp']);
  });

  it('can be connected again, which brings the command up to date', async () => {
    const a = agents(['claude']);
    a.has.set('claude', ['npx', '-y', 'bungee-irci', 'mcp']);
    expect((await bungee(['connect', 'claude-code'], a.run)).code).toBe(EXIT.ok);
    expect(a.has.get('claude')).toContain(KEPT);
  });

  it('are never told to skip their own questions', async () => {
    const a = agents(['claude', 'codex']);
    await bungee(['connect', 'claude-code'], a.run);
    await bungee(['connect', 'codex'], a.run);
    expect(a.ran.flat().join(' ')).not.toMatch(/approv|allow|trust|dangerous|yolo/i);
  });

  it('say why when the agent refuses', async () => {
    const r = await bungee(['connect', 'codex'], agents(['codex'], { addFails: true }).run);
    expect(r.code).toBe(EXIT.failed);
    expect(r.err).toMatch(/Your organisation does not allow this server/);
    expect(r.out).toBe('');
  });

  it('give the lines to add by hand when the command is not here', async () => {
    const codex = await bungee(['connect', 'codex'], agents([]).run);
    expect(codex.code).toBe(EXIT.needsPerson);
    expect(codex.err).toMatch(/\[mcp_servers\.bungee\]/);
    const claude = await bungee(['connect', 'claude-code'], agents([]).run);
    expect(claude.err).toMatch(/claude mcp add --scope user bungee -- \S+ \S+bungee\.cjs mcp/);
  });

  it('can be disconnected, and doing it twice is not an error', async () => {
    const a = agents(['claude', 'codex']);
    await bungee(['connect', 'claude-code'], a.run);
    expect((await bungee(['disconnect', 'claude-code'], a.run)).out).toMatch(/no longer/);
    expect(a.has.size).toBe(0);
    const again = await bungee(['disconnect', 'claude-code'], a.run);
    expect(again.code).toBe(EXIT.ok);
    expect(again.out).toMatch(/was not connected/);
  });

  it('are left alone by --preview', async () => {
    const a = agents(['claude']);
    const r = await bungee(['connect', 'claude-code', '--preview'], a.run);
    expect(r.out).toMatch(/claude mcp add --scope user bungee/);
    expect(a.ran.some((x) => x[2] !== 'get')).toBe(false);
  });
});

describe('Antigravity', () => {
  const file = () => join(home, '.gemini', 'config', 'mcp_config.json');
  const have = (content?: string) => {
    mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
    if (content !== undefined) writeFileSync(file(), content);
  };
  const read = () => JSON.parse(readFileSync(file(), 'utf8')) as { mcpServers: Record<string, Record<string, unknown>> };
  const none = agents([]).run;

  it('gets its settings file, readable only by the person, when it has none yet', async () => {
    have();
    expect((await bungee(['connect', 'antigravity'], none)).code).toBe(EXIT.ok);
    expect(read().mcpServers.bungee!.args).toEqual([KEPT, 'mcp']);
    expect(statSync(file()).mode & 0o777).toBe(0o600);
  });

  it('keeps every other server and setting as it was', async () => {
    have(JSON.stringify({ note: 1, mcpServers: { github: { command: 'npx', env: { TOKEN: 'secret-value' } }, bungee: { command: 'old', args: [], disabled: true, disabledTools: ['open'] } } }));
    chmodSync(file(), 0o640);
    const r = await bungee(['connect', 'antigravity'], none);
    expect(r.code).toBe(EXIT.ok);
    expect(read()).toMatchObject({ note: 1, mcpServers: { github: { command: 'npx', env: { TOKEN: 'secret-value' } }, bungee: { args: [KEPT, 'mcp'], disabledTools: ['open'] } } });
    expect(read().mcpServers.bungee).not.toHaveProperty('disabled');
    expect(statSync(file()).mode & 0o777).toBe(0o640);
    expect(r.out + r.err).not.toContain('secret-value');
    expect(readdirSync(join(home, '.gemini', 'config'))).toEqual(['mcp_config.json']);
    await bungee(['disconnect', 'antigravity'], none);
    expect(Object.keys(read().mcpServers)).toEqual(['github']);
  });

  it('is not touched when its file cannot be read as JSON, and nothing in it is shown', async () => {
    for (const bad of ['{ "mcpServers": { // mine\n "x": "secret-value" } }', '[]', '{"mcpServers": []}']) {
      have(bad);
      const r = await bungee(['connect', 'antigravity'], none);
      expect(r.code).toBe(EXIT.needsPerson);
      expect(readFileSync(file(), 'utf8')).toBe(bad);
      expect(r.err).toMatch(/"bungee"/);
      expect(r.err).not.toContain('secret-value');
    }
  });

  it('keeps a settings file that is a link to somewhere else', async () => {
    have();
    const mine = join(home, 'dotfiles.json');
    writeFileSync(mine, '{}');
    symlinkSync(mine, file());
    await bungee(['connect', 'antigravity'], none);
    expect(lstatSync(file()).isSymbolicLink()).toBe(true);
    expect(readFileSync(mine, 'utf8')).toMatch(/bungee/);
  });

  it('is not given a settings file when it is not on this computer', async () => {
    const r = await bungee(['connect', 'antigravity'], none);
    expect(r.code).toBe(EXIT.needsPerson);
    expect(existsSync(join(home, '.gemini'))).toBe(false);
    expect(r.err).toMatch(/mcp_config\.json/);
  });

  it('is left alone by --preview', async () => {
    have('{}');
    const r = await bungee(['connect', 'antigravity', '--preview'], none);
    expect(r.code).toBe(EXIT.ok);
    expect(readFileSync(file(), 'utf8')).toBe('{}');
  });
});

describe('bungee connect with no name', () => {
  it('says which agents are here and which are connected', async () => {
    const a = agents(['claude', 'codex']);
    await bungee(['connect', 'codex'], a.run);
    const r = await bungee(['connect'], a.run);
    expect(r.code).toBe(EXIT.ok);
    expect(r.out).toMatch(/Codex\s+connected/);
    expect(r.out).toMatch(/Claude Code\s+not connected.*bungee connect claude-code/);
    expect(r.out).toMatch(/Antigravity\s+not found here/);
    expect(JSON.parse((await bungee(['connect', '--json'], a.run)).out)).toEqual({
      agents: [
        { agent: 'claude-code', name: 'Claude Code', found: true, connected: false },
        { agent: 'codex', name: 'Codex', found: true, connected: true },
        { agent: 'antigravity', name: 'Antigravity', found: false, connected: false },
      ],
    });
  });
});
