// Does Bungee see what is inside a window it has only just met? Opens a fresh browser again
// and again and asks for the screen at once, the way a task does. No model is involved.

import { until, sleep, Housekeeping, idleSeconds, locked, ownersBungeeRuns } from './mac';
import { openDesk, TestBrowser } from './stage';
import { ZOO } from './zoo';
import { ZooServer } from './zoo/server';

export async function sight(times: number, waits: number[], say: (s: string) => void): Promise<void> {
  if (locked()) throw new Error('The screen is locked.');
  if (ownersBungeeRuns()) throw new Error('Your own Bungee is running. Quit it first.');
  const web = ZOO.filter((t) => t.world === 'web');
  const house = new Housekeeping();
  const zoo = await ZooServer.start();
  house.begin();
  const desk = await openDesk();
  try {
    while (idleSeconds() < 20) await sleep(1000);
    for (const wait of waits)
      for (let i = 0; i < times; i++) {
        const live = zoo.open(web[i % web.length]!.make(i + 1));
        const b = await TestBrowser.open(live.url, { x: 120, y: 80, width: 1100, height: 760 });
        try {
          await until('the page', () => live.events.some((e) => e.event === 'ready'), 20_000);
          await sleep(wait);
          await desk.driver.act({ kind: 'activateApp', appId: `pid:${b.pid}` }, { mode: 'drive', timeoutMs: 5000 });
          const from = Date.now();
          const seen: string[] = [];
          let first: number | null = null;
          while (Date.now() - from < 6000) {
            const s = await desk.driver.snapshot({ appId: `pid:${b.pid}`, maxElements: 400, timeoutMs: 3000 });
            const page = s.elements.some((e) => e.nativeRole === 'AXWebArea');
            seen.push(`${s.elements.length}${page ? '*' : ''}`);
            if (page) first ??= Date.now() - from;
            if (first !== null) break;
            await sleep(400);
          }
          say(`wait ${wait} ms, browser ${i + 1}: ${first === null ? 'page never seen' : `page seen after ${first} ms`}  (${seen.join(' ')})`);
        } finally {
          await b.close();
        }
      }
  } finally {
    await desk.close();
    await zoo.close();
    house.end();
  }
}
