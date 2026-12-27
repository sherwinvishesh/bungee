// Bungee's MCP server. A coding agent (Claude Code, Codex, Antigravity or any MCP client) uses this
// computer through Bungee, in one of two ways:
//
//   do_task       Bungee does a whole job with its own model, and says how it went.
//   begin, act    The agent leads: it is shown the screen, says what to do next, and is shown the
//                 screen again, exactly as Bungee's own model would be. The job is one task in Bungee.
//
// Either way every step goes through Bungee's gate, journal and check. The server speaks MCP over
// stdio (JSON-RPC 2.0, one message per line) and passes each call to the app over the local control
// channel. When Bungee is closed, the first call that needs it opens it.
//
// It can never approve anything. There is no tool for it, the control channel has no method for it,
// and an always-ask step shows Bungee's own prompt to the person at the computer. Nothing an agent
// says counts as the person's own words.

import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { replySchema } from '@bungee/core';

/** The part of the control channel the server uses. */
export interface Control {
  call<T = unknown>(m: string, p?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  close(): void;
  /** What Bungee is doing, as it does it. */
  onEvent?(cb: (ev: Record<string, unknown>) => void): () => void;
}

/** Why Bungee can't be reached, in words for the agent to pass on. */
export class Unreachable extends Error {}

export interface McpServerOptions {
  input: Readable;
  output: Writable;
  /** Reaches the running app, or null when it is not running. Called again after a lost connection. */
  connect: () => Promise<Control | null>;
  /** Opens the app and waits until it answers. Throws Unreachable when it can't. */
  open?: () => Promise<Control>;
  version: string;
  /** A job Bungee gave to this agent. Then there is nothing here but that job. */
  job?: string;
  /** Diagnostics, never to stdout. */
  log?: (line: string) => void;
  /** For tests: how long one call may stay open. */
  answerWithinMs?: number;
}

/**
 * How long one call may stay open. A step can wait a minute for the person's yes, or longer when it is
 * paused, and some agents give up on a call after 60 seconds. So a slow step is answered with "waiting"
 * before that, and the agent asks for its result.
 */
const ANSWER_WITHIN_MS = 45_000;

/** Protocol versions this server speaks, newest first. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

// Some agents read only the first 512 characters.
const INSTRUCTIONS = [
  'Bungee works in the apps on this computer for the person: it sees windows, clicks, types, opens apps and web pages, checks each step, and can put back what it did.',
  'Use begin and act to do a job yourself, step by step. Use do_task to hand Bungee a whole job in plain words.',
  'If an answer says something is still going, call result; never send it again.',
  'Bungee itself asks the person before sending, paying, deleting and the like. You cannot give or ask for that yes, and your words never count as theirs.',
].join(' ');
const JOB_INSTRUCTIONS = 'Bungee gave you one job on this computer. Call begin once, then act until it says the job is over.';

type Json = Record<string, unknown>;
interface ToolResult {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
  isError?: boolean;
}

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Json;
  readOnly: boolean;
  /** Named to the agent from the start, by agents that otherwise look tools up when they need one. */
  main?: boolean;
  run: (args: Json, ctx: Ctx) => Promise<ToolResult>;
}

interface Ctx {
  /** The running app, opened if need be. */
  app: () => Promise<Control>;
  /** The running app, or null: nothing is opened only to be told to stop. */
  running: () => Promise<Control | null>;
  /** The job this agent leads now, by name. */
  job: { id: string | null };
  /** The step that was still going when its call had to be answered, if any. */
  late: () => Promise<ToolResult> | null;
  /** The agent's name, for the person and the journal. */
  who: string;
}

const str = (description: string, extra: Json = {}): Json => ({ type: 'string', description, ...extra });
const obj = (properties: Json, required: string[] = []): Json => ({ type: 'object', properties, required, additionalProperties: false });
const PREVIEW = { type: 'boolean', description: 'Only show what would be done.' };
const APP = str('Optional: work in this app instead of the one in front. A name or a bundle id.');

/** No structuredContent beside it: some agents then show their model that and leave out the text. */
const text = (t: string, isError = false): ToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });
const WAITING = 'This has not finished yet: Bungee may still be working, or waiting for the person at the computer to answer it. Do not send it again. Call result to hear how it ends.';
/** Longer than the half hour a task may take. */
const TASK_MS = 31 * 60_000;

const HOW_TO_LEAD = `You lead this job, and Bungee is your eyes and hands. Below are the instructions Bungee's own model works by, then the job and the screen. Where they say to reply with JSON, call the tool act with that JSON as its arguments. Each answer of act is the next screen; you do not need look for this job. The job goes on until act says that it is over, so end it yourself with a done, ask or fail action, also when you change your mind.`;

interface ShownView {
  job?: string;
  say: string;
  png?: string;
  over?: { status: string; summary: string; question?: string };
}

/** What the agent is shown: the next screen, or how the job ended. */
function shown(r: ShownView, ctx: Ctx, hired: boolean): ToolResult {
  if (!r.over) return { content: [{ type: 'text', text: r.say }, ...(r.png ? [{ type: 'image' as const, data: r.png, mimeType: 'image/png' }] : [])] };
  ctx.job.id = null;
  const { status, summary, question } = r.over;
  const ok = status === 'done' || status === 'done-unconfirmed' || status === 'previewed' || status === 'needs-person';
  const next = hired ? 'Stop here.' : question ? 'Ask the person, then call begin with the job and their answer.' : 'Tell the person.';
  return text(`The job is over (${status}). ${question ?? summary} ${next}`, !ok);
}

const OUTCOME_OK = new Set(['done', 'done-unconfirmed', 'previewed', 'needs-person']);

interface Outcome {
  kind: string;
  result?: { status?: string; summary?: string; question?: string; ok?: boolean; refused?: string };
  message?: string;
}

/** Said to the agent when a task ended well though part of it was turned down, so a "done" for the rest is not read as all of it. */
const turnedDown = (by: string | undefined, status: string): string =>
  !OUTCOME_OK.has(status) ? '' : by === 'person' ? ' The person said no to one step of it, so that step was not done. Do not try that step another way; tell the person.' : by === 'rules' ? ' Bungee never does one step of it, so that step was not done. Tell the person.' : '';

function outcome(o: Outcome): ToolResult {
  if (o.kind === 'refused') return text(o.message ?? 'Bungee did not do it.', true);
  if (o.kind === 'steered') return text('Bungee was already working, so it took this as a change of course for that task.');
  if (o.kind === 'stopped') return text('Stopped.');
  const r = o.result;
  if (!r) return text('Done.');
  const status = r.status ?? (r.ok === false ? 'failed' : 'done');
  // A short command the person said no to ends as stopped, in words meant for them ("You said no to…").
  // The agent is not that person: it is told who said no, and not to try another way.
  if (status === 'stopped' && r.refused === 'person') return text(`The person at the computer did not allow this, so it was not done: ${r.summary ?? ''} Do not try it another way; tell them. (stopped)`, true);
  return text(`${r.question ?? r.summary ?? ''} (${status})${r.question ? ' Ask the person, then call do_task with their answer.' : ''}${turnedDown(r.refused, status)}`.trim(), !OUTCOME_OK.has(status));
}

const BEGIN: Tool = {
  name: 'begin',
  title: 'Begin a job',
  description: 'Begin a job on this computer that you lead, step by step: anything in an app, a window or a website the person has open. Answers with how to work and the first screen. Then call act.',
  inputSchema: obj({ job: str('The whole job, in the words of the person where you have them.'), app: APP, preview: PREVIEW }, ['job']),
  readOnly: false,
  main: true,
  run: async (a, ctx) => {
    if (typeof a.job !== 'string' || !a.job.trim()) return text('Say what the job is.', true);
    if (ctx.job.id) return text('You already lead a job. End it first: call act with a done or fail action.', true);
    const c = await ctx.app();
    const r = await c.call<ShownView>('begin', { text: a.job, who: ctx.who, ...(typeof a.app === 'string' && a.app ? { app: a.app } : {}), ...(a.preview === true ? { preview: true } : {}) }, TASK_MS);
    if (!r.over) ctx.job.id = r.job ?? null;
    return shown(r.over ? r : { ...r, say: `${HOW_TO_LEAD}\n\n${r.say}` }, ctx, false);
  },
};

const ACT: Tool = {
  name: 'act',
  title: 'Take the next steps',
  description: 'In the job you began: say what you think, then one to eight actions. Bungee does them, checks them, and answers with the next screen, or with the end of the job.',
  inputSchema: replySchema({ drag: true }),
  readOnly: false,
  main: true,
  run: async (a, ctx) => {
    if (!ctx.job.id) return text('You lead no job now. Call begin first.', true);
    if (!Array.isArray(a.actions) || !a.actions.length) return text('Give at least one action, for example {"do":"done","summary":"..."}.', true);
    return shown(await (await ctx.app()).call<ShownView>('led-reply', { job: ctx.job.id, reply: JSON.stringify(a) }, TASK_MS), ctx, false);
  },
};

const RESULT: Tool = {
  name: 'result',
  title: 'Hear how it ended',
  description: 'The outcome of what was still going when it was answered: a task of Bungee’s own, or a step that waits for the person. Call it again if it is still going.',
  inputSchema: obj({}),
  readOnly: true,
  run: async (_a, ctx) => (await ctx.late()) ?? text('Nothing is still going.'),
};

const TOOLS: Tool[] = [
  BEGIN,
  ACT,
  {
    name: 'do_task',
    title: 'Hand Bungee a whole job',
    description: 'Give Bungee a whole job in plain words, for example "In Calculator, work out 12 × 7 and tell me the result". Bungee does it by itself with the model the person chose, and answers with what came of it. Short commands such as "scroll down" or "open TextEdit" need no model. While it works, a second call changes its course.',
    inputSchema: obj({ task: str('What to do.'), app: APP, preview: PREVIEW }, ['task']),
    readOnly: false,
    main: true,
    run: async (a, ctx) => {
      if (typeof a.task !== 'string' || !a.task.trim()) return text('Say what to do.', true);
      const o = await (await ctx.app()).call<Outcome>('run', { text: a.task, ...(typeof a.app === 'string' && a.app ? { app: a.app } : {}), ...(a.preview === true ? { preview: true } : {}) }, TASK_MS);
      const said = outcome(o);
      return o.kind === 'refused' ? text(`${o.message ?? ''} You can do this job yourself: call begin.`.trim(), true) : said;
    },
  },
  {
    name: 'look',
    title: 'Look at the screen',
    description: 'See the window in front, or an app’s, without beginning a job: what is in it as a list, and a picture if you ask for one. Apps the person excluded are never shown.',
    inputSchema: obj({ app: APP, picture: { type: 'boolean', description: 'Also send a picture of the window, when the person allows pictures.' } }),
    readOnly: true,
    run: async (a, ctx) => {
      const c = await ctx.app();
      const at = typeof a.app === 'string' && a.app ? { app: a.app } : {};
      const r = await c.call<{ text: string }>('look', at, 15_000);
      if (a.picture !== true) return text(r.text);
      const p = await c.call<{ png?: string; refused?: string }>('screenshot', at, 20_000);
      return p.png ? { content: [{ type: 'text', text: r.text }, { type: 'image', data: p.png, mimeType: 'image/png' }] } : text(`${r.text}\n\nNo picture: ${p.refused ?? 'it could not be taken.'}`);
    },
  },
  {
    name: 'list_apps',
    title: 'List open apps',
    description: 'The apps that are open, apart from Bungee and apps Bungee does not look inside.',
    inputSchema: obj({}),
    readOnly: true,
    run: async (_a, ctx) => {
      const apps = await (await ctx.app()).call<{ name: string; appId: string; frontmost: boolean }[]>('apps', {}, 8000);
      return text(apps.map((x) => `${x.name} (${x.appId})${x.frontmost ? ', in front' : ''}`).join('\n') || 'No apps.');
    },
  },
  RESULT,
  {
    name: 'stop',
    title: 'Stop Bungee',
    description: 'Stop whatever Bungee is doing, at once.',
    inputSchema: obj({}),
    readOnly: false,
    run: async (_a, ctx) => {
      const c = await ctx.running();
      if (!c) return text('Bungee is not running.');
      await c.call('stop', {}, 10_000);
      ctx.job.id = null;
      return text('Stopped.');
    },
  },
  {
    name: 'snap_back',
    title: 'Snap back',
    description: 'Put back what the last job changed: all of it, only its last step, or back to just after a step number.',
    inputSchema: obj({ how: { type: 'string', enum: ['task', 'step', 'to'] }, step: { type: 'integer', minimum: 0 } }),
    readOnly: false,
    run: async (a, ctx) => {
      const how = a.how === 'step' || a.how === 'to' ? a.how : 'task';
      if (how === 'to' && (typeof a.step !== 'number' || !Number.isInteger(a.step))) return text('Say which step to go back to.', true);
      const out = await (await ctx.app()).call<Outcome>('snap-back', { how, ...(how === 'to' ? { step: a.step } : {}) }, 5 * 60_000);
      return out.kind === 'refused' ? text(out.message ?? 'Bungee could not snap back.', true) : text(out.result?.summary ?? 'Snapped back.', out.result?.ok === false);
    },
  },
  {
    name: 'status',
    title: 'Status',
    description: 'Whether Bungee is open and ready, what it is doing, and what the person still has to turn on.',
    inputSchema: obj({}),
    readOnly: true,
    run: async (_a, ctx) => {
      const c = await ctx.running();
      if (!c) return text('Bungee is not open. The first call that needs it opens it.');
      const s = await c.call<{ busy?: boolean; state?: string; mode?: string; version?: string; model?: { label?: string; problem?: string | null } | null; asking?: { action: string }[] }>('status', {}, 5000);
      const p = await c.call<Record<string, string>>('permissions', {}, 5000).catch((): Record<string, string> => ({}));
      const off = Object.entries({ accessibility: 'Accessibility', screenRecording: 'Screen Recording' }).filter(([k]) => p[k] === 'denied' || p[k] === 'not-determined').map(([, v]) => v);
      return text(
        [
          `Bungee ${s.version ?? ''} is open and ${s.busy ? `working: ${s.state ?? ''}` : 'ready'}.`,
          s.asking?.length ? `It is waiting for the person to answer: ${s.asking.map((x) => x.action).join(', ')}.` : '',
          off.length ? `Not allowed yet: ${off.join(' and ')}. The person turns it on for Bungee in System Settings, under Privacy & Security.` : '',
          s.model?.problem ? `do_task can only run short commands, because: ${s.model.problem} begin and act work without a model.` : s.model?.label ? `do_task uses ${s.model.label}.` : '',
          s.mode === 'preview' ? 'It is in Preview mode, so it only shows what it would do.' : '',
        ].filter(Boolean).join('\n'),
      );
    },
  },
];

/** The two tools of an agent that Bungee gave a job to. The job is known, so begin asks for nothing. */
const JOB_TOOLS = (job: string): Tool[] => [
  {
    ...BEGIN,
    description: 'Begin the job Bungee gave you. Answers with how to work, the job and the first screen. Then call act.',
    inputSchema: obj({}),
    run: async (_a, ctx) => {
      const r = await (await ctx.app()).call<ShownView>('led-look', { job }, TASK_MS);
      return shown(r.over ? r : { ...r, say: `${HOW_TO_LEAD}\n\n${r.say}` }, ctx, true);
    },
  },
  {
    ...ACT,
    run: async (a, ctx) => {
      if (!Array.isArray(a.actions) || !a.actions.length) return text('Give at least one action, for example {"do":"done","summary":"..."}.', true);
      return shown(await (await ctx.app()).call<ShownView>('led-reply', { job, reply: JSON.stringify(a) }, TASK_MS), ctx, true);
    },
  },
  RESULT,
];

export function toolList(tools: readonly Tool[] = TOOLS): Json[] {
  return tools.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { title: t.title, readOnlyHint: t.readOnly, openWorldHint: false, ...(t.readOnly ? {} : { destructiveHint: false }) },
    ...(t.main ? { _meta: { 'anthropic/alwaysLoad': true } } : {}),
  }));
}

/** The agent's name as people know it, from the name its client gives. */
function nameOf(client: unknown): string {
  const n = client && typeof client === 'object' ? (client as { name?: unknown; title?: unknown }) : {};
  const said = typeof n.title === 'string' && n.title ? n.title : typeof n.name === 'string' ? n.name : '';
  const known = [/claude/i, /codex/i, /antigravity|agy/i].findIndex((x) => x.test(said));
  return ['Claude Code', 'Codex', 'Antigravity'][known] ?? (said.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40) || 'A connected agent');
}

/** Serves MCP on the given streams until the input ends. */
export async function serveMcp(o: McpServerOptions): Promise<void> {
  const log = o.log ?? (() => undefined);
  const tools = o.job ? JOB_TOOLS(o.job) : TOOLS;
  const job: Ctx['job'] = { id: null };
  let who = 'A connected agent';
  let control: Control | null = null;
  let connecting: Promise<Control | null> | null = null;
  let opening: Promise<Control> | null = null;

  /** What Bungee's own task has done so far, for an agent that has to wait for it. */
  let soFar: string[] = [];
  let onStep: ((line: string) => void) | null = null;
  const use = (c: Control): Control => {
    control = c;
    c.onEvent?.((ev) => {
      const e = ev.ev === 'engine' ? (ev.e as Json | undefined) : undefined;
      if (e?.type !== 'step' || typeof e.described !== 'string' || (e.status !== 'done' && e.status !== 'failed')) return;
      const line = `${typeof e.label === 'string' ? e.label : e.described}${e.status === 'failed' ? ' (did not work)' : ''}`;
      soFar.push(line);
      onStep?.(line);
    });
    return c;
  };

  const running = async (): Promise<Control | null> => {
    if (control) return control;
    connecting ??= o.connect().then((c) => c && use(c), () => null);
    const c = await connecting;
    connecting = null;
    return c;
  };

  const app = async (): Promise<Control> => {
    const c = await running();
    if (c) return c;
    if (!o.open) throw new Unreachable('Bungee is not open. Ask the person to open Bungee.');
    opening ??= o.open().then(use).finally(() => (opening = null));
    return opening;
  };

  const send = (msg: Json) => o.output.write(`${JSON.stringify(msg)}\n`);
  const reply = (id: unknown, result: unknown) => send({ jsonrpc: '2.0', id, result });
  const fail = (id: unknown, code: number, message: string) => send({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

  /** A step whose call was answered before it ended. */
  let late: { ends: Promise<ToolResult>; over: boolean; tool: string } | null = null;

  /** The step's own result, or word that it is still waiting, whichever comes in time. */
  const inTime = async (ends: Promise<ToolResult>, tool: string): Promise<ToolResult> => {
    let timer: NodeJS.Timeout | undefined;
    const tooLong = new Promise<null>((r) => {
      timer = setTimeout(() => r(null), o.answerWithinMs ?? ANSWER_WITHIN_MS);
    });
    const ended = await Promise.race([ends, tooLong]);
    clearTimeout(timer);
    if (ended) {
      if (late?.ends === ends) late = null;
      return ended;
    }
    if (late?.ends !== ends) {
      const mine = { ends, over: false, tool };
      late = mine;
      void ends.then(() => (mine.over = true));
    }
    return text(`${WAITING}${soFar.length ? ` So far: ${soFar.slice(-6).join('; ')}.` : ''}`);
  };

  const callTool = async (params: Json): Promise<ToolResult> => {
    const tool = tools.find((t) => t.name === params.name);
    if (!tool) throw Object.assign(new Error(`Unknown tool ${String(params.name)}.`), { rpc: -32602 });
    const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? (params.arguments as Json) : {};
    // Looking takes no time worth speaking of, and stop has to get through whatever else is going on.
    if (tool.readOnly || tool.name === 'stop') return runTool(tool, args);
    // New words for a task of Bungee's own go to that task.
    const steers = tool.name === 'do_task' && late?.tool === 'do_task';
    if (late && !late.over && !steers) return text(`What you asked before has not finished, so this was not sent. ${WAITING}`, true);
    if (steers && late && !late.over) return runTool(tool, args);
    if (tool.name === 'do_task') {
      soFar = [];
      const token = (params._meta as Json | undefined)?.progressToken;
      let n = 0;
      onStep = token === undefined ? null : (line) => send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: ++n, message: line } });
      await running().then((c) => c?.call('subscribe')).catch(() => undefined);
    }
    const ended = await inTime(runTool(tool, args), tool.name);
    // Progress may only be told of a call that is still open.
    onStep = null;
    return ended;
  };

  const runTool = async (tool: Tool, args: Json): Promise<ToolResult> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await tool.run(args, { app, running, who, job, late: () => (late ? inTime(late.ends, late.tool) : null) });
      } catch (e) {
        const code = (e as { code?: string }).code;
        // The app went away (or restarted): reach it again once. A job it was doing is gone.
        if (control && code === 'closed') {
          control.close();
          control = null;
          job.id = null;
          // Looking twice is harmless. A step that was already sent may have happened, so it is not sent
          // again, and it is not reported as if nothing had been done.
          const again = tool.readOnly || (e as { unsent?: boolean }).unsent === true;
          if (again && attempt === 0 && tool.name !== 'act') continue;
          if (!again || tool.name === 'act') return text('Bungee closed during this, so it may or may not have happened, and the job is over. Look before doing anything else.', true);
        }
        return text(e instanceof Error ? e.message : String(e), true);
      }
    }
  };

  /** Calls that are not answered yet, by their id: the person pressing Escape in the agent stops Bungee too. */
  const open = new Map<unknown, string>();

  const handle = async (msg: Json): Promise<void> => {
    const { id, method } = msg;
    const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Json;
    const isRequest = id !== undefined && id !== null;
    if (typeof method !== 'string') {
      // A response to a request we never send, or junk.
      if (isRequest && !('result' in msg) && !('error' in msg)) fail(id, -32600, 'Invalid request.');
      return;
    }
    if (!isRequest) {
      const cancelled = method === 'notifications/cancelled' ? open.get(params.requestId) : undefined;
      const works = cancelled !== undefined && (cancelled === 'result' ? late !== null && !late.over : !tools.find((t) => t.name === cancelled)?.readOnly);
      if (works) await running().then((c) => c?.call('stop', {}, 10_000)).catch(() => undefined);
      return;
    }
    switch (method) {
      case 'initialize': {
        const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        const version = (PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
        who = nameOf(params.clientInfo);
        reply(id, { protocolVersion: version, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'bungee', title: 'Bungee', version: o.version }, instructions: o.job ? JOB_INSTRUCTIONS : INSTRUCTIONS });
        return;
      }
      case 'ping':
        reply(id, {});
        return;
      case 'tools/list':
        reply(id, { tools: toolList(tools) });
        return;
      case 'tools/call':
        open.set(id, String(params.name));
        try {
          reply(id, await callTool(params));
        } catch (e) {
          fail(id, (e as { rpc?: number }).rpc ?? -32603, e instanceof Error ? e.message : String(e));
        } finally {
          open.delete(id);
        }
        return;
      default:
        fail(id, -32601, `Method not found: ${method}`);
    }
  };

  const rl = createInterface({ input: o.input, crlfDelay: Infinity });
  const pending = new Set<Promise<void>>();
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      fail(null, -32700, 'Parse error.');
      continue;
    }
    const batch = Array.isArray(msg) ? msg : [msg];
    for (const m of batch) {
      if (!m || typeof m !== 'object') {
        fail(null, -32600, 'Invalid request.');
        continue;
      }
      const p = handle(m as Json).catch((e: unknown) => log(`mcp: ${e instanceof Error ? e.message : String(e)}`));
      pending.add(p);
      void p.finally(() => pending.delete(p));
    }
  }
  await Promise.all(pending);
  // Assigned inside the callbacks above, which the compiler does not follow.
  (control as Control | null)?.close();
}
