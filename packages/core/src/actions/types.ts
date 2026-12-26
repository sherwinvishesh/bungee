// Bungee's own action format: what the model asks for, one small vocabulary
// that works the same with every provider.

import { siteOf } from './web';
import { plain } from '../plain';

/** A risk the model can flag. It can only make the gate more careful. */
export const RISK_FLAGS = ['send', 'pay', 'delete', 'publish', 'share', 'account', 'install', 'permission', 'other'] as const;
export type RiskFlag = (typeof RISK_FLAGS)[number];

export const ACTION_VERBS = ['click', 'fill', 'type', 'check', 'select', 'set', 'drag', 'key', 'scroll', 'open', 'go', 'switch', 'wait', 'look', 'ask', 'done', 'fail', 'list', 'rename', 'move', 'copy', 'bin'] as const;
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
  /** Carry the element `ref` onto the element `to` with the pointer. `edge` drops at that edge of it, for a place between two rows. */
  | (Base & { do: 'drag'; ref: string; to: string; edge?: 'top' | 'bottom' | 'left' | 'right' })
  /** A key or chord, such as "enter", "tab", "cmd+s". */
  | (Base & { do: 'key'; keys: string })
  | (Base & { do: 'scroll'; direction: 'up' | 'down' | 'left' | 'right'; ref?: string; amount?: number })
  | (Base & { do: 'open'; app: string })
  /** Open a web address in a browser: the one in use, or the one named. */
  | (Base & { do: 'go'; url: string; app?: string })
  | (Base & { do: 'switch'; app: string })
  | (Base & { do: 'wait'; ms: number })
  /** See a picture of the window, when the list does not say enough. */
  | (Base & { do: 'look' })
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
  return !(a.do === 'wait' || a.do === 'look' || a.do === 'ask' || a.do === 'done' || a.do === 'fail' || a.do === 'list');
}

/** Actions that end a turn's batch: after them the engine must look again or stop. */
export function endsBatch(a: ModelAction): boolean {
  // A drag moves things, so every reference after it may point somewhere else.
  return a.do === 'look' || a.do === 'ask' || a.do === 'done' || a.do === 'fail' || a.do === 'open' || a.do === 'go' || a.do === 'switch' || a.do === 'list' || a.do === 'drag';
}

export function describeAction(a: ModelAction): string {
  switch (a.do) {
    case 'click':
      return 'ref' in a ? `click ${a.name ? `"${plain(a.name)}" ` : ''}(${plain(a.ref, 20)})` : `click "${plain(a.name)}" at ${Math.round(a.x)},${Math.round(a.y)}`;
    case 'fill':
      return `fill ${a.ref} with ${a.text.length} characters`;
    case 'type':
      return `type ${a.text.length} characters${a.ref ? ` into ${a.ref}` : ''}`;
    case 'check':
      return `${a.on ? 'turn on' : 'turn off'} ${a.ref}`;
    case 'select':
      return `choose "${plain(a.option)}" in ${plain(a.ref, 20)}`;
    case 'set':
      return `set ${a.ref} to ${a.value}`;
    case 'drag':
      return `drag ${a.ref} ${a.edge ? `to the ${a.edge} edge of` : 'onto'} ${a.to}`;
    case 'key':
      return `press ${plain(a.keys, 40)}`;
    case 'scroll':
      return `scroll ${a.direction}${a.ref ? ` in ${a.ref}` : ''}`;
    case 'open':
      return `open ${plain(a.app, 200)}`;
    case 'go':
      return `go to ${plain(siteOf(a.url), 120)}${a.app ? ` in ${plain(a.app)}` : ''}`;
    case 'switch':
      return `switch to ${plain(a.app)}`;
    case 'wait':
      return `wait ${a.ms} ms`;
    case 'look':
      return 'look at a picture of the window';
    case 'ask':
      return 'ask a question';
    case 'done':
      return 'finish';
    case 'fail':
      return 'give up';
    case 'list':
      return `list the folder ${plain(a.path, 300)}`;
    case 'rename':
      return `rename ${plain(a.path, 300)} to "${plain(a.to, 120)}"`;
    case 'move':
      return `move ${plain(a.path, 300)} into ${plain(a.to, 300)}${a.replace ? ', replacing what is there' : ''}`;
    case 'copy':
      return `copy ${plain(a.path, 300)} into ${plain(a.to, 300)}${a.replace ? ', replacing what is there' : ''}`;
    case 'bin':
      return `move ${plain(a.path, 300)} to the bin`;
  }
}
