// Two Bungees at once would both hear the talk key and both do every job, one after the other's
// half-finished work. The released app and a development build have different names and folders, so
// the system lets both run; macOS even starts both again after a switch in Privacy & Security.
// So they settle it themselves: the released app stays, and the development build makes way.

import { appDataDir, ControlClient, controlEndpoint, readToken, tokenPath, type AppName } from '@bungee/core';

/** The other Bungee, as far as this needs it. */
export interface Other {
  quit(): Promise<unknown>;
  close(): void;
}

/** Reaches a running Bungee through its private folder, or null when none answers there. */
export async function reach(name: AppName): Promise<Other | null> {
  const dir = appDataDir(name);
  try {
    const client = await ControlClient.connect({ endpoint: controlEndpoint(dir), token: readToken(tokenPath(dir)), timeoutMs: 1500 });
    return { quit: () => client.call('quit'), close: () => client.close() };
  } catch {
    return null;
  }
}

/** Tests run a development build beside the person's own Bungee on purpose, with input of their own. */
const forTests = (env: NodeJS.ProcessEnv): boolean => Boolean(env.BUNGEE_HOME) || env.BUNGEE_GAUNTLET === '1' || env.BUNGEE_SKIP_ONBOARDING === '1';

/** Whether this Bungee goes on starting. Call it before anything listens or shows. */
export async function settleTwo(self: AppName, env: NodeJS.ProcessEnv = process.env, find: (name: AppName) => Promise<Other | null> = reach, waitMs = 5000): Promise<'stay' | 'leave'> {
  if (forTests(env)) return 'stay';
  const name: AppName = self === 'Bungee' ? 'Bungee Dev' : 'Bungee';
  const other = await find(name);
  if (!other) return 'stay';
  if (self !== 'Bungee') {
    other.close();
    return 'leave';
  }
  await other.quit().catch(() => undefined);
  other.close();
  // Its helper stops hearing keys when it goes, so wait for that, but never for ever.
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    const still = await find(name);
    if (!still) break;
    still.close();
    await new Promise((r) => setTimeout(r, 150));
  }
  return 'stay';
}
