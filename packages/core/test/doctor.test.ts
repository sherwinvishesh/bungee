// `bungee doctor`: each check says what is wrong and how to fix it, and never reaches past this computer.

import { describe, expect, it } from 'vitest';
import { doctor, doctorText, probeLmStudio, probeLocal, probeOllama, type AppReport, type DoctorProbes } from '../src/doctor/doctor';

const GB = 1024 ** 3;

const healthy: AppReport = {
  name: 'Bungee',
  version: '0.1.0',
  helper: { version: '1' },
  problem: null,
  permissions: { accessibility: 'granted', screenRecording: 'granted' },
  model: { label: 'qwen3-vl:2b-instruct', where: 'this-computer', endpoint: 'http://127.0.0.1:11434', problem: null },
  shortcut: { keys: '⌘⇧Space', problem: null },
  secureStorage: true,
  networkGuard: { blocked: 0 },
};

function probes(o: Partial<DoctorProbes> = {}): DoctorProbes {
  return {
    os: 'mac',
    osVersion: '26.3',
    arch: 'arm64',
    dataDir: '/Users/x/Library/Application Support/Bungee',
    dataDirMode: () => 0o40700,
    hasToken: () => true,
    freeBytes: () => 100 * GB,
    app: () => Promise.resolve(healthy),
    localServer: () => Promise.resolve({ version: '0.30.11', models: ['qwen3-vl:2b-instruct', 'llama3.2:1b'], seeing: ['qwen3-vl:2b-instruct'] }),
    defaultLocalModel: 'qwen3-vl:2b-instruct',
    ...o,
  };
}

const byId = (cs: Awaited<ReturnType<typeof doctor>>) => Object.fromEntries(cs.map((c) => [c.id, c]));

describe('doctor', () => {
  it('says everything looks right on a healthy Mac, and says whether the speech model is there', async () => {
    const cs = await doctor(probes());
    expect(cs.filter((c) => c.state === 'bad' || c.state === 'warn')).toEqual([]);
    expect(byId(cs).speech!.state).toBe('skip');
    expect(byId(await doctor(probes({ speech: () => Promise.resolve(true) }))).speech!.state).toBe('ok');
    const missing = byId(await doctor(probes({ speech: () => Promise.resolve(false) }))).speech!;
    expect([missing.state, missing.fix]).toEqual(['skip', 'Settings › Voice › Download (about 660 MB).']);
    expect(byId(cs)['local-model']!.detail).toMatch(/2 models; can see pictures: qwen3-vl:2b-instruct/);
    expect(doctorText(cs)).toMatch(/Everything looks right\.$/);
  });

  it('names the model once, and marks one that is not downloaded as a problem with the fix', async () => {
    const app = (model: AppReport['model']) => () => Promise.resolve({ ...healthy, model });
    const label = 'qwen3-vl:2b-instruct · Ollama on this computer';
    const ok = byId(await doctor(probes({ app: app({ ...healthy.model!, label }) }))).model!;
    expect([ok.state, ok.detail]).toEqual(['ok', label]);
    const cloud = byId(await doctor(probes({ app: app({ label: 'gpt-6-luna · OpenAI', where: 'cloud', endpoint: 'https://api.openai.com/v1', problem: null }) }))).model!;
    expect(cloud.detail).toBe('gpt-6-luna · OpenAI, sends to https://api.openai.com/v1');
    const gone = byId(await doctor(probes({ app: app({ ...healthy.model!, label, problem: 'qwen3-vl:2b-instruct is not downloaded. Download it in Settings › Model, or choose another model.' }) }))).model!;
    expect(gone.state).toBe('bad');
    expect(gone.detail).toMatch(/is not downloaded/);
    expect(gone.fix).toMatch(/Settings › Model/);
  });

  it('gives the exact fix for a data folder others can read', async () => {
    const c = byId(await doctor(probes({ dataDirMode: () => 0o40755 })))['data-folder']!;
    expect(c.state).toBe('bad');
    expect(c.fix).toBe('chmod 700 "/Users/x/Library/Application Support/Bungee"');
  });

  it('is fine with no data folder yet, and checks the rest without the app', async () => {
    const cs = byId(await doctor(probes({ dataDirMode: () => null, hasToken: () => false, app: () => Promise.resolve(null) })));
    expect(cs['data-folder']!.state).toBe('ok');
    expect(cs.app!.state).toBe('warn');
    expect(cs.app!.detail).toMatch(/has not run on this computer yet/);
    expect(cs.accessibility).toBeUndefined();
    expect(cs['local-model']!.state).toBe('ok');
  });

  it('names the command that opens the right pane for a missing permission', async () => {
    const cs = byId(await doctor(probes({ app: () => Promise.resolve({ ...healthy, permissions: { accessibility: 'denied', screenRecording: 'denied' } }) })));
    expect(cs.accessibility!.state).toBe('bad');
    expect(cs.accessibility!.fix).toMatch(/^bungee permissions open accessibility/);
    expect(cs['screen-recording']!.state).toBe('warn');
  });

  it('reports a model problem, a refused connection, a dead helper, and no keychain', async () => {
    const cs = byId(
      await doctor(
        probes({ os: 'linux', app: () => Promise.resolve({ ...healthy, helper: null, problem: 'it exited', model: { ...healthy.model!, problem: 'The key was refused.' }, secureStorage: false }) }),
      ),
    );
    expect(cs.system!.state).toBe('warn');
    expect(cs.system!.detail).toMatch(/built for Linux and has not been tested/);
    const win = byId(await doctor(probes({ os: 'win' })));
    expect(win.system!.state).toBe('warn');
    expect(win.system!.detail).toMatch(/built for Windows and has not been tested/);
    expect(cs.helper!.detail).toMatch(/it exited/);
    expect(cs.model!.detail).toMatch(/The key was refused/);
    expect(cs.keys!.fix).toMatch(/keyring/);
    const refused = byId(await doctor(probes({ app: () => Promise.resolve('refused') })));
    expect(refused.app!.state).toBe('bad');
    expect(refused.app!.fix).toMatch(/Quit Bungee and open it again/);
  });

  it('suggests a local model when there is no server or no model, and warns on low disk', async () => {
    const none = byId(await doctor(probes({ localServer: () => Promise.resolve(null), freeBytes: () => 0.2 * GB })));
    expect(none['local-model']!.fix).toBe('Install Ollama from ollama.com, then: ollama pull qwen3-vl:2b-instruct');
    expect(none.disk!.state).toBe('bad');
    const empty = byId(await doctor(probes({ localServer: () => Promise.resolve({ version: '1', models: [], seeing: [] }), freeBytes: () => 2 * GB })));
    expect(empty['local-model']!.fix).toBe('ollama pull qwen3-vl:2b-instruct');
    expect(empty.disk!.state).toBe('warn');
    expect(doctorText([...Object.values(none)])).toMatch(/1 problem to fix, \d+ to look at\./);
  });

  it('survives a probe that throws', async () => {
    const cs = byId(await doctor(probes({ app: () => Promise.reject(new Error('boom')), localServer: () => Promise.reject(new Error('boom')) })));
    expect(cs.app!.state).toBe('warn');
    expect(cs['local-model']!.state).toBe('warn');
  });
});

describe('probeOllama', () => {
  it('asks only the loopback address, and reads vision from what the server says', async () => {
    const urls: string[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      urls.push(url);
      const body = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
      if (url.endsWith('/api/version')) return body({ version: '0.30.11' });
      if (url.endsWith('/api/tags')) return body({ models: [{ name: 'see:1b' }, { name: 'text:1b' }] });
      const m = (JSON.parse(String(init?.body)) as { model: string }).model;
      return body({ capabilities: m === 'see:1b' ? ['completion', 'vision'] : ['completion'] });
    }) as typeof fetch;
    expect(await probeOllama(fake)).toEqual({ name: 'Ollama', version: '0.30.11', models: ['see:1b', 'text:1b'], seeing: ['see:1b'] });
    expect(urls.every((u) => u.startsWith('http://127.0.0.1:11434/'))).toBe(true);
  });

  it('returns null when nothing answers', async () => {
    expect(await probeOllama((() => Promise.reject(new Error('ECONNREFUSED'))) as typeof fetch)).toBeNull();
  });
});

describe('probeLmStudio', () => {
  const body = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });

  it('reads which models can see from LM Studio’s own list, on loopback only', async () => {
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      return body({ data: [{ id: 'qwen3-vl-2b', type: 'vlm' }, { id: 'llama-3.2-1b', type: 'llm' }, { id: 'nomic-embed', type: 'embeddings' }] });
    }) as typeof fetch;
    expect(await probeLmStudio(fake)).toEqual({ name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1', version: '?', models: ['qwen3-vl-2b', 'llama-3.2-1b'], seeing: ['qwen3-vl-2b'] });
    expect(urls).toEqual(['http://127.0.0.1:1234/api/v0/models']);
  });

  it('falls back to the OpenAI-style list, and then claims no model can see', async () => {
    const fake = (async (url: string) => (url.endsWith('/v1/models') ? body({ data: [{ id: 'some-model' }, { id: 'text-embedding-x' }] }) : new Response('no', { status: 404 }))) as typeof fetch;
    expect(await probeLmStudio(fake)).toMatchObject({ models: ['some-model'], seeing: [] });
  });

  it('is only asked when Ollama does not answer, and the doctor names it', async () => {
    const fake = (async (url: string) => {
      if (url.includes(':11434')) throw new Error('ECONNREFUSED');
      return body({ data: [{ id: 'qwen3-vl-2b', type: 'vlm' }] });
    }) as typeof fetch;
    const found = await probeLocal(fake);
    expect(found?.name).toBe('LM Studio');
    const c = byId(await doctor(probes({ localServer: () => Promise.resolve(found) })))['local-model']!;
    expect(c.detail).toBe('LM Studio, 1 model; can see pictures: qwen3-vl-2b');
  });
});
