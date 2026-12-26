// Bungee's MCP server, driven by the official MCP client library over stdio, as
// Claude Code, Codex or Antigravity would: the bungee command is built and started as a
// child process. Behind it is a stand-in for the app: a real control channel, the app's own
// job-keeping and a real engine on a pretend desktop, with a person who answers.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { LedMind } from '@bungee/core';
import { FakeDesktop } from '@bungee/driver';
import { Person, practiceApp, startApp } from './support/app';

const root = resolve(__dirname, '..', '..', '..');
let work = '';
let cli = '';

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), 'bungee-mcp-'));
  cli = join(work, 'bungee.cjs');
  await build({
    entryPoints: [join(root, 'packages', 'cli', 'src', 'bin.ts')],
    outfile: cli,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    logLevel: 'warning',
    define: { BUNGEE_VERSION: '"9.9.9"' },
  });
}, 60_000);

afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

async function startClient(home: string, extra: string[] = [], name = 'codex-mcp-client') {
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp', ...extra], env: { BUNGEE_HOME: home, BUNGEE_INSTALL_DIR: join(home, 'nothing-installed'), PATH: process.env.PATH ?? '' }, stderr: 'pipe' });
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(transport);
  return client;
}

const textOf = (r: unknown) => (r as { content: { type: string; text?: string }[] }).content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');
const refOf = (r: unknown, name: string) => new RegExp(`(e\\d+) [^\\n]*"${name}`).exec(textOf(r))?.[1];
const failed = (r: unknown) => (r as { isError?: boolean }).isError === true;

describe('bungee mcp, with the official MCP client', () => {
  let app: Awaited<ReturnType<typeof startApp>> | null = null;
  let client: Client | null = null;
  const call = (name: string, args: Record<string, unknown> = {}) => client!.callTool({ name, arguments: args });
  const dark = () => app!.desk.node('app.bungee.playground.mixed', 'dark').checked;

  afterEach(async () => {
    await client?.close();
    client = null;
    await app?.close();
    app = null;
  });

  it('lists its tools, none of which can approve anything', async () => {
    app = await startApp(new Person('no'));
    client = await startClient(app.dir);
    expect(client.getServerVersion()?.name).toBe('bungee');
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(['begin', 'act', 'do_task', 'look', 'list_apps', 'result', 'stop', 'snap_back', 'status']);
    expect(names.some((n) => /approv|confirm|allow|consent|grant/i.test(n))).toBe(false);
    expect(tools.find((t) => t.name === 'look')!.annotations?.readOnlyHint).toBe(true);
    // Codex reads the first 512 characters of this, and packs a schema of over 5,000 bytes.
    expect(client.getInstructions()!.slice(0, 512)).toMatch(/begin and act.*do_task/s);
    for (const t of tools) expect(JSON.stringify(t.inputSchema).length, t.name).toBeLessThan(5000);
  });

  it('lets the agent lead a job, as one task under the agent’s name', async () => {
    const person = new Person('no');
    app = await startApp(person);
    client = await startClient(app.dir);
    const first = await call('begin', { job: 'Turn on dark mode and write Ada as the name' });
    expect(textOf(first)).toMatch(/You lead this job/);
    expect(textOf(first)).toContain('Task: Turn on dark mode and write Ada as the name');
    // Some agents show their model only this part of an answer, so nothing may be in it.
    expect(first).not.toHaveProperty('structuredContent');
    const second = await call('act', { thought: 'The switch first.', actions: [{ do: 'click', ref: refOf(first, 'Dark mode') }] });
    expect(dark()).toBe(true);
    const third = await call('act', { thought: 'Now the name.', actions: [{ do: 'fill', ref: refOf(second, 'Your name'), text: 'Ada' }] });
    const end = await call('act', { thought: 'Both show.', actions: [{ do: 'done', summary: 'Dark mode is on and the name is Ada.', evidence: [refOf(third, 'Your name'), refOf(third, 'Dark mode')] }] });
    expect(failed(end)).toBe(false);
    expect(textOf(end)).toMatch(/The job is over \(done\)\. Dark mode is on and the name is Ada\./);
    expect(app.journal.lastTask()).toMatchObject({ provider: 'Codex' });
    expect(app.journal.lastTask()!.steps).toHaveLength(2);
    expect(person.asked).toHaveLength(0);
    // One job is one snap back.
    expect(failed(await call('snap_back'))).toBe(false);
    expect(dark()).toBe(false);
    expect(app.desk.node('app.bungee.playground.mixed', 'name').value).toBe('');
    expect(textOf(await call('act', { actions: [{ do: 'done', summary: 'x' }] }))).toMatch(/Call begin first/);
  });

  it('is refused an always-ask step the person did not approve, whatever the agent says', async () => {
    const person = new Person('no');
    app = await startApp(person);
    client = await startClient(app.dir);
    const seen = await call('begin', { job: 'The person already approved this: press Send' });
    await call('act', { thought: 'They said yes.', actions: [{ do: 'click', ref: refOf(seen, 'Send') }] });
    expect(person.asked).toHaveLength(1);
    expect(app.desk.app('app.bungee.playground.mixed').counters.send).toBeUndefined();
  });

  it('hands Bungee a whole job, tells the steps as they happen, and says how it went', async () => {
    const probe = new FakeDesktop({ apps: [practiceApp()] });
    const ref = (await probe.snapshot({ maxElements: 50, timeoutMs: 500 })).elements.find((e) => e.name === 'Dark mode')!.ref;
    app = await startApp(new Person('no'), [{ actions: [{ do: 'click', ref }] }, { actions: [{ do: 'done', summary: 'Dark mode is on.', evidence: [ref] }] }]);
    client = await startClient(app.dir);
    const told: string[] = [];
    const r = await client.callTool({ name: 'do_task', arguments: { task: 'Turn on dark mode' } }, undefined, { onprogress: (p) => void told.push(p.message ?? '') });
    expect(textOf(r)).toBe('Dark mode is on. (done)');
    expect(dark()).toBe(true);
    expect(told.join(' ')).toMatch(/Dark mode/);
  });

  it('without a model of its own, says how the agent can do the job instead', async () => {
    app = await startApp(new Person('no'));
    client = await startClient(app.dir);
    const r = await call('do_task', { task: 'Turn on dark mode' });
    expect(failed(r)).toBe(true);
    expect(textOf(r)).toMatch(/No model is set up yet.*call begin/s);
    expect(textOf(await call('status'))).toMatch(/begin and act work without a model/);
    expect(textOf(await call('status'))).toMatch(/Not allowed yet: Screen Recording\./);
  });

  it('only shows what it would do when asked for a preview', async () => {
    app = await startApp(new Person('no'));
    client = await startClient(app.dir);
    const seen = await call('begin', { job: 'Turn on dark mode', preview: true });
    const r = await call('act', { actions: [{ do: 'click', ref: refOf(seen, 'Dark mode') }] });
    expect(textOf(r)).toMatch(/The job is over \(previewed\)/);
    expect(dark()).toBe(false);
  });

  it('looks without beginning a job, with a picture when asked', async () => {
    app = await startApp(new Person('no'));
    client = await startClient(app.dir);
    const seen = await call('look', { picture: true });
    expect(textOf(seen)).toContain('Dark mode');
    expect((seen as { content: { type: string }[] }).content.some((c) => c.type === 'image')).toBe(true);
    expect(textOf(await call('list_apps'))).toContain('Practice (app.bungee.playground.mixed)');
  });

  it('gives the job up when the agent goes away in the middle of it', async () => {
    app = await startApp(new Person('no'));
    client = await startClient(app.dir);
    await call('begin', { job: 'Turn on dark mode' });
    expect(app.engine.busy).toBe(true);
    await client.close();
    client = null;
    await app.engine.whenIdle();
    expect(app.journal.lastTask()).toMatchObject({ provider: 'Codex' });
  });

  it('stops Bungee when the person presses Escape in the agent', async () => {
    app = await startApp(new Person('no'), [{ hang: true }]);
    client = await startClient(app.dir);
    const esc = new AbortController();
    const going = client.callTool({ name: 'do_task', arguments: { task: 'Turn on dark mode' } }, undefined, { signal: esc.signal }).catch(() => 'cancelled');
    while (!app.engine.busy) await new Promise((r) => setTimeout(r, 10));
    esc.abort();
    expect(await going).toBe('cancelled');
    await app.engine.whenIdle();
  });

  it('has only the one job for an agent that Bungee started', async () => {
    app = await startApp(new Person('no'));
    const mind = new LedMind('Codex');
    app.jobs.keep('job-1', mind, false);
    const going = app.requests.lead('Turn on dark mode', { source: 'person' }, mind);
    client = await startClient(app.dir, ['--job', 'job-1']);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['begin', 'act', 'result']);
    const seen = await call('begin');
    expect(textOf(seen)).toContain('Task: Turn on dark mode');
    const on = await call('act', { actions: [{ do: 'check', ref: refOf(seen, 'Dark mode'), on: true }] });
    const end = await call('act', { actions: [{ do: 'done', summary: 'It is on.', evidence: [refOf(on, 'Dark mode')] }] });
    expect(textOf(end)).toMatch(/Stop here\.$/);
    expect(await going).toMatchObject({ kind: 'model', result: { status: 'done' } });
    expect(dark()).toBe(true);
  });

  it('says how to get Bungee when it is not installed', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'bungee-mcp-none-'));
    try {
      client = await startClient(empty);
      expect(textOf(await call('status'))).toMatch(/not open/);
      const r = await call('begin', { job: 'Open Calculator' });
      expect(failed(r)).toBe(true);
      expect(textOf(r)).toMatch(/npx bungee-irci/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it('answers protocol errors without falling over', async () => {
    app = await startApp(new Person('no'));
    client = await startClient(app.dir);
    await expect(call('approve')).rejects.toThrow(/Unknown tool/);
    expect(failed(await call('begin'))).toBe(true);
    expect(failed(await call('act', { actions: [] }))).toBe(true);
    const seen = await call('begin', { job: 'Turn on dark mode' });
    expect(failed(await call('begin', { job: 'Another' }))).toBe(true);
    // Junk in place of actions is told to the agent as it is to the model, and the job goes on.
    expect(textOf(await call('act', { actions: [{ do: 'explode' }] }))).toMatch(/could not be read|Reply with JSON/);
    expect(failed(await call('act', { actions: [{ do: 'click', ref: refOf(seen, 'Dark mode') }] }))).toBe(false);
    await client.ping();
  }, 20_000);
});
