import { describe, expect, it } from 'vitest';
import { EXIT, main, type Io } from '../src/index';
import { parseArgs } from '../src/args';
import { modelNameOk, OLLAMA_HERE, pullOllama } from '../src/models';

/** A stand-in for the local Ollama's /api/pull that streams the given lines. */
function fakeOllama(lines: unknown[], seen: { url?: string; body?: unknown } = {}, status = 200): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    seen.url = String(url);
    seen.body = JSON.parse(String(init?.body));
    if (status !== 200) return new Response(JSON.stringify({ error: 'pull model manifest: file does not exist' }), { status });
    const enc = new TextEncoder();
    // Split one line across two chunks to prove partial lines are joined.
    const text = lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
    const cut = Math.floor(text.length / 2);
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode(text.slice(0, cut)));
        c.enqueue(enc.encode(text.slice(cut)));
        c.close();
      },
    });
    return new Response(body, { status: 200 });
  }) as typeof fetch;
}

const good = [
  { status: 'pulling manifest' },
  { status: 'pulling aaa', digest: 'sha256:aaa', total: 1000, completed: 0 },
  { status: 'pulling aaa', digest: 'sha256:aaa', total: 1000, completed: 600 },
  { status: 'pulling bbb', digest: 'sha256:bbb', total: 500, completed: 500 },
  { status: 'pulling aaa', digest: 'sha256:aaa', total: 1000, completed: 1000 },
  { status: 'verifying sha256 digest' },
  { status: 'success' },
];

function io(f: typeof fetch, answer?: string): Io & { text: () => string } {
  let text = '';
  return {
    out: (s) => (text += s),
    err: (s) => (text += s),
    env: {},
    version: 'test',
    tty: true,
    ...(answer !== undefined ? { ask: async () => answer } : {}),
    launcher: { fetch: f },
    text: () => text,
  };
}

describe('bungee models pull', () => {
  it('parses, and shows models probe as the model check', () => {
    expect(parseArgs(['models', 'pull', 'qwen3-vl:2b-instruct']).command).toEqual({ cmd: 'models-pull', name: 'qwen3-vl:2b-instruct', yes: false });
    expect(parseArgs(['models', 'pull', 'x', '--yes']).command).toMatchObject({ yes: true });
    expect(parseArgs(['models', 'probe']).command).toEqual({ cmd: 'model-test' });
    expect(() => parseArgs(['models', 'pull'])).toThrow(/models pull <name>/);
    expect(() => parseArgs(['models', 'fetch'])).toThrow(/models list/);
  });

  it('only accepts plain model names', () => {
    for (const n of ['qwen3-vl:2b-instruct', 'library/llama3.2:1b', 'hf.co/org/model:Q4_K_M']) expect(modelNameOk(n), n).toBe(true);
    for (const n of ['', '../x', '-rm', 'a b', 'x;y', `a${'b'.repeat(200)}`]) expect(modelNameOk(n), n).toBe(false);
  });

  it('asks the local Ollama, adds up the parts and finishes on success', async () => {
    const seen: { url?: string; body?: unknown } = {};
    const steps: [number, number][] = [];
    await pullOllama('qwen3-vl:2b-instruct', { fetch: fakeOllama(good, seen), progress: (d, t) => steps.push([d, t]) });
    expect(seen.url).toBe(`${OLLAMA_HERE}/api/pull`);
    expect(new URL(seen.url!).hostname).toBe('127.0.0.1');
    expect(seen.body).toEqual({ model: 'qwen3-vl:2b-instruct', stream: true });
    expect(steps.at(-1)).toEqual([1500, 1500]);
    expect(steps).toContainEqual([600, 1000]);
  });

  it('says when Ollama reports an error or stops early', async () => {
    await expect(pullOllama('nope', { fetch: fakeOllama([{ status: 'pulling manifest' }, { error: 'model not found' }]) })).rejects.toThrow(/model not found/);
    await expect(pullOllama('half', { fetch: fakeOllama(good.slice(0, 3)) })).rejects.toThrow(/stopped before half was complete/);
    await expect(pullOllama('gone', { fetch: fakeOllama([], {}, 404) })).rejects.toThrow(/refused the download \(404\): pull model manifest/);
  });

  it('runs from the command line with a yes, and tells the person what to do next', async () => {
    const t = io(fakeOllama(good));
    expect(await main(['models', 'pull', 'qwen3-vl:2b-instruct', '--yes'], t)).toBe(EXIT.ok);
    expect(t.text()).toMatch(/100%/);
    expect(t.text()).toMatch(/Pulled qwen3-vl:2b-instruct\. .*bungee model ollama qwen3-vl:2b-instruct/);
  });

  it('asks first; no means nothing is downloaded, and nobody to ask means it needs --yes', async () => {
    let called = false;
    const f = (async () => {
      called = true;
      return new Response('');
    }) as unknown as typeof fetch;
    expect(await main(['models', 'pull', 'x'], io(f, 'n'))).toBe(EXIT.stopped);
    const quiet = io(f);
    expect(await main(['models', 'pull', 'x'], quiet)).toBe(EXIT.needsPerson);
    expect(quiet.text()).toMatch(/--yes/);
    expect(called).toBe(false);
  });

  it('reports a missing Ollama as not running, and a bad name as a usage error, in JSON too', async () => {
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const t = io(down);
    expect(await main(['models', 'pull', 'x', '--yes', '--json'], t)).toBe(EXIT.notRunning);
    expect(JSON.parse(t.text())).toMatchObject({ error: 'no-server' });
    const b = io(down);
    expect(await main(['models', 'pull', '../etc', '--yes', '--json'], b)).toBe(EXIT.usage);
    expect(JSON.parse(b.text())).toMatchObject({ error: 'bad-name' });
  });
});
