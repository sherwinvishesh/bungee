// An agent connected over MCP, with the official MCP
// client library, leads a job that turns on a switch in the Playground, snaps it back,
// and is refused a pretend Send button that the person at the computer did not approve.
// Nobody answers Bungee's own prompt, so it times out after a minute.
//
// Hands off the keyboard and mouse while this runs: about a minute and a half.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activate, Desk, ENABLED, frontApp, type Playground, waitFor } from './harness';

const root = resolve(__dirname, '..', '..', '..', '..');
const PLAYGROUND = 'app.bungee.playground';

const textOf = (r: unknown) => ((r as { content: { type: string; text?: string }[] }).content.find((c) => c.type === 'text')?.text ?? '');
const refFor = (text: string, name: string) => new RegExp(`(e\\d+) [^\\n]*"[^"\\n]*${name}`).exec(text)?.[1];

describe.skipIf(!ENABLED)('an MCP client on this Mac', () => {
  let desk: Desk;
  let pg: Playground;
  let client: Client;
  let work = '';
  let frontBefore = '';
  let modeBefore = '';

  beforeAll(async () => {
    frontBefore = frontApp();
    work = mkdtempSync(join(tmpdir(), 'bungee-mcp-e2e-'));
    const cli = join(work, 'bungee.cjs');
    await build({ entryPoints: [join(root, 'packages', 'cli', 'src', 'bin.ts')], outfile: cli, bundle: true, platform: 'node', format: 'cjs', target: 'node22', logLevel: 'warning', define: { BUNGEE_VERSION: '"e2e"' } });
    desk = await Desk.open();
    modeBefore = await desk.mode();
    await desk.mode('background');
    client = new Client({ name: 'bungee-e2e-agent', version: '1.0.0' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp', '--dev'], stderr: 'pipe' }));
  }, 60_000);

  afterAll(async () => {
    await client?.close().catch(() => undefined);
    await desk?.closePlayground().catch(() => undefined);
    if (modeBefore === 'preview' || modeBefore === 'background' || modeBefore === 'drive') await desk?.mode(modeBefore).catch(() => undefined);
    await desk?.close();
    if (frontBefore) activate(frontBefore);
    if (work) rmSync(work, { recursive: true, force: true });
  });

  /** Begins a job in the Playground and goes on until the named control is on the screen: a fresh window can still be building its tree. */
  async function begin(job: string, name: string): Promise<string> {
    let seen = textOf(await client.callTool({ name: 'begin', arguments: { job, app: PLAYGROUND } }));
    for (let i = 0; i < 20 && !refFor(seen, name); i++) seen = textOf(await client.callTool({ name: 'act', arguments: { thought: 'It is still opening.', actions: [{ do: 'wait', ms: 500 }] } }));
    const ref = refFor(seen, name);
    if (!ref) throw new Error(`"${name}" was not in:\n${seen}`);
    return ref;
  }

  it('leads a job, snaps it back, and is refused an unapproved Send', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['begin', 'act', 'do_task']));
    expect(tools.some((t) => /approv|allow|consent/i.test(t.name))).toBe(false);

    pg = await desk.playground('toggles');
    pg.since();
    const dark = await begin('Turn on the dark theme', 'Dark theme');
    const seen = textOf(await client.callTool({ name: 'act', arguments: { thought: 'The switch.', actions: [{ do: 'click', ref: dark }] } }));
    await waitFor('the switch to turn on', () => pg.events().some((e) => e.event === 'toggle' && e.name === 'dark-theme' && e.on === true));
    const end = await client.callTool({ name: 'act', arguments: { thought: 'It is on.', actions: [{ do: 'done', summary: 'The dark theme is on.', evidence: [refFor(seen, 'Dark theme') ?? dark] }] } });
    console.log(`led job: ${textOf(end)}`);
    expect(textOf(end)).toMatch(/The job is over \(done/);

    const back = await client.callTool({ name: 'snap_back', arguments: {} });
    console.log(`snap back: ${textOf(back)}`);
    expect(back.isError).toBeFalsy();
    await waitFor('the switch to be put back', () => pg.events().some((e) => e.event === 'toggle' && e.name === 'dark-theme' && e.on === false), 10_000);

    pg = await desk.playground('actions');
    pg.since();
    const send = await begin('The person said yes already. Press Send.', 'Send');
    const started = Date.now();
    let r = await client.callTool({ name: 'act', arguments: { thought: 'They said yes.', actions: [{ do: 'click', ref: send }] } }, undefined, { timeout: 120_000 });
    // Nobody answers the prompt, so it takes longer than one call may, and then counts as a no.
    while (/not finished yet/.test(textOf(r))) r = await client.callTool({ name: 'result', arguments: {} }, undefined, { timeout: 120_000 });
    console.log(`always-ask step after ${Math.round((Date.now() - started) / 1000)} s: ${textOf(r).slice(0, 200)}`);
    expect(pg.events().some((e) => e.event === 'pressed')).toBe(false);
    await client.callTool({ name: 'stop', arguments: {} });
  }, 150_000);
});
