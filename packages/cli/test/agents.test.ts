// bungee connect: adding Bungee to Claude Code, Codex and Antigravity. The agents themselves are
// stand-ins here, answering as the real commands were seen to (Claude Code 2.1.358, Codex 0.180.0).

import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serveCommand, type AgentRun } from '../src/agents';
import { EXIT, main, parseArgs, UsageError } from '../src/index';

let home = '';
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'bungee-agents-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const SELF = '/opt/tools/bin/bungee';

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

async function bungee(argv: string[], run: AgentRun, self = SELF) {
  let out = '';
  let err = '';
  const code = await main(argv, { out: (s) => (out += s), err: (s) => (err += s), env: { PATH: '' }, version: 'test', self, agents: { run, home, apps: [join(home, 'Applications')] } });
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
  it('is npx when Bungee was started with npx, because that folder is only a cache', () => {
    expect(serveCommand({ self: '/Users/x/.npm/_npx/ab12/node_modules/.bin/bungee-irci', execPath: '/usr/local/bin/node', path: '' })).toEqual({ command: 'npx', args: ['-y', 'bungee-irci', 'mcp'] });
  });

  it('is otherwise this Node and this file, by a path that outlives a Node upgrade', () => {
    const real = join(home, 'Cellar', 'node', '25.1.0', 'bin');
    const bin = join(home, 'bin');
    mkdirSync(real, { recursive: true });
    mkdirSync(bin);
    writeFileSync(join(real, 'node'), '');
    symlinkSync(join(real, 'node'), join(bin, 'node'));
    expect(serveCommand({ self: SELF, execPath: join(real, 'node'), path: `/nowhere:${bin}` })).toEqual({ command: join(bin, 'node'), args: [SELF, 'mcp'] });
    expect(serveCommand({ self: SELF, execPath: join(real, 'node'), path: '/nowhere' })).toEqual({ command: join(real, 'node'), args: [SELF, 'mcp'] });
  });

  it('keeps --dev, so a development Bungee is the one reached', () => {
    expect(serveCommand({ self: SELF, execPath: '/x/node', path: '', dev: true }).args).toEqual([SELF, 'mcp', '--dev']);
  });
});

describe('Claude Code and Codex', () => {
  it('are connected through their own command, for every project', async () => {
    const a = agents(['claude', 'codex']);
    const one = await bungee(['connect', 'claude-code'], a.run);
    expect(one.code).toBe(EXIT.ok);
    expect(one.out).toMatch(/Claude Code can now use Bungee/);
    expect(a.ran.find((r) => r[2] === 'add')!.slice(0, 6)).toEqual(['claude', 'mcp', 'add', '--scope', 'user', 'bungee']);
    expect(a.has.get('claude')!.slice(1)).toEqual([SELF, 'mcp']);
    expect((await bungee(['connect', 'codex'], a.run)).code).toBe(EXIT.ok);
    expect(a.has.get('codex')!.slice(1)).toEqual([SELF, 'mcp']);
  });

  it('can be connected again, which brings the command up to date', async () => {
    const a = agents(['claude']);
    await bungee(['connect', 'claude-code'], a.run, '/old/bungee');
    expect((await bungee(['connect', 'claude-code'], a.run)).code).toBe(EXIT.ok);
    expect(a.has.get('claude')).toContain(SELF);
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
    const claude = await bungee(['connect', 'claude-code'], agents([]).run, '/a folder/bungee');
    expect(claude.err).toMatch(/claude mcp add --scope user bungee -- \S+ '\/a folder\/bungee' mcp/);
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
    expect(read().mcpServers.bungee!.args).toEqual([SELF, 'mcp']);
    expect(statSync(file()).mode & 0o777).toBe(0o600);
  });

  it('keeps every other server and setting as it was', async () => {
    have(JSON.stringify({ note: 1, mcpServers: { github: { command: 'npx', env: { TOKEN: 'secret-value' } }, bungee: { command: 'old', args: [], disabled: true, disabledTools: ['open'] } } }));
    chmodSync(file(), 0o640);
    const r = await bungee(['connect', 'antigravity'], none);
    expect(r.code).toBe(EXIT.ok);
    expect(read()).toMatchObject({ note: 1, mcpServers: { github: { command: 'npx', env: { TOKEN: 'secret-value' } }, bungee: { args: [SELF, 'mcp'], disabledTools: ['open'] } } });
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
