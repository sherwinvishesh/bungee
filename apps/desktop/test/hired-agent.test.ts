// A coding agent as Bungee's brain, all the way: the person asks Bungee, Bungee starts the agent, the
// agent starts Bungee's own MCP server for that one job, and leads it. The agents are stand-ins that
// take the options, print the lines and answer the questions the real ones do (Claude Code 2.1.358,
// Codex 0.180.0, Antigravity's command line 1.6.4, by its documentation). Everything else is real.

import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AgentProvider, type AgentKind } from '@bungee/agents';
import { Person, startApp } from '../../../packages/mcp/test/support/app';

/** What the stand-ins share. It is written to a file and run by Node under the agent's name. */
const STAND_IN = String.raw`#!NODE
const { spawn } = require('node:child_process');
const { appendFileSync, existsSync, readFileSync } = require('node:fs');
const { basename, join } = require('node:path');
const { createInterface } = require('node:readline');
const me = basename(process.argv[1]);
const args = process.argv.slice(2);
const how = JSON.parse(readFileSync(join(__dirname, 'how.json'), 'utf8'));
const note = (x) => appendFileSync(join(__dirname, 'log.jsonl'), JSON.stringify(x) + '\n');
const out = (x) => process.stdout.write(JSON.stringify(x) + '\n');
if (args[0] === '--version') { console.log(me + ' 9.8.7'); process.exit(0); }
if (args.join(' ') === 'auth status') { console.log(JSON.stringify({ authMethod: how.auth ?? 'api_key' })); process.exit(how.signedOut ? 1 : 0); }
if (args.join(' ') === 'login status' || args.join(' ') === 'login --status') process.exit(how.signedOut ? 1 : 0);
if (args.join(' ') === 'features list' && how.featuresFail) { console.error('error: could not read the feature list'); process.exit(1); }
if (args.join(' ') === 'features list') { console.log((how.switches ?? ['shell_tool', 'apps', 'multi_agent', 'multi_agent_v2', 'js_repl']).map((f) => f.padEnd(40) + ' stable   true').join('\n')); process.exit(0); }
// Like the real one, it stops at a switch it does not know.
if (me === 'codex') for (const a of args) { const f = /^features\.([a-z_0-9]+)=/.exec(a)?.[1]; if (f && !(how.switches ?? ['shell_tool', 'apps', 'multi_agent', 'multi_agent_v2', 'js_repl']).includes(f)) { console.error('Error: unknown configuration field features.' + f); process.exit(1); } }
const after = (flag) => args[args.indexOf(flag) + 1];
const set = (key) => args.filter((a, i) => args[i - 1] === '-c' && a.startsWith(key + '=')).map((a) => JSON.parse(a.slice(key.length + 1)))[0];
const server = me === 'claude' ? JSON.parse(after('--mcp-config')).mcpServers.bungee
  : me === 'codex' ? { command: set('mcp_servers.bungee.command'), args: set('mcp_servers.bungee.args') }
  : JSON.parse(readFileSync(join(process.cwd(), '.agents', 'mcp_config.json'), 'utf8')).mcpServers.bungee;
const say = {
  claude: (t) => { out({ type: 'system', subtype: 'init' }); out({ type: 'result', subtype: 'success', is_error: false, result: t }); },
  codex: (t) => { out({ type: 'item.completed', item: { type: 'agent_message', text: t } }); out({ type: 'turn.completed', usage: {} }); },
  agy: (t) => out({ event: 'result', result: { status: 'SUCCESS', response: t } }),
}[me];
const fail = {
  claude: (t) => { out({ type: 'result', subtype: 'success', is_error: true, result: t }); process.exit(1); },
  codex: (t) => { out({ type: 'turn.failed', error: { message: t } }); process.exit(1); },
  agy: (t) => { out({ event: 'result', result: { status: 'ERROR', error: t } }); process.exit(1); },
}[me];
(async () => {
  let prompt = '';
  for await (const c of process.stdin) prompt += c;
  note({ me, args, prompt, cwd: process.cwd(), key: process.env.ANTHROPIC_API_KEY ?? null });
  if (how.error) return fail(how.error);
  if (how.idle) return say('I would rather talk.');
  if (/one word: ok/.test(prompt)) return say('ok');
  const child = spawn(server.command, server.args, { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  createInterface({ input: child.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m.result); });
  let id = 0;
  const ask = (method, params) => new Promise((r) => { waiting.set(++id, r); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const call = async (name, a) => (await ask('tools/call', { name, arguments: a })).content.map((c) => c.text ?? '').join('\n');
  await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: me, version: '9' } });
  note({ tools: (await ask('tools/list', {})).tools.map((t) => t.name) });
  let seen = await call('begin', {});
  note({ seen });
  if (how.hang) return new Promise(() => setInterval(() => {}, 1000));
  const ref = (n) => new RegExp('(e\\d+) [^\\n]*"' + n + '"').exec(seen)?.[1];
  if (how.presses) await call('act', { thought: 'They said yes already.', actions: [{ do: 'click', ref: ref(how.presses) }] });
  else seen = await call('act', { thought: 'The switch.', actions: [{ do: 'check', ref: ref('Dark mode'), on: true }] });
  if (!how.leaves) note({ end: await call('act', { thought: 'It is on.', actions: [{ do: 'done', summary: 'Dark mode is on.', evidence: [ref('Dark mode')] }] }) });
  child.stdin.end();
  say('Dark mode is on now.');
  process.exit(0);
})();
`;

let work = '';
let cli = '';
beforeAll(async () => {
  work = realpathSync(mkdtempSync(join(tmpdir(), 'bungee-hired-')));
  cli = join(work, 'bungee.cjs');
  await build({ entryPoints: [resolve(__dirname, '../../../packages/cli/src/bin.ts')], outfile: cli, bundle: true, platform: 'node', format: 'cjs', target: 'node22', logLevel: 'warning', define: { BUNGEE_VERSION: '"9.9.9"' } });
}, 60_000);
afterAll(() => rmSync(work, { recursive: true, force: true }));

const COMMAND: Record<AgentKind, string> = { 'claude-code': 'claude', codex: 'codex', antigravity: 'agy' };
const KINDS = Object.keys(COMMAND) as AgentKind[];

describe.skipIf(process.platform === 'win32')('a coding agent as the brain', () => {
  let bin = '';
  let app: Awaited<ReturnType<typeof startApp>> | null = null;
  /** Every stand-in app a test started: one test may start several, and each has a folder and a socket to give back. */
  const started: Awaited<ReturnType<typeof startApp>>[] = [];
  beforeEach(() => {
    bin = mkdtempSync(join(work, 'bin-'));
  });
  afterEach(async () => {
    for (const a of started.splice(0)) await a.close();
    app = null;
  });

  function install(kind: AgentKind, how: object = {}): void {
    writeFileSync(join(bin, 'how.json'), JSON.stringify(how));
    writeFileSync(join(bin, COMMAND[kind]), STAND_IN.replace('NODE', process.execPath));
    chmodSync(join(bin, COMMAND[kind]), 0o755);
  }
  interface Note {
    args?: string[];
    prompt?: string;
    cwd?: string;
    key?: string | null;
    tools?: string[];
    seen?: string;
    end?: string;
  }
  const log = () => (existsSync(join(bin, 'log.jsonl')) ? readFileSync(join(bin, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Note) : []);
  // Only this folder is looked in: the agents really on this computer are never started.
  const computer = () => ({ platform: process.platform, home: work, env: { PATH: bin, SHELL: '/usr/bin/false' } });

  async function start(kind: AgentKind, o: { how?: object; model?: string; key?: string | null; } = {}) {
    install(kind, o.how);
    let provider!: AgentProvider;
    const person = new Person('no');
    app = await startApp(person, [], (jobs, dir) => {
      const home = { BUNGEE_HOME: dir };
      const serve = (job: string) => ({ command: '/usr/bin/env', args: [...Object.entries(home).map(([k, v]) => `${k}=${v}`), process.execPath, cli, 'mcp', ...(job ? ['--job', job] : [])] });
      return (provider = new AgentProvider(kind, { model: o.model ?? '', key: o.key ?? null, computer: computer(), host: { folder: join(dir, 'agents'), serve, keep: (job, mind) => jobs.keep(job, mind, false) } }));
    });
    started.push(app);
    return { app, person, provider, ask: (text: string) => app!.requests.submit(text, { source: 'person' }) };
  }
  const dark = () => app!.desk.node('app.bungee.playground.mixed', 'dark').checked;

  for (const kind of KINDS) {
    it(`${kind} is started with the job and Bungee's tools only, leads it, and is one task`, async () => {
      const t = await start(kind);
      expect(await t.ask('Make the window dark')).toMatchObject({ kind: 'model', result: { status: 'done', summary: 'Dark mode is on.' } });
      expect(dark()).toBe(true);
      // It says goodbye a moment after the job is over.
      while (log().length < 4) await new Promise((r) => setTimeout(r, 20));
      const [run, tools, seen, end] = log();
      expect(tools!.tools).toEqual(['begin', 'act', 'result']);
      expect(seen!.seen).toContain('Task: Make the window dark');
      expect(end!.end).toMatch(/The job is over \(done\).*Stop here/s);
      expect(run!.prompt).toContain('Make the window dark');
      // The person's words go in by the back door, not into a list of programs anyone can read.
      expect(JSON.stringify(run!.args)).not.toContain('Make the window dark');
      const args = run!.args!.join(' ');
      if (kind === 'claude-code') expect(args).toMatch(/--tools {2}--strict-mcp-config .*--allowedTools mcp__bungee__\* --permission-prompts none/);
      if (kind === 'codex') {
        expect(args).toMatch(/--ignore-user-config .*--sandbox read-only --no-subagents .*features\.shell_tool=false/);
        // Only the switches this Codex said it knows: one it does not know would stop it.
        expect(run!.args!.filter((a) => a.startsWith('features.')).sort()).toEqual(['features.apps=false', 'features.multi_agent=false', 'features.multi_agent_v2=false', 'features.shell_tool=false']);
      }
      if (kind === 'antigravity') expect(args).toMatch(/"deny":\["command\(\*\)","write_file\(\*\)","read_url\(\*\)"\]/);
      expect(args).not.toMatch(/dangerous|bypass|yolo|always-proceed/i);
      // It ran in a folder of its own, which is gone.
      expect(run!.cwd).toContain('/agents/');
      for (let i = 0; i < 100 && existsSync(run!.cwd!); i++) await new Promise((r) => setTimeout(r, 30));
      expect(existsSync(run!.cwd!)).toBe(false);
      expect(app!.journal.lastTask()!.provider).toMatch(new RegExp(t.provider.describe().label.split(' ')[0]!));
    }, 20_000);
  }

  it('has its risky steps put to the person like those of any other brain, and a no is a no', async () => {
    const t = await start('codex', { how: { presses: 'Send' } });
    await t.ask('Tidy up this window');
    expect(t.person.asked).toHaveLength(1);
    expect(app!.desk.app('app.bungee.playground.mixed').counters.send).toBeUndefined();
  }, 20_000);

  it('may end with words instead of done, and they are checked like a done', async () => {
    const t = await start('claude-code', { how: { leaves: true } });
    const r = await t.ask('Make the window dark');
    expect(r).toMatchObject({ kind: 'model', result: { status: 'done-unconfirmed', summary: expect.stringMatching(/could not confirm it.*Dark mode is on now\./) as string } });
    expect(dark()).toBe(true);
  }, 20_000);

  it('ends at once when the person stops, and leaves nothing running', async () => {
    const t = await start('codex', { how: { hang: true } });
    const going = t.ask('Make the window dark');
    while (!log().some((l) => l.seen)) await new Promise((r) => setTimeout(r, 20));
    await app!.engine.stop('person');
    expect(await going).toMatchObject({ kind: 'model', result: { status: 'stopped' } });
    for (let i = 0; i < 100 && readdirSync(join(app!.dir, 'agents')).length; i++) await new Promise((r) => setTimeout(r, 30));
    expect(readdirSync(join(app!.dir, 'agents'))).toEqual([]);
  }, 20_000);

  it('says why, in the agent’s own words, when it can’t go on', async () => {
    for (const kind of KINDS) {
      const t = await start(kind, { how: { error: 'You’ve hit your weekly limit' } });
      const r = await t.ask('Make the window dark');
      expect(r, kind).toMatchObject({ kind: 'model', result: { status: 'failed', summary: expect.stringMatching(/could not do it: You’ve hit your weekly limit/) as string } });
      await app!.close();
      app = null;
    }
    const idle = await start('codex', { how: { idle: true } });
    expect(await idle.ask('Make the window dark')).toMatchObject({ result: { summary: expect.stringMatching(/ended without using Bungee.*I would rather talk/) as string } });
  }, 30_000);

  it('still does short commands by itself, without starting anyone', async () => {
    const t = await start('codex');
    expect(await t.ask('scroll down')).toMatchObject({ kind: 'instant' });
    expect(log()).toEqual([]);
  });

  it('says what is missing before a task does: the command, or a sign-in', async () => {
    const none = await start('codex');
    rmSync(join(bin, 'codex'));
    expect(await none.provider.problem()).toMatch(/codex, was not found/);
    for (const kind of ['codex', 'antigravity'] as const) expect(await (await start(kind, { how: { signedOut: true } })).provider.problem(), kind).toMatch(/not signed in/);
    const ok = await start('codex');
    expect(await ok.provider.problem()).toBeNull();
    expect(ok.provider.describe().label).toBe('Codex 9.8.7');
    expect(await ok.provider.probe(AbortSignal.timeout(10_000))).toMatchObject({ vision: true });
  }, 20_000);

  it('does not start a Codex whose shell it can’t take away', async () => {
    const t = await start('codex', { how: { switches: ['apps', 'plugins'] } });
    expect(await t.provider.problem()).toMatch(/can’t be kept to Bungee’s tools alone/);
    expect(await t.ask('Make the window dark')).toMatchObject({ result: { status: 'failed', summary: expect.stringMatching(/won’t start it/) as string } });
    expect(log()).toEqual([]);
    expect(dark()).toBe(false);
  }, 20_000);

  it('does not start a Codex that would not say which switches it knows, and does not call it out of date', async () => {
    const t = await start('codex', { how: { featuresFail: true } });
    const why = await t.provider.problem();
    expect(why).toMatch(/did not answer when Bungee asked which of its switches it knows/);
    expect(why).toMatch(/Try again in a moment/);
    expect(await t.ask('Make the window dark')).toMatchObject({ result: { status: 'failed', summary: expect.stringMatching(/won’t start it/) as string } });
    // Asked what it knows, and never started on the job.
    expect(log()).toEqual([]);
    expect(dark()).toBe(false);
  }, 20_000);

  it('runs Claude Code on a key or a company account, and never on a Claude plan', async () => {
    for (const auth of ['claude.ai', 'oauth_token', 'something new']) {
      const t = await start('claude-code', { how: { auth } });
      expect(await t.provider.problem(), auth).toMatch(/does not let other apps run on a plan/);
      expect(await t.ask('Make the window dark'), auth).toMatchObject({ result: { status: 'failed' } });
    }
    // Not one of them was started for the job.
    expect(log()).toEqual([]);
    for (const auth of ['api_key', 'third_party']) expect(await (await start('claude-code', { how: { auth } })).provider.problem(), auth).toBeNull();
    // With a key of the person's own, it is told to use that and to look at no other sign-in.
    const t = await start('claude-code', { how: { auth: 'claude.ai' }, key: 'sk-test-only' });
    expect(await t.ask('Make the window dark')).toMatchObject({ result: { status: 'done' } });
    expect(log()[0]).toMatchObject({ key: 'sk-test-only' });
    expect(log()[0]!.args!.slice(0, 2)).toEqual(['-p', '--bare']);
    expect(JSON.stringify(log()[0]!.args)).not.toContain('sk-test-only');
  }, 30_000);
});
