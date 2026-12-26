// The JSON schema sent to servers that support constrained output, and the
// validator that turns a parsed object into a ModelAction or a clear error.
//
// The schema is deliberately flat (one object with optional fields, no oneOf)
// because grammar-constrained decoders in local servers handle that best.

import { ACTION_VERBS, RISK_FLAGS, type ModelAction, type RiskFlag } from './types';
import { webAddress } from './web';

/** One action. `drag` and its `edge` are offered only while the switch for dragging is on. */
const itemSchema = (drag: boolean) => ({
  type: 'object',
  properties: {
    do: { type: 'string', enum: ACTION_VERBS.filter((v) => drag || v !== 'drag') },
    ref: { type: 'string' },
    name: { type: 'string' },
    x: { type: 'number' },
    y: { type: 'number' },
    double: { type: 'boolean' },
    right: { type: 'boolean' },
    text: { type: 'string' },
    on: { type: 'boolean' },
    option: { type: 'string' },
    value: { type: 'number' },
    keys: { type: 'string' },
    direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
    amount: { type: 'integer' },
    app: { type: 'string' },
    url: { type: 'string' },
    ms: { type: 'integer' },
    question: { type: 'string' },
    summary: { type: 'string' },
    evidence: { type: 'array', items: { type: 'string' } },
    count: { type: 'integer' },
    reason: { type: 'string' },
    risk: { type: 'string', enum: [...RISK_FLAGS] },
    path: { type: 'string' },
    to: { type: 'string' },
    replace: { type: 'boolean' },
    ...(drag ? { edge: { type: 'string', enum: ['top', 'bottom', 'left', 'right'] } } : {}),
  },
  required: ['do'],
  additionalProperties: false,
});

const reply = (drag: boolean) => ({
  type: 'object',
  properties: {
    thought: { type: 'string' },
    goal: { type: 'string' },
    actions: { type: 'array', items: itemSchema(drag), minItems: 1, maxItems: 8 },
  },
  required: ['thought', 'actions'],
  additionalProperties: false,
});

export const ACTION_ITEM_SCHEMA = itemSchema(false);
export const REPLY_SCHEMA = reply(false);
const REPLY_SCHEMA_WITH_DRAG = reply(true);

/** The schema for a reply, by the switches that are on. */
export const replySchema = (flags: Readonly<Record<string, boolean>> = {}): typeof REPLY_SCHEMA => (flags['drag'] ? REPLY_SCHEMA_WITH_DRAG : REPLY_SCHEMA);

export type Validated = { ok: true; action: ModelAction; repaired: string[] } | { ok: false; error: string };

// Words small models use instead of ours. Each maps to a verb.
const VERB_ALIASES: Record<string, string> = {
  press: 'click',
  tap: 'click',
  click_element: 'click',
  click_at: 'click',
  doubleclick: 'click',
  double_click: 'click',
  set_value: 'set',
  slide: 'set',
  seek: 'set',
  input: 'fill',
  enter_text: 'fill',
  type_text: 'type',
  write: 'type',
  toggle: 'check',
  tick: 'check',
  choose: 'select',
  drag_and_drop: 'drag',
  dragdrop: 'drag',
  drop: 'drag',
  pick: 'select',
  hotkey: 'key',
  keypress: 'key',
  press_key: 'key',
  shortcut: 'key',
  launch: 'open',
  open_app: 'open',
  goto: 'go',
  go_to: 'go',
  navigate: 'go',
  visit: 'go',
  browse: 'go',
  open_url: 'go',
  activate: 'switch',
  focus_app: 'switch',
  sleep: 'wait',
  screenshot: 'look',
  see: 'look',
  take_screenshot: 'look',
  view: 'look',
  question: 'ask',
  clarify: 'ask',
  finish: 'done',
  finished: 'done',
  complete: 'done',
  stop: 'done',
  give_up: 'fail',
  error: 'fail',
  ls: 'list',
  list_folder: 'list',
  list_files: 'list',
  mv: 'move',
  move_file: 'move',
  cp: 'copy',
  copy_file: 'copy',
  rename_file: 'rename',
  trash: 'bin',
  move_to_bin: 'bin',
  move_to_trash: 'bin',
  recycle: 'bin',
};

const FIELD_ALIASES: Record<string, string> = {
  action: 'do',
  type_of_action: 'do',
  verb: 'do',
  element: 'ref',
  element_id: 'ref',
  id: 'ref',
  target: 'ref',
  label: 'name',
  value: 'text',
  content: 'text',
  key: 'keys',
  hotkey: 'keys',
  checked: 'on',
  state: 'on',
  application: 'app',
  app_name: 'app',
  address: 'url',
  link: 'url',
  href: 'url',
  website: 'url',
  browser: 'app',
  duration_ms: 'ms',
  message: 'summary',
  why: 'reason',
  file: 'path',
  folder: 'path',
  source: 'path',
  from: 'path',
  destination: 'to',
  dest: 'to',
  new_name: 'to',
  overwrite: 'replace',
};

function str(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return undefined;
}

function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v);
  return undefined;
}

function bool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (v === 'true' || v === 'on' || v === 'yes' || v === 'checked' || v === 1) return true;
  if (v === 'false' || v === 'off' || v === 'no' || v === 'unchecked' || v === 0) return false;
  return undefined;
}

/** "e12", "[e12]", "@e12", "12" and "E12" all mean e12. */
export function normaliseRef(v: unknown): string | undefined {
  const s = str(v)?.trim();
  if (!s) return undefined;
  const m = /^[[@(#]*\s*e?(\d{1,5})\s*[\])]*$/i.exec(s);
  return m ? `e${m[1]}` : undefined;
}

/** Turns one parsed JSON value into an action, fixing only safe, well-known slips. */
export function validateAction(raw: unknown): Validated {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'each action must be a JSON object' };
  const repaired: string[] = [];
  const o: Record<string, unknown> = {};
  for (const [k0, v] of Object.entries(raw as Record<string, unknown>)) {
    const k = k0.trim().toLowerCase();
    const mapped = FIELD_ALIASES[k];
    if (mapped && !(mapped in (raw as object))) {
      o[mapped] = v;
      repaired.push(`field ${k0} read as ${mapped}`);
    } else {
      o[k] = v;
    }
  }
  let verb = str(o.do)?.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!verb) return { ok: false, error: 'missing "do"' };
  if (verb === 'double_click' || verb === 'doubleclick') o.double = true;
  const alias = VERB_ALIASES[verb];
  if (alias) {
    repaired.push(`verb ${verb} read as ${alias}`);
    verb = alias;
  }
  if (!(ACTION_VERBS as readonly string[]).includes(verb)) return { ok: false, error: `unknown action "${verb}"` };

  let risk: RiskFlag | undefined;
  if (o.risk !== undefined && o.risk !== null && o.risk !== false && o.risk !== 'none') {
    const r = str(o.risk)?.toLowerCase();
    risk = r && (RISK_FLAGS as readonly string[]).includes(r) ? (r as RiskFlag) : 'other';
  }
  const withRisk = <T extends object>(a: T): T => (risk ? { ...a, risk } : a);
  const ref = normaliseRef(o.ref);
  if (o.ref !== undefined && ref === undefined && verb !== 'type' && verb !== 'scroll') {
    return { ok: false, error: `"${String(o.ref)}" is not a reference like e12` };
  }

  switch (verb) {
    case 'click': {
      const name = str(o.name);
      const extra = { ...(bool(o.double) ? { double: true } : {}), ...(bool(o.right) ? { right: true } : {}) };
      if (ref) return { ok: true, action: withRisk({ do: 'click', ref, ...(name ? { name } : {}), ...extra }), repaired };
      const x = num(o.x);
      const y = num(o.y);
      if (x !== undefined && y !== undefined) {
        if (!name) return { ok: false, error: 'a click at a point must say the name of what is there' };
        return { ok: true, action: withRisk({ do: 'click', x, y, name, ...extra }), repaired };
      }
      return { ok: false, error: 'click needs "ref" (or "x", "y" and "name")' };
    }
    case 'fill': {
      const text = str(o.text);
      if (!ref) return { ok: false, error: 'fill needs "ref"' };
      if (text === undefined) return { ok: false, error: 'fill needs "text"' };
      return { ok: true, action: withRisk({ do: 'fill', ref, text }), repaired };
    }
    case 'type': {
      const text = str(o.text);
      if (text === undefined) return { ok: false, error: 'type needs "text"' };
      if (o.ref !== undefined && !ref) return { ok: false, error: `"${String(o.ref)}" is not a reference like e12` };
      return { ok: true, action: withRisk({ do: 'type', ...(ref ? { ref } : {}), text }), repaired };
    }
    case 'check': {
      const on = bool(o.on);
      if (!ref) return { ok: false, error: 'check needs "ref"' };
      if (on === undefined) return { ok: false, error: 'check needs "on": true or false' };
      return { ok: true, action: withRisk({ do: 'check', ref, on }), repaired };
    }
    case 'select': {
      const option = str(o.option) ?? str(o.text);
      if (!ref) return { ok: false, error: 'select needs "ref"' };
      if (!option) return { ok: false, error: 'select needs "option"' };
      return { ok: true, action: withRisk({ do: 'select', ref, option }), repaired };
    }
    case 'set': {
      if (!ref) return { ok: false, error: 'set needs "ref"' };
      // "value" is this action's own field; the general alias reads it as "text" first.
      const value = num(o.value) ?? num(o.text) ?? num(o.to);
      if (value !== undefined) return { ok: true, action: withRisk({ do: 'set', ref, value }), repaired: repaired.filter((x) => x !== 'field value read as text') };
      // "set" with words is a fill: the model meant the field's text.
      const text = str(o.text) ?? str(o.value);
      if (text !== undefined) return { ok: true, action: withRisk({ do: 'fill', ref, text }), repaired: [...repaired, 'set with text read as fill'] };
      return { ok: false, error: 'set needs "value": a number' };
    }
    case 'drag': {
      const to = normaliseRef(o.to) ?? normaliseRef(o.onto);
      if (!ref) return { ok: false, error: 'drag needs "ref": the element to carry' };
      if (!to) return { ok: false, error: 'drag needs "to": the reference of the element to drop it on' };
      if (to === ref) return { ok: false, error: 'drag needs two different elements' };
      const edge = str(o.edge)?.toLowerCase();
      if (edge !== undefined && !['top', 'bottom', 'left', 'right'].includes(edge)) return { ok: false, error: 'drag edge must be top, bottom, left or right' };
      return { ok: true, action: withRisk({ do: 'drag', ref, to, ...(edge ? { edge: edge as 'top' | 'bottom' | 'left' | 'right' } : {}) }), repaired };
    }
    case 'key': {
      const keys = str(o.keys) ?? str(o.text);
      if (!keys) return { ok: false, error: 'key needs "keys"' };
      return { ok: true, action: withRisk({ do: 'key', keys: keys.trim().toLowerCase() }), repaired };
    }
    case 'scroll': {
      const direction = (str(o.direction) ?? 'down').toLowerCase();
      if (!['up', 'down', 'left', 'right'].includes(direction)) return { ok: false, error: 'scroll direction must be up, down, left or right' };
      const amount = num(o.amount);
      return {
        ok: true,
        action: withRisk({
          do: 'scroll',
          direction: direction as 'up' | 'down' | 'left' | 'right',
          ...(ref ? { ref } : {}),
          ...(amount !== undefined ? { amount: Math.min(Math.max(Math.round(amount), 1), 50) } : {}),
        }),
        repaired,
      };
    }
    case 'open':
    case 'switch': {
      const app = str(o.app) ?? str(o.name) ?? str(o.text);
      if (!app) return { ok: false, error: `${verb} needs "app"` };
      return { ok: true, action: withRisk({ do: verb, app: app.trim() }), repaired };
    }
    case 'go': {
      const said = str(o.url) ?? str(o.text) ?? str(o.to);
      if (!said) return { ok: false, error: 'go needs "url"' };
      const url = webAddress(said);
      if (!url) return { ok: false, error: `"${said.slice(0, 80)}" is not a web address Bungee can open; it needs a full http or https address, such as https://example.com/page` };
      const app = str(o.app)?.trim();
      return { ok: true, action: withRisk({ do: 'go' as const, url, ...(app ? { app } : {}) }), repaired };
    }
    case 'wait': {
      const ms = num(o.ms) ?? 500;
      return { ok: true, action: { do: 'wait', ms: Math.min(Math.max(Math.round(ms), 0), 10_000) }, repaired };
    }
    case 'look':
      return { ok: true, action: { do: 'look' }, repaired };
    case 'ask': {
      const question = str(o.question) ?? str(o.text) ?? str(o.summary);
      if (!question) return { ok: false, error: 'ask needs "question"' };
      return { ok: true, action: { do: 'ask', question }, repaired };
    }
    case 'done': {
      const summary = str(o.summary) ?? str(o.text) ?? '';
      const ev = Array.isArray(o.evidence) ? o.evidence.map(normaliseRef).filter((r): r is string => !!r) : undefined;
      const count = num(o.count);
      return {
        ok: true,
        action: { do: 'done', summary, ...(ev && ev.length ? { evidence: ev } : {}), ...(count !== undefined ? { count } : {}) },
        repaired,
      };
    }
    case 'fail': {
      const reason = str(o.reason) ?? str(o.text) ?? str(o.summary) ?? 'no reason given';
      return { ok: true, action: { do: 'fail', reason }, repaired };
    }
    case 'list':
    case 'bin': {
      const path = str(o.path)?.trim();
      if (!path) return { ok: false, error: `${verb} needs "path"` };
      return { ok: true, action: withRisk({ do: verb, path }), repaired };
    }
    case 'rename':
    case 'move':
    case 'copy': {
      const path = str(o.path)?.trim();
      const to = str(o.to)?.trim();
      if (!path) return { ok: false, error: `${verb} needs "path"` };
      if (!to) return { ok: false, error: verb === 'rename' ? 'rename needs "to", the new name' : `${verb} needs "to", the folder it goes into` };
      if (verb === 'rename') return { ok: true, action: withRisk({ do: 'rename', path, to }), repaired };
      return { ok: true, action: withRisk({ do: verb, path, to, ...(bool(o.replace) ? { replace: true } : {}) }), repaired };
    }
  }
  return { ok: false, error: `unknown action "${verb}"` };
}
