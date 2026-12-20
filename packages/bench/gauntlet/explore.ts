// Opens one approved app on a file of ours and writes down what Bungee's driver sees in it.
// Used to write tasks. No model, and nothing is saved from a window that names the owner.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { DriverAction, Snapshot } from '@bungee/driver';
import { pick } from './hands';
import { Housekeeping, idleSeconds, locked, ownersBungeeRuns, sleep } from './mac';
import { ownersNames, type RealAppName } from './realapps';
import { openDesk } from './stage';
import type { RealApp, SceneInstance } from './types';
import { Watchdog } from './watchdog';
import { openWorld } from './world';
import { ZooServer } from './zoo/server';

const line = (e: Snapshot['elements'][number]): string => `${e.role}${e.nativeRole ? `/${e.nativeRole}` : ''} "${e.name.slice(0, 60)}"${e.value ? ` = ${JSON.stringify(e.value.slice(0, 80))}` : ''}${e.description ? ` (${e.description.slice(0, 40)})` : ''}`;

/** `steps`: "press:button:Bold", "key:cmd+f", "type:words", "wait:800", "look". */
export async function explore(app: RealAppName | 'Browser', prepare: ((dir: string) => string[]) | null, steps: string[], say: (s: string) => void): Promise<void> {
  if (locked()) throw new Error('The screen is locked.');
  if (ownersBungeeRuns()) throw new Error('Your own Bungee is running. Quit it first.');
  const out = resolve('sandbox', 'explore');
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const house = new Housekeeping();
  const zoo = await ZooServer.start();
  let desk: Awaited<ReturnType<typeof openDesk>> | null = null;
  let files: string[] = [];
  try {
    while (idleSeconds() < 20) await sleep(1000);
    house.begin();
    desk = await openDesk();
    const open: RealApp[] = [app === 'Browser' ? { app, html: '<title>Blank</title><p>Blank page</p>' } : { app, get files() { return files; } }];
    const i = { title: app, wordings: ['', '', ''], real: { open, prepare: (d: string) => void (files = prepare?.(d) ?? []), read: () => ({}) }, judge: () => ({ ok: true, why: '' }) } as unknown as SceneInstance;
    const w = await openWorld('real', i, zoo, { x: 120, y: 80, width: 1100, height: 760 });
    try {
      const appId = `pid:${w.pid}`;
      const dog = new Watchdog(desk.driver, () => ({ pids: new Set([w.pid]), appIds: new Set(), names: new Set(), hosts: new Set(w.hosts), sandbox: w.dir, personal: ownersNames() }), () => undefined);
      const d = dog.driver();
      const act = async (a: DriverAction): Promise<void> => {
        const r = await d.act(a, { mode: 'drive', timeoutMs: 5000 });
        if (!r.ok) say(`  ${a.kind}: ${r.reason ?? 'refused'} ${r.detail ?? ''}`);
      };
      await sleep(2500);
      await act({ kind: 'activateApp', appId });
      await sleep(600);
      let n = 0;
      const look = async (): Promise<Snapshot> => {
        const s = await d.snapshot({ appId, maxElements: 600, timeoutMs: 5000 });
        const at = join(out, `${app.replace(' ', '-')}-${n++}.txt`);
        writeFileSync(at, [`window: ${s.window?.title ?? 'none'}`, `elements: ${s.elements.length}${s.truncated ? ' (cut off)' : ''}`, ...s.elements.map(line)].join('\n'), { mode: 0o600 });
        say(`${at}: ${s.elements.length} elements${dog.exposed ? ' — hidden: it names the owner' : ''}`);
        return s;
      };
      await look();
      for (const step of steps) {
        if (dog.exposed) break;
        const [verb, ...rest] = step.split(':');
        const text = rest.join(':');
        if (verb === 'look') await look();
        else if (verb === 'wait') await sleep(Number(text));
        else if (verb === 'key') await act({ kind: 'key', combo: text, appId });
        else if (verb === 'type') await act({ kind: 'type', text });
        else {
          const s = await d.snapshot({ appId, maxElements: 600, timeoutMs: 5000 });
          const e = pick(s, rest[0]!, rest.slice(1).join(':'));
          if (!e) say(`  not seen: ${text}`);
          else await act(verb === 'click' ? { kind: 'click', target: { snapshotId: s.id, ref: e.ref } } : { kind: 'press', target: { snapshotId: s.id, ref: e.ref } });
        }
        await sleep(500);
      }
      await look();
      for (const e of dog.escapes) say(`  refused: ${e.why}`);
    } finally {
      await desk.driver.releaseAll().catch(() => undefined);
      await w.close();
    }
  } finally {
    await desk?.close();
    await zoo.close();
    house.end();
  }
}
