import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ControlServer, controlEndpoint, ensurePrivateDir, tokenPath, writeToken, type ControlHandler } from '@bungee/core';
import { EXIT, exitForStatus, main, parseArgs, UsageError } from '../src/index';

describe('parseArgs', () => {
  it('opens a permission pane by its plain name', () => {
    expect(parseArgs(['permissions']).command).toEqual({ cmd: 'permissions' });
    expect(parseArgs(['permissions', 'open', 'screen-recording']).command).toEqual({ cmd: 'permissions-open', pane: 'screenRecording' });
    expect(parseArgs(['permissions', 'open', 'accessibility']).command).toEqual({ cmd: 'permissions-open', pane: 'accessibility' });
    expect(() => parseArgs(['permissions', 'open', 'camera'])).toThrow(UsageError);
    expect(() => parseArgs(['permissions', 'open'])).toThrow(UsageError);
    expect(() => parseArgs(['permissions', 'now'])).toThrow(UsageError);
  });

  it('joins the words of a task and reads its options', () => {
    expect(parseArgs(['run', 'open', 'Calculator', '--preview', '--app', 'Calculator', '--json'])).toEqual({
      command: { cmd: 'run', task: 'open Calculator', preview: true, app: 'Calculator' },
      json: true,
      dev: false,
      quiet: false,
      timeoutMs: null,
    });
  });

  it('treats everything after -- as words', () => {
    expect(parseArgs(['run', '--', 'type', '--json']).command).toEqual({ cmd: 'run', task: 'type --json', preview: false, app: null });
  });

  it('shows help with no command, and for --help anywhere', () => {
    expect(parseArgs([]).command.cmd).toBe('help');
    expect(parseArgs(['run', 'x', '--help']).command.cmd).toBe('help');
  });

  it('refuses bad usage with a plain message', () => {
    expect(() => parseArgs(['run'])).toThrow(UsageError);
    expect(() => parseArgs(['fly'])).toThrow(/Unknown command fly/);
    expect(() => parseArgs(['status', 'now'])).toThrow(UsageError);
    expect(() => parseArgs(['--app'])).toThrow(/needs a value/);
    expect(() => parseArgs(['mode', 'turbo'])).toThrow(/not a mode/);
    expect(() => parseArgs(['--timeout', '-3', 'status'])).toThrow(/seconds/);
    expect(() => parseArgs(['--approve'])).toThrow(/Unknown option/);
  });

  it('reads the Playground and mode commands', () => {
    expect(parseArgs(['playground', '--scene', 'form']).command).toEqual({ cmd: 'playground', scene: 'form' });
    expect(parseArgs(['playground', 'close']).command).toEqual({ cmd: 'playground-close' });
    expect(parseArgs(['mode']).command).toEqual({ cmd: 'mode', mode: null });
    expect(parseArgs(['mode', 'drive']).command).toEqual({ cmd: 'mode', mode: 'drive' });
    expect(parseArgs(['--timeout', '2.5', 'status']).timeoutMs).toBe(2500);
  });

  it('maps task results to exit codes', () => {
    expect(exitForStatus('done')).toBe(EXIT.ok);
    expect(exitForStatus('previewed')).toBe(EXIT.ok);
    expect(exitForStatus('failed')).toBe(EXIT.failed);
    expect(exitForStatus('stopped')).toBe(EXIT.stopped);
    expect(exitForStatus('needs-person')).toBe(EXIT.needsPerson);
    expect(exitForStatus('done-unconfirmed')).toBe(EXIT.needsPerson);
    expect(exitForStatus('something new')).toBe(EXIT.failed);
  });
});

describe('main, against a real control channel', () => {
  let dir = '';
  let server: ControlServer | null = null;

  afterEach(async () => {
    await server?.close();
    server = null;
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  async function start(handlers: Record<string, ControlHandler>) {
    dir = mkdtempSync(join(tmpdir(), 'bungee-cli-'));
    ensurePrivateDir(dir);
    const token = writeToken(tokenPath(dir));
    server = new ControlServer({ endpoint: controlEndpoint(dir), token, handlers });
    await server.listen();
    const out: string[] = [];
    const err: string[] = [];
    const run = (argv: string[]) => main(argv, { out: (s) => out.push(s), err: (s) => err.push(s), env: { BUNGEE_HOME: dir }, version: '9.9.9' });
    return { out, err, run };
  }

  it('runs a task and exits by its result', async () => {
    const seen: unknown[] = [];
    const { out, run } = await start({
      subscribe: (_p, ctx) => {
        ctx.subscribe();
        return true;
      },
      run: (p) => {
        seen.push(p);
        return { kind: 'instant', result: { status: 'done', summary: 'Opened Calculator.', steps: 1, elapsedMs: 40 } };
      },
    });
    expect(await run(['run', 'open', 'Calculator'])).toBe(EXIT.ok);
    expect(out.join('')).toBe('Opened Calculator.\n');
    expect(seen).toEqual([{ text: 'open Calculator', preview: false }]);
  });

  it('prints JSON and a refusal exit code', async () => {
    const { out, run } = await start({ run: () => ({ kind: 'refused', message: 'No model is set up yet.' }) });
    expect(await run(['run', 'write a poem', '--json'])).toBe(EXIT.stopped);
    expect(JSON.parse(out.join(''))).toEqual({ kind: 'refused', message: 'No model is set up yet.' });
  });

  it('says plainly when Bungee is not running', async () => {
    const { err, run } = await start({});
    await server!.close();
    server = null;
    expect(await run(['status'])).toBe(EXIT.notRunning);
    expect(err.join('')).toMatch(/not running/);
  });

  it('cannot approve anything', async () => {
    const { run } = await start({});
    expect(await run(['approve'])).toBe(EXIT.usage);
  });

  it('prints help and the version without connecting', async () => {
    const out: string[] = [];
    const io = { out: (s: string) => out.push(s), err: () => undefined, env: { BUNGEE_HOME: '/nonexistent/bungee' }, version: '1.2.3' };
    expect(await main(['--help'], io)).toBe(EXIT.ok);
    expect(out.join('')).toMatch(/Exit codes/);
    expect(await main(['--version'], io)).toBe(EXIT.ok);
    expect(out.at(-1)).toBe('1.2.3\n');
  });
});
