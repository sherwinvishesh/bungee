// The coding agents a person has: finding their commands, how each is started with Bungee's tools and
// nothing else, and how what it prints is read. Starting one for a whole job is tested with stand-ins
// in apps/desktop/test/hired-agent.test.ts, and connecting one in packages/cli/test/agents.test.ts.

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readDoor, writeDoor } from '@bungee/core';
import { AGENTS, commandFolders, findCommand, isAgentKind, type AgentKind, type Start } from '../src/index';

let tmp = '';
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'bungee-agents-pkg-'));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const KINDS = Object.keys(AGENTS) as AgentKind[];
const SERVE = { command: '/usr/local/bin/node', args: ['/Users/a person/Bungee "data"/command/bungee.cjs', 'mcp', '--job', 'j1'] };
const start = (kind: AgentKind, o: Partial<Start> = {}) => AGENTS[kind].start({ serve: SERVE, folder: '/tmp/agents/j1', model: '', prompt: 'JOB: tidy the desktop, quietly', key: null, ...o });

describe('finding an agent’s command', () => {
  it('takes the first one that is a program, and passes over folders and plain files of that name', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((n) => join(tmp, 'find', n));
    for (const d of [a!, b!, c!]) mkdirSync(d, { recursive: true });
    mkdirSync(join(a!, 'codex'));
    writeFileSync(join(b!, 'codex'), 'not a program');
    writeFileSync(join(c!, 'codex'), '#!/bin/sh\n');
    chmodSync(join(c!, 'codex'), 0o755);
    expect(findCommand('codex', [a!, b!, c!], 'darwin')).toBe(join(c!, 'codex'));
    expect(findCommand('agy', [a!, b!, c!], 'darwin')).toBeNull();
    expect(findCommand('codex', [], 'linux')).toBeNull();
  });

  it('on Windows takes only what Windows itself can start', () => {
    const d = join(tmp, 'win');
    mkdirSync(d);
    writeFileSync(join(d, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
    expect(findCommand('claude', [d], 'win32')).toBeNull();
    writeFileSync(join(d, 'claude.cmd'), '@echo off\n', { mode: 0o755 });
    expect(findCommand('claude', [d], 'win32')).toBe(join(d, 'claude.cmd'));
  });

  it('looks where the person’s PATH says first, then where installers put commands', async () => {
    const home = join(tmp, 'home');
    const folders = await commandFolders({ platform: 'darwin', home, env: { PATH: '/first:/second', SHELL: '/usr/bin/false' } });
    expect(folders.slice(0, 2)).toEqual(['/first', '/second']);
    expect(folders).toEqual(expect.arrayContaining([join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']));
    expect(new Set(folders).size).toBe(folders.length);
    const win = await commandFolders({ platform: 'win32', home: 'C:\\Users\\p', env: { PATH: '', LOCALAPPDATA: 'C:\\Users\\p\\AppData\\Local' } });
    expect(win.some((f) => f.includes('agy'))).toBe(true);
  });
});

describe('how each agent is started', () => {
  it('knows the three agents and no other', () => {
    expect(KINDS.sort()).toEqual(['antigravity', 'claude-code', 'codex']);
    expect(isAgentKind('codex')).toBe(true);
    expect(isAgentKind('toString')).toBe(false);
    expect(isAgentKind('openai')).toBe(false);
  });

  it('gives the job on standard input, never among the options, where a list of programs would show it', () => {
    for (const kind of KINDS) {
      const how = start(kind);
      expect(how.stdin, kind).toContain('tidy the desktop, quietly');
      expect(JSON.stringify(how.args), kind).not.toContain('tidy the desktop');
      expect(JSON.stringify(how.files ?? {}), kind).not.toContain('tidy the desktop');
    }
  });

  it('never tells an agent to skip its own safety', () => {
    for (const kind of KINDS) expect(start(kind, { key: 'k', model: 'm' }).args.join(' '), kind).not.toMatch(/dangerous|bypass|yolo|always-proceed|danger-full-access|workspace-write/i);
  });

  it('starts Claude Code with no tools of its own, no other servers and nobody to ask but Bungee', () => {
    const args = start('claude-code').args;
    const after = (flag: string) => args[args.indexOf(flag) + 1];
    expect(args[0]).toBe('-p');
    expect(after('--tools')).toBe('');
    expect(after('--setting-sources')).toBe('');
    expect(args).toEqual(expect.arrayContaining(['--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']));
    expect(after('--allowedTools')).toBe('mcp__bungee__*');
    expect(after('--permission-prompts')).toBe('none');
    expect(JSON.parse(after('--mcp-config')!)).toEqual({ mcpServers: { bungee: { type: 'stdio', ...SERVE, alwaysLoad: true } } });
    expect(args).not.toContain('--bare');
    expect(args).not.toContain('--model');
    expect(start('claude-code', { model: 'haiku' }).args.slice(-2)).toEqual(['--model', 'haiku']);
  });

  it('gives Claude Code the person’s key through the environment only, and tells it to look at no other sign-in', () => {
    const how = start('claude-code', { key: 'sk-test-only' });
    expect(how.args.slice(0, 2)).toEqual(['-p', '--bare']);
    expect(how.env).toEqual({ ANTHROPIC_API_KEY: 'sk-test-only' });
    expect(JSON.stringify(how.args) + how.stdin).not.toContain('sk-test-only');
    expect(start('claude-code').env).toBeUndefined();
  });

  it('starts Codex without its shell, in a sandbox it can only read, with its own settings left out', () => {
    const args = start('codex').args;
    expect(args.slice(0, 2)).toEqual(['exec', '--json']);
    expect(args).toEqual(expect.arrayContaining(['--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules']));
    expect(args[args.indexOf('--sandbox') + 1]).toBe('read-only');
    expect(args[args.indexOf('-C') + 1]).toBe('/tmp/agents/j1');
    expect(args.at(-1)).toBe('-');
    const set = Object.fromEntries(args.filter((_, i) => args[i - 1] === '-c').map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]));
    expect(set['features.shell_tool']).toBe('false');
    expect(set['web_search']).toBe('"disabled"');
    expect(set['mcp_servers.bungee.default_tools_approval_mode']).toBe('"approve"');
    // A path with spaces and quotes in it is still one TOML string, and the list one TOML list.
    expect(JSON.parse(set['mcp_servers.bungee.command']!)).toBe(SERVE.command);
    expect(JSON.parse(set['mcp_servers.bungee.args']!)).toEqual(SERVE.args);
    expect(JSON.parse(set['developer_instructions']!)).toMatch(/no other tools/);
  });

  it('passes Codex only the switches it says it knows, because one it does not know stops it', () => {
    const features = (o: Partial<Start>) => start('codex', o).args.filter((a) => a.startsWith('features.')).map((a) => a.slice(9, a.indexOf('=')));
    expect(features({ switches: ['shell_tool', 'apps', 'something_new'] })).toEqual(['shell_tool', 'apps']);
    // The one for the shell is never left out: a Codex that does not know it stops at the switch, and can't start with a shell.
    expect(features({ switches: [] })).toEqual(['shell_tool']);
    expect(features({ switches: ['apps'] })).toEqual(['shell_tool', 'apps']);
    expect(features({})).toContain('multi_agent_v2');
    expect(start('codex', { switches: ['shell_tool'] }).args).not.toContain('--no-subagents');
    expect(start('codex', { switches: ['shell_tool', 'multi_agent_v2'] }).args).toContain('--no-subagents');
  });

  it('reads Codex’s own list of switches, and needs the one for the shell', () => {
    const said = ['agent_message_board                      under development  false', 'apps                                     stable             true', 'multi_agent                              deprecated         true', 'shell_tool                               stable             true', '', 'WARNING: something else'].join('\n');
    expect(AGENTS.codex.switches!.read(said)).toEqual(['agent_message_board', 'apps', 'multi_agent', 'shell_tool']);
    expect(AGENTS.codex.switches!.read('')).toEqual([]);
    expect(AGENTS.codex.switches!.needs).toEqual(['shell_tool']);
    expect(AGENTS['claude-code'].switches).toBeUndefined();
  });

  it('gives Antigravity its tools in the job’s own folder, and denies it commands, files and the web', () => {
    const how = start('antigravity', { model: 'gemini-x' });
    const settings = JSON.parse(how.args[how.args.indexOf('--settings') + 1]!) as { permissions: { allow: string[]; deny: string[] } };
    expect(settings.permissions).toEqual({ allow: ['mcp(bungee/*)'], deny: ['command(*)', 'write_file(*)', 'read_url(*)'] });
    expect(JSON.parse(how.files!['.agents/mcp_config.json']!)).toEqual({ mcpServers: { bungee: { ...SERVE, timeoutSeconds: 300 } } });
    expect(how.args.slice(-2)).toEqual(['--model', 'gemini-x']);
    // Its job is one line of JSON, so a line break in the person's words can't end it early.
    const line = start('antigravity', { prompt: 'first line\nsecond "line"' }).stdin;
    expect(line.endsWith('\n') && line.trim().includes('\n')).toBe(false);
    expect((JSON.parse(line) as { message: { content: string } }).message.content).toContain('first line\nsecond "line"');
  });
});

describe('reading what an agent prints', () => {
  it('takes Claude Code’s closing words, and an error that calls itself a success for the error it is', () => {
    const read = AGENTS['claude-code'].read;
    expect(read({ type: 'result', subtype: 'success', is_error: false, result: ' Done. ' })).toEqual({ closing: 'Done.' });
    expect(read({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' })).toEqual({ error: 'Not logged in · Please run /login' });
    expect(read({ type: 'result', subtype: 'error_max_turns', is_error: false })).toEqual({ error: 'it stopped (error_max_turns)' });
    expect(read({ type: 'assistant', message: {} })).toBeNull();
    expect(read({ type: 'system', subtype: 'init' })).toBeNull();
  });

  it('takes Codex’s last message, and its failures', () => {
    const read = AGENTS.codex.read;
    expect(read({ type: 'item.completed', item: { type: 'agent_message', text: 'All set.' } })).toEqual({ closing: 'All set.' });
    expect(read({ type: 'item.completed', item: { type: 'mcp_tool_call', tool: 'act' } })).toBeNull();
    expect(read({ type: 'turn.failed', error: { message: 'usage limit reached' } })).toEqual({ error: 'usage limit reached' });
    expect(read({ type: 'turn.failed' })).toEqual({ error: 'it stopped' });
    expect(read({ type: 'error', message: 'stream disconnected' })).toEqual({ error: 'stream disconnected' });
    expect(read({ type: 'turn.completed', usage: {} })).toBeNull();
  });

  it('takes Antigravity’s result, good or bad', () => {
    const read = AGENTS.antigravity.read;
    expect(read({ event: 'result', result: { status: 'SUCCESS', response: 'Finished.' } })).toEqual({ closing: 'Finished.' });
    expect(read({ event: 'result', result: { status: 'ERROR', error: 'authentication required' } })).toEqual({ error: 'authentication required' });
    expect(read({ event: 'result', result: { status: 'CANCELED' } })).toEqual({ error: 'it stopped (CANCELED)' });
    expect(read({ event: 'step_update' })).toBeNull();
  });

  it('never trips over a line of an unexpected shape', () => {
    for (const kind of KINDS) for (const line of [{}, { type: 'result', result: 7 }, { type: 'item.completed' }, { event: 'result' }, { type: null, item: 'x' }]) expect(() => AGENTS[kind].read(line as Record<string, unknown>), kind).not.toThrow();
  });
});

describe('whether an agent is signed in, in a way Bungee may use', () => {
  /** What `claude auth status` printed: its JSON with this way of signing in, or any other words as they are. */
  const says = (out: string, key: string | null = null) => AGENTS['claude-code'].signedIn.read({ ok: true, out }, key);
  const claude = (authMethod: string, key: string | null = null) => says(JSON.stringify({ authMethod }), key);

  it('lets Claude Code run on a key or a company cloud account', () => {
    for (const how of ['api_key', 'api_key_helper', 'third_party']) expect(claude(how), how).toBeNull();
  });

  it('never on a Claude plan, and says how it does work', () => {
    for (const how of ['claude.ai', 'oauth_token', 'a way that is new']) {
      expect(claude(how), how).toMatch(/does not let other apps run on a plan/);
      expect(claude(how), how).toMatch(/ask Claude Code, and it uses Bungee/);
    }
  });

  it('asks for a key when Claude Code is signed out or says nothing it can read', () => {
    expect(claude('none')).toMatch(/needs an Anthropic API key/);
    for (const out of ['', 'Not logged in', '{broken', '{}', '[]', '{"authMethod":7}']) expect(says(out), out).toMatch(/needs an Anthropic API key/);
  });

  it('with the person’s own key saved in Bungee, does not go by Claude Code’s sign-in at all', () => {
    for (const how of ['claude.ai', 'none']) expect(claude(how, 'sk-test-only'), how).toBeNull();
    expect(says('{broken', 'sk-test-only')).toBeNull();
  });

  it('goes by the answer of Codex’s and Antigravity’s own commands', () => {
    for (const kind of ['codex', 'antigravity'] as const) {
      expect(AGENTS[kind].signedIn.read({ ok: true, out: '' }, null)).toBeNull();
      expect(AGENTS[kind].signedIn.read({ ok: false, out: 'Not logged in' }, null)).toMatch(/not signed in/);
    }
  });
});

describe('the way in that agents are given', () => {
  it('is gone when the Node it names is gone, so nobody is sent to a command that can’t start', () => {
    const data = join(tmp, 'door');
    const program = join(tmp, 'bungee.cjs');
    const node = join(tmp, 'node');
    writeFileSync(program, '// the command');
    writeFileSync(node, '');
    expect(readDoor(data)).toBeNull();
    const door = writeDoor(data, node, program);
    expect(readDoor(data)).toEqual(door);
    rmSync(node);
    expect(readDoor(data)).toBeNull();
    writeFileSync(join(data, 'command', 'door.json'), '{ not json');
    expect(readDoor(data)).toBeNull();
  });
});
