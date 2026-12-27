// Each of the nine tools, spoken to as an agent speaks to it: JSON-RPC lines in, JSON-RPC lines out.
// The app behind them is a stand-in that writes down what it was asked, so the tests show exactly
// what reaches Bungee, and what never does.

import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { describe, expect, it } from 'vitest';
import { PROTOCOL_VERSIONS, serveMcp, toolList, Unreachable, type Control } from '../src/index';

type Json = Record<string, unknown>;
interface Answer {
  error: boolean;
  text: string;
  picture: boolean;
}

/** An app that answers each method from a table, and remembers every call. */
function standIn(answers: Record<string, (p: Json) => unknown> = {}) {
  const calls: [string, Json][] = [];
  const control: Control = {
    call: async <T,>(m: string, p: Json = {}) => {
      calls.push([m, p]);
      const a = answers[m];
      if (!a) throw new Error(`The stand-in has no answer for ${m}.`);
      return (await a(p)) as T;
    },
    close: () => undefined,
  };
  return { calls, control, sent: (m: string) => calls.filter(([x]) => x === m).map(([, p]) => p) };
}

function session(o: { control?: Control | null; open?: () => Promise<Control>; job?: string; client?: Json } = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const waiting = new Map<unknown, (m: Json) => void>();
  const lines: Json[] = [];
  createInterface({ input: output }).on('line', (l) => {
    const m = JSON.parse(l) as Json;
    lines.push(m);
    waiting.get(m.id)?.(m);
  });
  const served = serveMcp({ input, output, version: '9.9.9', connect: async () => o.control ?? null, ...(o.open ? { open: o.open } : {}), ...(o.job ? { job: o.job } : {}), answerWithinMs: 5000 });
  let id = 0;
  const raw = (line: string) => input.write(`${line}\n`);
  const ask = (method: string, params?: Json) =>
    new Promise<Json>((r) => {
      waiting.set(++id, r);
      raw(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }));
    });
  const call = async (name: string, args: Json = {}): Promise<Answer> => {
    const m = await ask('tools/call', { name, arguments: args });
    const result = m.result as { isError?: boolean; content: { type: string; text?: string }[] };
    return { error: result.isError === true, text: result.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n'), picture: result.content.some((c) => c.type === 'image') };
  };
  return { ask, call, raw, lines, lastId: () => id, hello: () => ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: o.client ?? { name: 'codex-mcp-client', version: '1' } }), end: async () => (input.end(), await served) };
}

const SCREEN = { job: 'job-1', say: 'Task: do it\n\n<screen>\ne1 button "Go"\n</screen>' };
const OVER = { say: 'All done.', over: { status: 'done', summary: 'All done.' } };

describe('the list of tools', () => {
  it('is nine tools, each with a schema that takes nothing it does not name', () => {
    const tools = toolList() as { name: string; description: string; inputSchema: Json; annotations: Json; _meta?: Json }[];
    expect(tools.map((t) => t.name)).toEqual(['begin', 'act', 'do_task', 'look', 'list_apps', 'result', 'stop', 'snap_back', 'status']);
    for (const t of tools) {
      expect(t.inputSchema.type, t.name).toBe('object');
      expect(t.inputSchema.additionalProperties, t.name).toBe(false);
      expect(t.description.length, t.name).toBeGreaterThan(20);
      // An agent that asks before every tool that may change something must know which ones only look.
      expect(typeof t.annotations.readOnlyHint, t.name).toBe('boolean');
    }
    expect(tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name)).toEqual(['look', 'list_apps', 'result', 'status']);
    // The three an agent needs are named to it from the start, where others are looked up when wanted.
    expect(tools.filter((t) => t._meta?.['anthropic/alwaysLoad']).map((t) => t.name)).toEqual(['begin', 'act', 'do_task']);
  });

  it('speaks every protocol version it lists, and the newest to a client that asks for one it does not know', async () => {
    for (const v of [...PROTOCOL_VERSIONS, '1999-01-01']) {
      const s = session();
      const m = await s.ask('initialize', { protocolVersion: v, capabilities: {}, clientInfo: { name: 'x', version: '1' } });
      expect((m.result as Json).protocolVersion, v).toBe((PROTOCOL_VERSIONS as readonly string[]).includes(v) ? v : PROTOCOL_VERSIONS[0]);
      expect(((m.result as Json).serverInfo as Json).name).toBe('bungee');
      await s.end();
    }
  });
});

describe('begin and act', () => {
  it('begin sends the job with the agent’s own name, and act sends the reply under the job’s name', async () => {
    const app = standIn({ begin: () => SCREEN, 'led-reply': () => OVER });
    const s = session({ control: app.control, client: { name: 'claude-code', version: '2' } });
    await s.hello();
    const first = await s.call('begin', { job: 'Do it', app: 'Notes', preview: true });
    expect(first).toMatchObject({ error: false });
    expect(first.text).toMatch(/^You lead this job[\s\S]*<screen>/);
    expect(app.sent('begin')).toEqual([{ text: 'Do it', who: 'Claude Code', app: 'Notes', preview: true }]);
    const end = await s.call('act', { thought: 'Press it.', actions: [{ do: 'click', ref: 'e1' }] });
    expect(end.text).toBe('The job is over (done). All done. Tell the person.');
    expect(app.sent('led-reply')).toEqual([{ job: 'job-1', reply: JSON.stringify({ thought: 'Press it.', actions: [{ do: 'click', ref: 'e1' }] }) }]);
    await s.end();
  });

  it('names an agent it has never heard of by its own name, without anything that is not a letter', async () => {
    for (const [client, who] of [[{ name: 'codex-mcp-client' }, 'Codex'], [{ name: 'antigravity' }, 'Antigravity'], [{ name: 'Zed <script>', title: '' }, 'Zed script'], [{}, 'A connected agent']] as const) {
      const app = standIn({ begin: () => OVER });
      const s = session({ control: app.control, client });
      await s.hello();
      await s.call('begin', { job: 'x' });
      expect(app.sent('begin')[0]!.who, JSON.stringify(client)).toBe(who);
      await s.end();
    }
  });

  it('turns away what is not a job or not a list of actions, and asks the app for nothing', async () => {
    const app = standIn({ begin: () => SCREEN });
    const s = session({ control: app.control });
    for (const args of [{}, { job: '' }, { job: '   ' }, { job: 7 }, { job: ['x'] }, { job: null }]) expect(await s.call('begin', args), JSON.stringify(args)).toMatchObject({ error: true, text: 'Say what the job is.' });
    expect(app.calls).toEqual([]);
    await s.call('begin', { job: 'Do it' });
    for (const args of [{}, { actions: [] }, { actions: 'click' }, { actions: { do: 'click' } }, { thought: 'only words' }]) expect(await s.call('act', args), JSON.stringify(args)).toMatchObject({ error: true, text: expect.stringMatching(/Give at least one action/) as string });
    expect(app.sent('led-reply')).toEqual([]);
    await s.end();
  });

  it('takes one job at a time, and none without a begin', async () => {
    const app = standIn({ begin: () => SCREEN, 'led-reply': () => OVER });
    const s = session({ control: app.control });
    expect(await s.call('act', { actions: [{ do: 'done', summary: 'x' }] })).toMatchObject({ error: true, text: 'You lead no job now. Call begin first.' });
    await s.call('begin', { job: 'One' });
    expect((await s.call('begin', { job: 'Two' })).text).toMatch(/You already lead a job/);
    expect(app.sent('begin')).toHaveLength(1);
    await s.call('act', { actions: [{ do: 'done', summary: 'x' }] });
    expect((await s.call('begin', { job: 'Two' })).error).toBe(false);
    await s.end();
  });

  it('a job that could not start, or that the person refused, comes back as an error with their words', async () => {
    const app = standIn({ begin: () => ({ say: 'Bungee is working on a task. Wait for it to finish, or stop it.', over: { status: 'failed', summary: 'Bungee is working on a task. Wait for it to finish, or stop it.' } }) });
    const s = session({ control: app.control });
    expect(await s.call('begin', { job: 'x' })).toEqual({ error: true, picture: false, text: 'The job is over (failed). Bungee is working on a task. Wait for it to finish, or stop it. Tell the person.' });
    // No job was begun, so the next one can be.
    expect((await s.call('act', { actions: [{ do: 'done', summary: 'x' }] })).text).toMatch(/Call begin first/);
    await s.end();
  });

  it('passes on a picture of the window, and a question for the person', async () => {
    const app = standIn({ begin: () => ({ ...SCREEN, png: 'aGVsbG8=' }), 'led-reply': () => ({ say: 'Which file?', over: { status: 'needs-person', summary: 'Which file?', question: 'Which file?' } }) });
    const s = session({ control: app.control });
    expect((await s.call('begin', { job: 'x' })).picture).toBe(true);
    expect(await s.call('act', { actions: [{ do: 'ask', question: 'Which file?' }] })).toMatchObject({ error: false, text: 'The job is over (needs-person). Which file? Ask the person, then call begin with the job and their answer.' });
    await s.end();
  });
});

describe('do_task, look, list_apps, status, snap_back and stop', () => {
  it('do_task hands over the words, the app and the preview, and says how it went', async () => {
    const app = standIn({ run: () => ({ kind: 'model', result: { status: 'done', summary: 'Renamed 3 files.' } }), subscribe: () => true });
    const s = session({ control: app.control });
    expect(await s.call('do_task', { task: 'Rename them', app: 'Files', preview: true })).toMatchObject({ error: false, text: 'Renamed 3 files. (done)' });
    expect(app.sent('run')).toEqual([{ text: 'Rename them', app: 'Files', preview: true }]);
    for (const args of [{}, { task: '' }, { task: 3 }]) expect(await s.call('do_task', args), JSON.stringify(args)).toMatchObject({ error: true, text: 'Say what to do.' });
    expect(app.sent('run')).toHaveLength(1);
    await s.end();
  });

  it('do_task tells every ending apart: failed, a question, steered, and refused with the way round it', async () => {
    const endings: [unknown, boolean, RegExp][] = [
      [{ kind: 'model', result: { status: 'failed', summary: 'The button is not there.' } }, true, /^The button is not there\. \(failed\)$/],
      [{ kind: 'instant', result: { status: 'done-unconfirmed', summary: 'Done, but I could not see it change anything.' } }, false, /\(done-unconfirmed\)$/],
      [{ kind: 'model', result: { status: 'needs-person', summary: 'Which one?', question: 'Which one?' } }, false, /^Which one\? \(needs-person\) Ask the person, then call do_task with their answer\.$/],
      [{ kind: 'model', result: { status: 'stopped', summary: 'Stopped.' } }, true, /\(stopped\)$/],
      [{ kind: 'steered' }, false, /change of course/],
      [{ kind: 'stopped' }, false, /^Stopped\.$/],
      [{ kind: 'refused', message: 'No model is set up.' }, true, /^No model is set up\. You can do this job yourself: call begin\.$/],
    ];
    for (const [answer, error, words] of endings) {
      const app = standIn({ run: () => answer, subscribe: () => true });
      const s = session({ control: app.control });
      const r = await s.call('do_task', { task: 'x' });
      expect(r.error, JSON.stringify(answer)).toBe(error);
      expect(r.text, JSON.stringify(answer)).toMatch(words);
      await s.end();
    }
  });

  it('look shows the window, with a picture only when asked, and says why when there is none', async () => {
    const app = standIn({ look: () => ({ text: 'App: Notes\ne1 button "New"' }), screenshot: () => ({ refused: 'The person has turned screenshots off in Bungee.' }) });
    const s = session({ control: app.control });
    expect(await s.call('look')).toEqual({ error: false, picture: false, text: 'App: Notes\ne1 button "New"' });
    expect(app.sent('screenshot')).toEqual([]);
    const refused = await s.call('look', { app: 'Notes', picture: true });
    expect(refused.text).toMatch(/No picture: The person has turned screenshots off in Bungee\.$/);
    expect(app.sent('look')).toEqual([{}, { app: 'Notes' }]);
    await s.end();
  });

  it('list_apps and status put what the app says in plain words', async () => {
    const app = standIn({
      apps: () => [{ name: 'Notes', appId: 'com.example.notes', frontmost: true }, { name: 'Files', appId: 'com.example.files', frontmost: false }],
      status: () => ({ version: '0.1.0', busy: true, state: 'Thinking', mode: 'preview', asking: [{ action: 'Click “Send”' }], model: { label: 'a model', problem: null } }),
      permissions: () => ({ accessibility: 'denied', screenRecording: 'not-determined' }),
    });
    const s = session({ control: app.control });
    expect((await s.call('list_apps')).text).toBe('Notes (com.example.notes), in front\nFiles (com.example.files)');
    const status = (await s.call('status')).text;
    expect(status).toMatch(/Bungee 0\.1\.0 is open and working: Thinking\./);
    expect(status).toMatch(/waiting for the person to answer: Click “Send”\./);
    expect(status).toMatch(/Not allowed yet: Accessibility and Screen Recording\./);
    expect(status).toMatch(/do_task uses a model\./);
    expect(status).toMatch(/Preview mode/);
    await s.end();
  });

  it('snap_back goes as far as asked, and needs a step number to go back to one', async () => {
    const app = standIn({ 'snap-back': (p) => (p.how === 'step' ? { kind: 'refused', message: 'Bungee is working. Stop it first, then snap back.' } : { kind: 'snap-back', result: { ok: p.how !== 'to', summary: `Snapped back (${String(p.how)}).` } }) });
    const s = session({ control: app.control });
    expect(await s.call('snap_back')).toMatchObject({ error: false, text: 'Snapped back (task).' });
    expect(await s.call('snap_back', { how: 'sideways' })).toMatchObject({ error: false, text: 'Snapped back (task).' });
    expect(await s.call('snap_back', { how: 'step' })).toMatchObject({ error: true, text: 'Bungee is working. Stop it first, then snap back.' });
    expect(await s.call('snap_back', { how: 'to' })).toMatchObject({ error: true, text: 'Say which step to go back to.' });
    expect(await s.call('snap_back', { how: 'to', step: 1.5 })).toMatchObject({ error: true });
    expect(await s.call('snap_back', { how: 'to', step: 2 })).toMatchObject({ error: true, text: 'Snapped back (to).' });
    expect(app.sent('snap-back')).toEqual([{ how: 'task' }, { how: 'task' }, { how: 'step' }, { how: 'to', step: 2 }]);
    await s.end();
  });

  it('stop stops Bungee and ends the job the agent was leading', async () => {
    const app = standIn({ begin: () => SCREEN, stop: () => true });
    const s = session({ control: app.control });
    await s.call('begin', { job: 'x' });
    expect((await s.call('stop')).text).toBe('Stopped.');
    expect(app.sent('stop')).toHaveLength(1);
    expect((await s.call('act', { actions: [{ do: 'click', ref: 'e1' }] })).text).toMatch(/Call begin first/);
    await s.end();
  });
});

describe('when Bungee is closed', () => {
  it('status and stop open nothing', async () => {
    let opened = 0;
    const s = session({ open: async () => (opened++, standIn().control) });
    expect((await s.call('status')).text).toMatch(/Bungee is not open\. The first call that needs it opens it\./);
    expect((await s.call('stop')).text).toBe('Bungee is not running.');
    expect(opened).toBe(0);
    await s.end();
  });

  it('the first tool that needs it opens it, once, and the others use that', async () => {
    let opened = 0;
    const app = standIn({ look: () => ({ text: 'a window' }), apps: () => [] });
    const s = session({ open: async () => (opened++, await new Promise((r) => setTimeout(r, 20)), app.control) });
    const [a, b] = await Promise.all([s.call('look'), s.call('list_apps')]);
    expect(a.text).toBe('a window');
    expect(b.text).toBe('No apps.');
    expect(opened).toBe(1);
    await s.end();
  });

  it('says in the agent’s hearing why it can’t be opened, as an answer and never as a crash', async () => {
    const s = session({ open: async () => Promise.reject(new Unreachable('Bungee is not installed on this computer. Ask the person to run this in a terminal: npx bungee-irci')) });
    for (const [name, args] of [['begin', { job: 'x' }], ['do_task', { task: 'x' }], ['look', {}], ['list_apps', {}], ['snap_back', {}]] as const) expect(await s.call(name, args), name).toMatchObject({ error: true, text: expect.stringMatching(/npx bungee-irci/) as string });
    const none = session();
    expect(await none.call('look')).toMatchObject({ error: true, text: 'Bungee is not open. Ask the person to open Bungee.' });
    await s.end();
    await none.end();
  });
});

describe('an agent that Bungee gave one job to', () => {
  it('has that job and nothing else: no way to start another, look around, snap back or stop', async () => {
    const app = standIn({ 'led-look': () => ({ say: SCREEN.say }), 'led-reply': () => OVER });
    const s = session({ control: app.control, job: 'job-7' });
    const hello = await s.hello();
    expect((hello.result as Json).instructions).toMatch(/one job/);
    const tools = ((await s.ask('tools/list')).result as { tools: { name: string; inputSchema: Json }[] }).tools;
    expect(tools.map((t) => t.name)).toEqual(['begin', 'act', 'result']);
    expect(tools[0]!.inputSchema.properties).toEqual({});
    // Words it sends with begin change nothing: the job is the one Bungee named.
    expect((await s.call('begin', { job: 'Something else entirely' })).text).toMatch(/^You lead this job/);
    expect(app.sent('led-look')).toEqual([{ job: 'job-7' }]);
    expect((await s.call('act', { actions: [{ do: 'done', summary: 'x' }] })).text).toBe('The job is over (done). All done. Stop here.');
    expect(app.sent('led-reply')[0]!.job).toBe('job-7');
    for (const name of ['do_task', 'look', 'list_apps', 'stop', 'snap_back', 'status']) expect(((await s.ask('tools/call', { name, arguments: {} })).error as Json).message, name).toMatch(/Unknown tool/);
    expect(app.calls.map(([m]) => m)).toEqual(['led-look', 'led-reply']);
    await s.end();
  });
});

describe('the protocol itself', () => {
  it('answers junk, unknown methods and unknown tools with errors, and goes on', async () => {
    const app = standIn({ look: () => ({ text: 'a window' }) });
    const s = session({ control: app.control });
    s.raw('this is not JSON');
    s.raw('42');
    s.raw(JSON.stringify({ jsonrpc: '2.0', id: 900 }));
    expect(((await s.ask('resources/list')).error as Json).code).toBe(-32601);
    expect(((await s.ask('tools/call', { name: 'approve', arguments: {} })).error as Json).code).toBe(-32602);
    expect(((await s.ask('tools/call', { name: '__proto__', arguments: {} })).error as Json).message).toMatch(/Unknown tool/);
    expect((await s.ask('ping')).result).toEqual({});
    // Arguments that are not an object count as none.
    expect(((await s.ask('tools/call', { name: 'look', arguments: 'x' })).result as Json).isError).toBeUndefined();
    expect(s.lines.filter((m) => m.error && (m.error as Json).code === -32700)).toHaveLength(1);
    expect(s.lines.filter((m) => m.error && (m.error as Json).code === -32600).length).toBeGreaterThanOrEqual(2);
    expect((await s.call('look')).text).toBe('a window');
    await s.end();
  });

  it('takes several requests on one line, and answers each', async () => {
    const s = session({ control: standIn({ look: () => ({ text: 'a window' }) }).control });
    s.raw(JSON.stringify([{ jsonrpc: '2.0', id: 'a', method: 'ping' }, { jsonrpc: '2.0', id: 'b', method: 'tools/call', params: { name: 'look', arguments: {} } }, { jsonrpc: '2.0', method: 'notifications/initialized' }]));
    await s.end();
    expect(s.lines.map((m) => m.id).sort()).toEqual(['a', 'b']);
  });

  it('stops Bungee when the agent gives up on a call that was doing something, and not on one that only looked', async () => {
    let finish: (v: unknown) => void = () => undefined;
    const app = standIn({ run: () => new Promise((r) => (finish = r)), subscribe: () => true, stop: () => true, look: () => new Promise((r) => setTimeout(() => r({ text: 'a window' }), 30)) });
    const s = session({ control: app.control });
    const looking = s.call('look');
    s.raw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: s.lastId() } }));
    await looking;
    expect(app.sent('stop')).toEqual([]);
    const working = s.call('do_task', { task: 'x' });
    while (!app.sent('run').length) await new Promise((r) => setTimeout(r, 5));
    s.raw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: s.lastId() } }));
    while (!app.sent('stop').length) await new Promise((r) => setTimeout(r, 5));
    finish({ kind: 'model', result: { status: 'stopped', summary: 'Stopped.' } });
    expect((await working).text).toBe('Stopped. (stopped)');
    expect(app.sent('stop')).toHaveLength(1);
    await s.end();
  });

  it('writes nothing but protocol lines, each one whole JSON on a line of its own', async () => {
    const app = standIn({ look: () => ({ text: 'line one\nline two \u2028 "quoted" \\ back' }), begin: () => SCREEN });
    const s = session({ control: app.control });
    await s.hello();
    await s.ask('tools/list');
    expect((await s.call('look')).text).toBe('line one\nline two \u2028 "quoted" \\ back');
    await s.call('begin', { job: 'x' });
    await s.end();
    for (const m of s.lines) expect(m.jsonrpc).toBe('2.0');
    expect(s.lines).toHaveLength(4);
  });
});
