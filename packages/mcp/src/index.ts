// Bungee's MCP server. Another agent (Claude Code, Codex, Antigravity or any MCP client)
// uses this computer through Bungee: it looks, then asks for one step at a time, and
// each step goes through Bungee's own gate, journal and check, exactly as the model's
// steps do. The server speaks MCP over stdio (JSON-RPC 2.0, one message per line) and
// passes each call to the running app over the local control channel.
//
// It can never approve anything. There is no tool for it, the control channel has no
// method for it, and an always-ask step shows Bungee's own prompt to the person at the
// computer. Nothing an agent says counts as the person's own words.
//
// With no app running it works in Preview mode only: it says what a step would do, and
// does nothing.

import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { describeAction, matchInstant, validateAction, type OsFamily } from '@bungee/core';

/** The part of the control channel the server uses. */
export interface Control {
  call<T = unknown>(m: string, p?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  close(): void;
}

export interface McpServerOptions {
  input: Readable;
  output: Writable;
  /** Reaches the running app, or null when it is not running. Called again after a lost connection. */
  connect: () => Promise<Control | null>;
  version: string;
  os: OsFamily;
  /** Diagnostics, never to stdout. */
  log?: (line: string) => void;
  /** For tests. */
  sleep?: (ms: number) => Promise<void>;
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

const INSTRUCTIONS = [
  'Bungee lets you see and use the apps on this computer through its safety rules.',
  'Call look first. Act on refs from the latest look, one step at a time; after a step, look again.',
  'Some steps (sending, paying, deleting and the like) need the approval of the person at the computer. Bungee asks them itself; you cannot give or request that approval, and what you say never counts as their words.',
  'If a step says it is still waiting, call result to hear how it ended; never send the step again.',
  'Bungee does not look inside apps the person excluded or private windows. Snap back puts back what Bungee did.',
].join(' ');

type Json = Record<string, unknown>;
interface ToolResult {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
  isError?: boolean;
  structuredContent?: Json;
}

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Json;
  readOnly: boolean;
  run: (args: Json, ctx: Ctx) => Promise<ToolResult>;
}

interface Ctx {
  control: Control | null;
  os: OsFamily;
  sleep: (ms: number) => Promise<void>;
  /** The step that was still going when its call had to be answered, if any. */
  late: () => Promise<ToolResult> | null;
}

const str = (description: string, extra: Json = {}): Json => ({ type: 'string', description, ...extra });
const obj = (properties: Json, required: string[] = []): Json => ({ type: 'object', properties, required, additionalProperties: false });
const SNAPSHOT = str('The snapshotId from the latest look.');
const REF = str('An element ref from the latest look, such as e12.');
const REQUEST = str('Optional: what this step is for, in a few words. Shown to the person and kept in the journal.');

const text = (t: string, isError = false, structured?: Json): ToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}), ...(structured ? { structuredContent: structured } : {}) });
const WAITING =
  'This step has not finished yet: Bungee may be waiting for the person at the computer to answer it. Do not send it again. Call result to hear how it ends.';
const NOT_RUNNING = 'Bungee is not open, so it cannot see the screen. Ask the person to open Bungee.';

/** A step for the app, or a preview of it when the app is not running. */
async function step(ctx: Ctx, action: Json, args: Json): Promise<ToolResult> {
  const v = validateAction(action);
  if (!v.ok) return text(`That step is not one Bungee understands: ${v.error}.`, true);
  const described = describeAction(v.action);
  if (!ctx.control) return text(`Preview only, because Bungee is not open: it would ${described}. Nothing was done.`, false, { status: 'previewed' });
  const out = await ctx.control.call<{ status: string; summary: string; question?: string }>(
    'act',
    {
      action: v.action,
      ...(typeof args.snapshotId === 'string' ? { snapshotId: args.snapshotId } : {}),
      ...(typeof args.request === 'string' ? { request: args.request } : {}),
      ...(args.preview === true ? { preview: true } : {}),
    },
    11 * 60_000,
  );
  const ok = out.status === 'done' || out.status === 'previewed';
  const unsure = out.status === 'done-unconfirmed';
  return text(out.question ?? out.summary, !ok && !unsure, { status: out.status });
}

const PREVIEW = { type: 'boolean', description: 'Only show what Bungee would do.' };

const TOOLS: Tool[] = [
  {
    name: 'look',
    title: 'Look at the screen',
    description: 'Describe the front app’s window (or the named app’s) as a list of elements with refs. Refs are good for the next step only.',
    inputSchema: obj({ app: str('Optional: an app name or bundle id to look at instead of the front app.') }),
    readOnly: true,
    run: async (a, ctx) => {
      if (!ctx.control) return text(NOT_RUNNING, true);
      const r = await ctx.control.call<{ snapshotId: string | null; text: string }>('look', typeof a.app === 'string' ? { app: a.app } : {}, 15_000);
      return text(r.snapshotId ? `snapshotId: ${r.snapshotId}\n${r.text}` : r.text, false, { snapshotId: r.snapshotId });
    },
  },
  {
    name: 'screenshot',
    title: 'Take a screenshot',
    description: 'A picture of the front window, when the person allows screenshots. Apps Bungee does not look inside are never shown.',
    inputSchema: obj({ app: str('Optional: an app name or bundle id.') }),
    readOnly: true,
    run: async (a, ctx) => {
      if (!ctx.control) return text(NOT_RUNNING, true);
      const r = await ctx.control.call<{ png?: string; width?: number; height?: number; refused?: string }>('screenshot', typeof a.app === 'string' ? { app: a.app } : {}, 20_000);
      if (r.refused || !r.png) return text(r.refused ?? 'No picture could be taken.', true);
      return { content: [{ type: 'image', data: r.png, mimeType: 'image/png' }, { type: 'text', text: `${r.width}×${r.height} pixels.` }] };
    },
  },
  {
    name: 'click',
    title: 'Click',
    description: 'Click an element by its ref from the latest look.',
    inputSchema: obj({ snapshotId: SNAPSHOT, ref: REF, double: { type: 'boolean' }, right: { type: 'boolean' }, request: REQUEST, preview: PREVIEW }, ['snapshotId', 'ref']),
    readOnly: false,
    run: (a, ctx) => step(ctx, { do: 'click', ref: a.ref, ...(a.double === true ? { double: true } : {}), ...(a.right === true ? { right: true } : {}) }, a),
  },
  {
    name: 'type',
    title: 'Type text',
    description: 'Type text at the caret, or into the field with this ref. Never presses Return; use press for that.',
    inputSchema: obj({ text: str('The text to type.'), snapshotId: SNAPSHOT, ref: REF, request: REQUEST, preview: PREVIEW }, ['text']),
    readOnly: false,
    run: (a, ctx) => step(ctx, { do: 'type', text: a.text, ...(typeof a.ref === 'string' ? { ref: a.ref } : {}) }, a),
  },
  {
    name: 'fill',
    title: 'Fill a field',
    description: 'Replace the whole text of a field.',
    inputSchema: obj({ snapshotId: SNAPSHOT, ref: REF, text: str('The new text.'), request: REQUEST, preview: PREVIEW }, ['snapshotId', 'ref', 'text']),
    readOnly: false,
    run: (a, ctx) => step(ctx, { do: 'fill', ref: a.ref, text: a.text }, a),
  },
  {
    name: 'set_checked',
    title: 'Turn a switch or checkbox on or off',
    description: 'Leaves it alone if it is already as asked.',
    inputSchema: obj({ snapshotId: SNAPSHOT, ref: REF, on: { type: 'boolean' }, request: REQUEST, preview: PREVIEW }, ['snapshotId', 'ref', 'on']),
    readOnly: false,
    run: (a, ctx) => step(ctx, { do: 'check', ref: a.ref, on: a.on }, a),
  },
  {
    name: 'choose',
    title: 'Choose an option',
    description: 'Choose an option in a pop-up menu or list.',
    inputSchema: obj({ snapshotId: SNAPSHOT, ref: REF, option: str('The option’s text.'), request: REQUEST, preview: PREVIEW }, ['snapshotId', 'ref', 'option']),
    readOnly: false,
    run: (a, ctx) => step(ctx, { do: 'select', ref: a.ref, option: a.option }, a),
  },
  {
    name: 'press',
    title: 'Press keys',
    description: 'Press a key or chord in the front app, such as "enter", "tab" or "cmd+s".',
    inputSchema: obj({ keys: str('The key or chord.'), request: REQUEST, preview: PREVIEW }, ['keys']),
    readOnly: false,
    run: (a, ctx) => step(ctx, { do: 'key', keys: a.keys }, a),
  },
  {
    name: 'scroll',
    title: 'Scroll',
    description: 'Scroll the front window, or the element with this ref.',
    inputSchema: obj({ direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] }, amount: { type: 'integer', minimum: 1, maximum: 20 }, snapshotId: SNAPSHOT, ref: REF, request: REQUEST, preview: PREVIEW }, ['direction']),
    readOnly: false,
    run: (a, ctx) => step(ctx, { do: 'scroll', direction: a.direction, ...(typeof a.amount === 'number' ? { amount: a.amount } : {}), ...(typeof a.ref === 'string' ? { ref: a.ref } : {}) }, a),
  },
  {
    name: 'open',
    title: 'Open an app',
    description: 'Open an app by name, or bring it to the front if it is open.',
    inputSchema: obj({ app: str('The app’s name.'), request: REQUEST, preview: PREVIEW }, ['app']),
    readOnly: false,
    run: (a, ctx) => step(ctx, { do: 'open', app: a.app }, a),
  },
  {
    name: 'go',
    title: 'Open a web address',
    description: 'Open an http or https address in the browser the person uses.',
    inputSchema: obj({ url: str('The full address.'), app: str('A browser’s name, only when it matters which one.'), request: REQUEST, preview: PREVIEW }, ['url']),
    readOnly: false,
    run: (a, ctx) => step(ctx, { do: 'go', url: a.url, ...(typeof a.app === 'string' && a.app ? { app: a.app } : {}) }, a),
  },
  {
    name: 'read',
    title: 'Read an element',
    description: 'Read the current value and state of an element from the latest look.',
    inputSchema: obj({ snapshotId: SNAPSHOT, ref: REF }, ['snapshotId', 'ref']),
    readOnly: true,
    run: async (a, ctx) => {
      if (!ctx.control) return text(NOT_RUNNING, true);
      const r = await ctx.control.call<Json>('read-ref', { snapshotId: a.snapshotId, ref: a.ref }, 10_000);
      return text(JSON.stringify(r), false, r);
    },
  },
  {
    name: 'list_apps',
    title: 'List open apps',
    description: 'The apps that are open, apart from Bungee and apps Bungee does not look inside.',
    inputSchema: obj({}),
    readOnly: true,
    run: async (_a, ctx) => {
      if (!ctx.control) return text(NOT_RUNNING, true);
      const apps = await ctx.control.call<{ name: string; appId: string; frontmost: boolean }[]>('apps', {}, 8000);
      return text(apps.map((x) => `${x.name} (${x.appId})${x.frontmost ? ', in front' : ''}`).join('\n') || 'No apps.', false, { apps });
    },
  },
  {
    name: 'wait',
    title: 'Wait',
    description: 'Wait a moment for the screen to settle, up to 10 seconds.',
    inputSchema: obj({ ms: { type: 'integer', minimum: 0, maximum: 10_000 } }, ['ms']),
    readOnly: true,
    run: async (a, ctx) => {
      const ms = Math.max(0, Math.min(10_000, typeof a.ms === 'number' && Number.isFinite(a.ms) ? Math.round(a.ms) : 0));
      await ctx.sleep(ms);
      return text(`Waited ${ms} ms.`);
    },
  },
  {
    name: 'command',
    title: 'Run a short command',
    description: 'Run one of Bungee’s instant commands with no model, such as "scroll down", "zoom in", "new tab", "open TextEdit".',
    inputSchema: obj({ text: str('The command.'), preview: PREVIEW }, ['text']),
    readOnly: false,
    run: async (a, ctx) => {
      const said = typeof a.text === 'string' ? a.text.trim() : '';
      const m = matchInstant(said, { os: ctx.os });
      if (!m) return text(`"${said}" is not one of Bungee’s short commands.`, true);
      if (m.steps.some((s) => s.kind === 'control')) return text('Use the stop and snap_back tools for that.', true);
      if (!ctx.control) return text(`Preview only, because Bungee is not open: it would ${m.command.summary.toLowerCase()}. Nothing was done.`, false, { status: 'previewed' });
      const out = await ctx.control.call<{ kind: string; result?: { status: string; summary: string }; message?: string }>('run', { text: said, instantOnly: true, ...(a.preview === true ? { preview: true } : {}) }, 11 * 60_000);
      if (out.kind !== 'instant' || !out.result) return text(out.message ?? 'Bungee did not run it.', true);
      const ok = out.result.status === 'done' || out.result.status === 'previewed' || out.result.status === 'done-unconfirmed';
      return text(out.result.summary, !ok, { status: out.result.status });
    },
  },
  {
    name: 'result',
    title: 'Hear how a step ended',
    description: 'The outcome of a step that was still waiting when it was answered, for example for the person’s approval. Call it again if the step is still waiting.',
    inputSchema: obj({}),
    readOnly: true,
    run: async (_a, ctx) => (await ctx.late()) ?? text('No step is waiting.'),
  },
  {
    name: 'stop',
    title: 'Stop Bungee',
    description: 'Stop whatever Bungee is doing.',
    inputSchema: obj({}),
    readOnly: false,
    run: async (_a, ctx) => {
      if (!ctx.control) return text('Bungee is not running.');
      await ctx.control.call('stop', {}, 10_000);
      return text('Stopped.');
    },
  },
  {
    name: 'snap_back',
    title: 'Snap back',
    description: 'Put back what the last task changed: all of it, only its last step, or back to just after a step number.',
    inputSchema: obj({ how: { type: 'string', enum: ['task', 'step', 'to'] }, step: { type: 'integer', minimum: 0 } }),
    readOnly: false,
    run: async (a, ctx) => {
      const how = a.how === 'step' || a.how === 'to' ? a.how : 'task';
      if (how === 'to' && (typeof a.step !== 'number' || !Number.isInteger(a.step))) return text('Say which step to go back to.', true);
      if (!ctx.control) return text('Preview only, because Bungee is not open: nothing to snap back.', false, { status: 'previewed' });
      const out = await ctx.control.call<{ kind: string; result?: { status?: string; summary?: string }; message?: string }>('snap-back', { how, ...(how === 'to' ? { step: a.step } : {}) }, 5 * 60_000);
      if (out.kind === 'refused') return text(out.message ?? 'Bungee could not snap back.', true);
      return text(out.result?.summary ?? 'Snapped back.', false, out.result ? { status: out.result.status ?? 'done' } : undefined);
    },
  },
  {
    name: 'status',
    title: 'Status',
    description: 'Whether Bungee is open and what it is doing.',
    inputSchema: obj({}),
    readOnly: true,
    run: async (_a, ctx) => {
      if (!ctx.control) return text('Bungee is not open. Steps run in Preview mode only.', false, { running: false });
      const s = await ctx.control.call<Json>('status', {}, 5000);
      return text(JSON.stringify(s), false, { running: true, ...s });
    },
  },
];

export function toolList(): Json[] {
  return TOOLS.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { title: t.title, readOnlyHint: t.readOnly, openWorldHint: false, ...(t.readOnly ? {} : { destructiveHint: false }) },
  }));
}

/** Serves MCP on the given streams until the input ends. */
export async function serveMcp(o: McpServerOptions): Promise<void> {
  const log = o.log ?? (() => undefined);
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let control: Control | null = null;
  let connecting: Promise<Control | null> | null = null;

  const reach = async (): Promise<Control | null> => {
    if (control) return control;
    connecting ??= o.connect().then(
      (c) => {
        control = c;
        return c;
      },
      () => null,
    );
    const c = await connecting;
    connecting = null;
    return c;
  };

  const send = (msg: Json) => o.output.write(`${JSON.stringify(msg)}\n`);
  const reply = (id: unknown, result: unknown) => send({ jsonrpc: '2.0', id, result });
  const fail = (id: unknown, code: number, message: string) => send({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

  /** A step whose call was answered before it ended. */
  let late: { ends: Promise<ToolResult>; over: boolean } | null = null;

  /** The step's own result, or word that it is still waiting, whichever comes in time. */
  const inTime = async (ends: Promise<ToolResult>): Promise<ToolResult> => {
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
      const mine = { ends, over: false };
      late = mine;
      void ends.then(() => (mine.over = true));
    }
    return text(WAITING, false, { status: 'waiting' });
  };

  const callTool = async (params: Json): Promise<ToolResult> => {
    const tool = TOOLS.find((t) => t.name === params.name);
    if (!tool) throw Object.assign(new Error(`Unknown tool ${String(params.name)}.`), { rpc: -32602 });
    const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? (params.arguments as Json) : {};
    // Looking takes no time worth speaking of, and stop has to get through whatever else is going on.
    if (tool.readOnly || tool.name === 'stop') return runTool(tool, args);
    if (late && !late.over) return text(`The step before this one has not finished, so this one was not sent. ${WAITING}`, true, { status: 'waiting' });
    return inTime(runTool(tool, args));
  };

  const runTool = async (tool: Tool, args: Json): Promise<ToolResult> => {
    for (let attempt = 0; ; attempt++) {
      const c = await reach();
      try {
        return await tool.run(args, { control: c, os: o.os, sleep, late: () => (late ? inTime(late.ends) : null) });
      } catch (e) {
        const code = (e as { code?: string }).code;
        // The app went away (or restarted): reach it again once.
        if (c && code === 'closed') {
          control = null;
          c.close();
          // Looking twice is harmless. A step that was already sent may have happened, so it is not sent
          // again, and it is not reported as if nothing had been done.
          const again = tool.readOnly || (e as { unsent?: boolean }).unsent === true;
          if (again && attempt === 0) continue;
          if (!again) return text('Bungee closed during this step, so it may or may not have happened. Look again before doing anything else.', true);
        }
        return text(e instanceof Error ? e.message : String(e), true);
      }
    }
  };

  const handle = async (msg: Json): Promise<void> => {
    const { id, method } = msg;
    const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Json;
    const isRequest = id !== undefined && id !== null;
    if (typeof method !== 'string') {
      // A response to a request we never send, or junk.
      if (isRequest && !('result' in msg) && !('error' in msg)) fail(id, -32600, 'Invalid request.');
      return;
    }
    if (!isRequest) return; // notifications: initialized, cancelled, and the like
    switch (method) {
      case 'initialize': {
        const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        const version = (PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
        reply(id, { protocolVersion: version, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'bungee', title: 'Bungee', version: o.version }, instructions: INSTRUCTIONS });
        return;
      }
      case 'ping':
        reply(id, {});
        return;
      case 'tools/list':
        reply(id, { tools: toolList() });
        return;
      case 'tools/call':
        try {
          reply(id, await callTool(params));
        } catch (e) {
          fail(id, (e as { rpc?: number }).rpc ?? -32603, e instanceof Error ? e.message : String(e));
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
