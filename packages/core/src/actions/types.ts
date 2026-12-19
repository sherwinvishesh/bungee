// Bungee's own action format: what the model asks for, one small vocabulary
// that works the same with every provider.

import { siteOf } from './web';

/** A risk the model can flag. It can only make the gate more careful. */
export const RISK_FLAGS = ['send', 'pay', 'delete', 'publish', 'share', 'account', 'install', 'permission', 'other'] as const;
export type RiskFlag = (typeof RISK_FLAGS)[number];

export const ACTION_VERBS = ['click', 'fill', 'type', 'check', 'select', 'set', 'key', 'scroll', 'open', 'go', 'switch', 'wait', 'ask', 'done', 'fail', 'list', 'rename', 'move', 'copy', 'bin'] as const;
export type ActionVerb = (typeof ACTION_VERBS)[number];

interface Base {
  /** The model's own risk flag. */
  risk?: RiskFlag;
}

export type ModelAction =
  /** Click an element by its reference, or a point that must carry the name of what is there. */
  | (Base & { do: 'click'; ref: string; name?: string; double?: boolean; right?: boolean })
  | (Base & { do: 'click'; x: number; y: number; name: string; double?: boolean; right?: boolean })
  /** Replace the whole text of a field. */
  | (Base & { do: 'fill'; ref: string; text: string })
  /** Type text where the caret is, or into the referenced field at its caret. Never includes Return. */
  | (Base & { do: 'type'; ref?: string; text: string })
  | (Base & { do: 'check'; ref: string; on: boolean })
  | (Base & { do: 'select'; ref: string; option: string })
  /** Put a slider or stepper at a number, in its own units (a video's seek bar in seconds, a volume in its range). */
  | (Base & { do: 'set'; ref: string; value: number })
  /** A key or chord, such as "enter", "tab", "cmd+s". */
  | (Base & { do: 'key'; keys: string })
  | (Base & { do: 'scroll'; direction: 'up' | 'down' | 'left' | 'right'; ref?: string; amount?: number })
  | (Base & { do: 'open'; app: string })
  /** Open a web address in a browser: the one in use, or the one named. */
  | (Base & { do: 'go'; url: string; app?: string })
  | (Base & { do: 'switch'; app: string })
  | (Base & { do: 'wait'; ms: number })
  | (Base & { do: 'ask'; question: string })
  /** Finished. Evidence names the references that show it worked. */
  | (Base & { do: 'done'; summary: string; evidence?: string[]; count?: number })
  | (Base & { do: 'fail'; reason: string })
  /** File tools, only inside folders the person approved. Paths are full paths. */
  | (Base & { do: 'list'; path: string })
  /** `to` is the new name, in the same folder. */
  | (Base & { do: 'rename'; path: string; to: string })
  /** `to` is the folder it goes into. `replace` only when the person asked to replace a file already there. */
  | (Base & { do: 'move'; path: string; to: string; replace?: boolean })
  | (Base & { do: 'copy'; path: string; to: string; replace?: boolean })
  /** Move to the system bin. There is no permanent delete. */
  | (Base & { do: 'bin'; path: string });

export type ActionOf<V extends ActionVerb> = Extract<ModelAction, { do: V }>;

/** Actions that change something on screen, as opposed to talking or waiting. */
export function changesSomething(a: ModelAction): boolean {
  return !(a.do === 'wait' || a.do === 'ask' || a.do === 'done' || a.do === 'fail' || a.do === 'list');
}

/** Actions that end a turn's batch: after them the engine must look again or stop. */
export function endsBatch(a: ModelAction): boolean {
  return a.do === 'ask' || a.do === 'done' || a.do === 'fail' || a.do === 'open' || a.do === 'go' || a.do === 'switch' || a.do === 'list';
}

export function describeAction(a: ModelAction): string {
  switch (a.do) {
    case 'click':
      return 'ref' in a ? `click ${a.name ? `"${a.name}" ` : ''}(${a.ref})` : `click "${a.name}" at ${Math.round(a.x)},${Math.round(a.y)}`;
    case 'fill':
      return `fill ${a.ref} with ${a.text.length} characters`;
    case 'type':
      return `type ${a.text.length} characters${a.ref ? ` into ${a.ref}` : ''}`;
    case 'check':
      return `${a.on ? 'turn on' : 'turn off'} ${a.ref}`;
    case 'select':
      return `choose "${a.option}" in ${a.ref}`;
    case 'set':
      return `set ${a.ref} to ${a.value}`;
    case 'key':
      return `press ${a.keys}`;
    case 'scroll':
      return `scroll ${a.direction}${a.ref ? ` in ${a.ref}` : ''}`;
    case 'open':
      return `open ${a.app}`;
    case 'go':
      return `go to ${siteOf(a.url)}${a.app ? ` in ${a.app}` : ''}`;
    case 'switch':
      return `switch to ${a.app}`;
    case 'wait':
      return `wait ${a.ms} ms`;
    case 'ask':
      return 'ask a question';
    case 'done':
      return 'finish';
    case 'fail':
      return 'give up';
    case 'list':
      return `list the folder ${a.path}`;
    case 'rename':
      return `rename ${a.path} to "${a.to}"`;
    case 'move':
      return `move ${a.path} into ${a.to}${a.replace ? ', replacing what is there' : ''}`;
    case 'copy':
      return `copy ${a.path} into ${a.to}${a.replace ? ', replacing what is there' : ''}`;
    case 'bin':
      return `move ${a.path} to the bin`;
  }
}
