// Lets the runner read a live page's own state, for the judge. It goes through the throwaway
// browser's debugging port on this computer. The agent never gets it.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Target {
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}

export const EYE_ARGS = ['--remote-debugging-port=0', '--autoplay-policy=no-user-gesture-required'];

/** Runs a script in the tab used last and gives back its value. */
export async function askPage(profile: string, script: string): Promise<unknown> {
  const f = join(profile, 'DevToolsActivePort');
  if (!existsSync(f)) return undefined;
  const port = readFileSync(f, 'utf8').split('\n')[0];
  const tabs = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Target[];
  const tab = tabs.find((t) => t.type === 'page' && /^https?:/.test(t.url));
  if (!tab) return undefined;
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      const late = setTimeout(() => reject(new Error('The page did not answer.')), 5000);
      ws.onerror = () => reject(new Error('The page could not be asked.'));
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: script, returnByValue: true, awaitPromise: true } }));
      ws.onmessage = (m) => {
        const r = JSON.parse(String(m.data)) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: { text: string } } };
        if (r.id !== 1) return;
        clearTimeout(late);
        if (r.result?.exceptionDetails) reject(new Error(`The page script failed: ${r.result.exceptionDetails.text}`));
        else resolve(r.result?.result?.value);
      };
    });
  } finally {
    ws.close();
  }
}

/** A page that wants proof of a person. The run is "blocked by site": it is never worked around. */
export const BLOCKED = `/confirm (that )?you.re not a (ro)?bot|unusual traffic from your|verify (that )?you are human/i.test(document.body.innerText)`;
