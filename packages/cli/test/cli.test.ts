import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ControlServer, controlEndpoint, ensurePrivateDir, tokenPath, writeToken, type ControlHandler, type DoctorProbes } from '@bungee/core';
import { EXIT, exitForStatus, main, parseArgs, sourceRoot, UsageError } from '../src/index';

describe('parseArgs', () => {
  it('opens a permission pane by its plain name', () => {
    expect(parseArgs(['trace', 'show', 'sign-up/2', '--json']).command).toEqual({ cmd: 'trace', args: ['show', 'sign-up/2', '--json'] });
    expect(parseArgs(['bench', '--model', 'openai:gpt-6-luna', '--runs', '3']).command).toEqual({ cmd: 'bench', args: ['--model', 'openai:gpt-6-luna', '--runs', '3'] });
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

  it('opens the app with no command, and shows help for --help anywhere', () => {
    expect(parseArgs([]).command.cmd).toBe('open');
    expect(parseArgs(['help']).command.cmd).toBe('help');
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

  it('reads the snap back commands', () => {
    expect(parseArgs(['snap-back']).command).toEqual({ cmd: 'snap-back', how: 'task', step: null });
    expect(parseArgs(['snap-back', 'step']).command).toEqual({ cmd: 'snap-back', how: 'step', step: null });
    expect(parseArgs(['snap-back', 'to', '3']).command).toEqual({ cmd: 'snap-back', how: 'to', step: 3 });
    expect(parseArgs(['steps']).command).toEqual({ cmd: 'steps' });
    expect(() => parseArgs(['snap-back', 'to'])).toThrow(UsageError);
    expect(() => parseArgs(['snap-back', 'to', 'three'])).toThrow(UsageError);
    expect(() => parseArgs(['snap-back', 'redo'])).toThrow(UsageError);
  });

  it('reads the Playground and mode commands', () => {
    expect(parseArgs(['playground', '--scene', 'form']).command).toEqual({ cmd: 'playground', scene: 'form' });
    expect(parseArgs(['playground', 'close']).command).toEqual({ cmd: 'playground-close' });
    expect(parseArgs(['mode']).command).toEqual({ cmd: 'mode', mode: null });
    expect(parseArgs(['mode', 'drive']).command).toEqual({ cmd: 'mode', mode: 'drive' });
    expect(parseArgs(['--timeout', '2.5', 'status']).timeoutMs).toBe(2500);
  });

  it('reads the model and key commands', () => {
    expect(parseArgs(['model']).command).toEqual({ cmd: 'model', set: null });
    expect(parseArgs(['model', 'test']).command).toEqual({ cmd: 'model-test' });
    expect(parseArgs(['model', 'openai', 'gpt-6-luna']).command).toEqual({ cmd: 'model', set: { kind: 'openai', model: 'gpt-6-luna' } });
    expect(parseArgs(['model', 'openai-compatible', 'llama3', 'http://127.0.0.1:1234/v1']).command).toEqual({
      cmd: 'model',
      set: { kind: 'openai-compatible', model: 'llama3', baseUrl: 'http://127.0.0.1:1234/v1' },
    });
    expect(() => parseArgs(['model', 'openai'])).toThrow(UsageError);
    expect(parseArgs(['key', 'openai']).command).toEqual({ cmd: 'key', kind: 'openai', remove: false, session: false });
    expect(parseArgs(['key', 'openai', '--session']).command).toEqual({ cmd: 'key', kind: 'openai', remove: false, session: true });
    expect(parseArgs(['key', 'openai', 'remove']).command).toEqual({ cmd: 'key', kind: 'openai', remove: true, session: false });
    expect(() => parseArgs(['key'])).toThrow(UsageError);
    expect(() => parseArgs(['key', 'openai', 'sk-pasted-on-the-command-line'])).toThrow(UsageError);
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

describe('bungee bench', () => {
  it('finds the source folder from inside it, and says where to get it from outside', async () => {
    expect(sourceRoot(join(__dirname, '..', 'src'))).toBe(join(__dirname, '..', '..', '..'));
    const away = mkdtempSync(join(tmpdir(), 'bungee-bench-'));
    try {
      expect(sourceRoot(away)).toBeNull();
      const err: string[] = [];
      const code = await main(['bench'], { env: { BUNGEE_SOURCE: away }, out: () => {}, err: (s: string) => err.push(s), version: '0.0.0' });
      expect(code).toBe(EXIT.usage);
      expect(err.join('')).toContain('runs from a copy of Bungee');
    } finally {
      rmSync(away, { recursive: true, force: true });
    }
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

  it('runs the selftest, telling how each practice task went, and repeats the app’s own words at the end', async () => {
    const { out, err, run } = await start({
      subscribe: (_p, ctx) => {
        ctx.subscribe();
        return true;
      },
      selftest: async () => {
        server?.broadcast({ ev: 'selftest', n: 1, of: 2, asked: 'Archive the order for the blue mug.' });
        server?.broadcast({ ev: 'selftest', n: 1, of: 2, asked: 'Archive the order for the blue mug.', done: { ok: true, why: 'x', ms: 3200 } });
        server?.broadcast({ ev: 'selftest', n: 2, of: 2, asked: 'Count the late ones.', done: { ok: false, why: 'It said 4, not 6.', ms: 9000 } });
        await new Promise((r) => setTimeout(r, 30));
        return { text: 'With a model, Bungee finished 1 of 2.', stopped: null };
      },
    });
    expect(await run(['selftest'])).toBe(EXIT.ok);
    expect(out.join('')).toBe('\nWith a model, Bungee finished 1 of 2.\n');
    expect(err.join('')).toContain('leave the mouse and keyboard alone');
    expect(err.slice(1).join('')).toBe('1 of 2  Archive the order for the blue mug.\n   ✓ Done (3 s)\n   ✗ It said 4, not 6. (9 s)\n');
  });

  it('shows a report in full, and saves it only after a yes', async () => {
    const asked: unknown[] = [];
    const { out, err, run } = await start({
      report: (p) => {
        asked.push(p);
        return { text: '{"report": 1}\n' };
      },
    });
    const files = () => readdirSync(dir).filter((f) => f.startsWith('bungee-report-'));
    // Nobody at the keyboard: everything is shown and nothing is written.
    expect(await run(['report', '--to', dir, '--note', 'wrong row'])).toBe(EXIT.needsPerson);
    expect(asked).toEqual([{ note: 'wrong row' }]);
    expect(out.join('')).toBe('{"report": 1}\n');
    expect(err.join('')).toContain('--yes');
    expect(files()).toEqual([]);
    const io = { out: (s: string) => out.push(s), err: (s: string) => err.push(s), env: { BUNGEE_HOME: dir }, version: '9.9.9' };
    expect(await main(['report', '--to', dir], { ...io, ask: async () => 'n' })).toBe(EXIT.stopped);
    expect(files()).toEqual([]);
    let question = '';
    expect(await main(['report', '--to', dir], { ...io, ask: async (q) => ((question = q), 'y') })).toBe(EXIT.ok);
    expect(question).toContain(dir);
    expect(files()).toHaveLength(1);
    expect(readFileSync(join(dir, files()[0]!), 'utf8')).toBe('{"report": 1}\n');
    expect(out.at(-1)).toBe(`Saved as ${join(dir, files()[0]!)}\n`);
  });

  it('says when there is nothing to report, and when the folder is not there', async () => {
    let answer: unknown = null;
    const { out, err, run } = await start({ report: () => answer });
    expect(await run(['report', '--yes'])).toBe(EXIT.failed);
    expect(err.join('')).toContain('has not done a task yet');
    answer = { text: '{}\n' };
    expect(await run(['report', '--yes', '--json', '--to', join(dir, 'nowhere')])).toBe(EXIT.failed);
    expect(JSON.parse(out.join(''))).toMatchObject({ error: 'not-saved' });
    expect(() => parseArgs(['report', 'wrong', 'row'])).toThrow(UsageError);
  });

  it('says a selftest that was stopped did not finish', async () => {
    const { run } = await start({ selftest: () => ({ text: 'The selftest ended after 1 of 10 tasks: you stopped it.', stopped: 'you stopped it.' }) });
    expect(await run(['selftest', '--quiet'])).toBe(EXIT.stopped);
    expect(() => parseArgs(['selftest', 'please'])).toThrow(UsageError);
  });

  it('prints JSON and a refusal exit code', async () => {
    const { out, run } = await start({ run: () => ({ kind: 'refused', message: 'No model is set up yet.' }) });
    expect(await run(['run', 'write a poem', '--json'])).toBe(EXIT.stopped);
    expect(JSON.parse(out.join(''))).toEqual({ kind: 'refused', message: 'No model is set up yet.' });
  });

  it('snaps back and lists each step with a tick or a cross', async () => {
    const seen: unknown[] = [];
    const { out, run } = await start({
      'snap-back': (p) => {
        seen.push(p);
        return {
          kind: 'snap-back',
          result: {
            ok: false,
            summary: 'Snapped back 1 step. Clicked "Send": this can’t be undone.',
            steps: [
              { step: 2, described: 'Clicked "Send"', result: 'cannot', reason: 'This can’t be undone.' },
              { step: 1, described: 'Filled in "Title"', result: 'reversed', reason: 'Put back, and it reads as before.' },
            ],
          },
        };
      },
    });
    expect(await run(['snap-back', 'to', '0'])).toBe(EXIT.needsPerson);
    expect(seen).toEqual([{ how: 'to', step: 0 }]);
    expect(out.join('')).toBe('– Clicked "Send": This can’t be undone.\n✓ Filled in "Title": Put back, and it reads as before.\nSnapped back 1 step. Clicked "Send": this can’t be undone.\n');
  });

  it('shows the last task with a mark on each step', async () => {
    const { out, run } = await start({
      timeline: () => ({
        request: 'Fill the form',
        canSnapBack: true,
        steps: [
          { step: 1, label: 'Filled in "Email"', mark: 'can', why: null, back: null },
          { step: 2, label: 'Clicked "Send"', mark: 'cannot', why: 'It sends.', back: null },
        ],
      }),
    });
    expect(await run(['steps'])).toBe(EXIT.ok);
    expect(out.join('')).toBe('Last task: Fill the form\n  1  Filled in "Email"  [can snap back]\n  2  Clicked "Send"  [can’t be undone]\nbungee snap-back puts it back.\n');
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

  it('reads a key from the keyboard, never the command line, and never prints it', async () => {
    const seen: unknown[] = [];
    const { out, err, run } = await start({
      key: (p) => {
        seen.push(p);
        return { message: 'Key kept until Bungee quits.', key: { saved: true, where: 'session' } };
      },
    });
    const io = (secret: string) => ({ out: (s: string) => out.push(s), err: (s: string) => err.push(s), env: { BUNGEE_HOME: dir }, version: '9.9.9', readSecret: async () => secret });
    expect(await main(['key', 'openai', '--session'], io('  sk-test-0123456789abcdef\n'))).toBe(EXIT.ok);
    expect(seen).toEqual([{ kind: 'openai', key: 'sk-test-0123456789abcdef', session: true }]);
    expect(out.join('')).toBe('Key kept until Bungee quits.\n');
    expect(out.join('') + err.join('')).not.toContain('sk-test');
    expect(await main(['key', 'openai'], io('   '))).toBe(EXIT.usage);
    expect(seen).toHaveLength(1);
    expect(await run(['key', 'openai'])).toBe(EXIT.usage);
  });

  it('removes a key without asking for one', async () => {
    const seen: unknown[] = [];
    const { out, run } = await start({
      key: (p) => {
        seen.push(p);
        return { message: 'Key removed.' };
      },
    });
    expect(await run(['key', 'anthropic', 'remove'])).toBe(EXIT.ok);
    expect(seen).toEqual([{ kind: 'anthropic', remove: true }]);
    expect(out.join('')).toBe('Key removed.\n');
  });

  it('runs doctor without the app, with --json for scripts, and fails on a real problem', async () => {
    const out: string[] = [];
    const probes = (mode: number): DoctorProbes => ({
      os: 'mac',
      osVersion: '26.3',
      arch: 'arm64',
      dataDir: '/x/Bungee',
      dataDirMode: () => mode,
      hasToken: () => false,
      freeBytes: () => 50 * 1024 ** 3,
      app: () => Promise.resolve(null),
      localServer: () => Promise.resolve(null),
      defaultLocalModel: 'm',
    });
    const io = (mode: number) => ({ out: (s: string) => out.push(s), err: () => undefined, env: { BUNGEE_HOME: '/nonexistent/bungee' }, version: '1.2.3', probes: probes(mode) });
    expect(await main(['doctor'], io(0o40700))).toBe(EXIT.ok);
    expect(out.join('')).toMatch(/^bungee 1\.2\.3\n[\s\S]*! Bungee: Not running[\s\S]*Nothing broken; 2 things to look at\.\n$/);
    out.length = 0;
    expect(await main(['doctor', '--json'], io(0o40777))).toBe(EXIT.failed);
    const j = JSON.parse(out.join('')) as { version: string; checks: { id: string; state: string; fix?: string }[] };
    expect(j.version).toBe('1.2.3');
    expect(j.checks.find((c) => c.id === 'data-folder')).toMatchObject({ state: 'bad', fix: 'chmod 700 "/x/Bungee"' });
    expect(() => parseArgs(['doctor', 'now'])).toThrow(UsageError);
  });

  it('never creates the data folder, so a first run from the command line cannot leave one the app can’t use', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'bungee-cli-first-'));
    const home = join(parent, 'Bungee');
    try {
      const io = { out: () => undefined, err: () => undefined, env: { BUNGEE_HOME: home }, version: '1.0.0' };
      expect(await main(['status'], io)).toBe(EXIT.notRunning);
      expect(await main(['run', 'open', 'Calculator'], io)).toBe(EXIT.notRunning);
      // The real checks, not stand-ins: they only read.
      expect([EXIT.ok, EXIT.failed]).toContain(await main(['doctor', '--json'], io));
      expect(existsSync(home)).toBe(false);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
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
