// The probes `bungee doctor` uses on a real computer. The checks themselves live in
// core, so the Settings diagnostics page shows the same thing.

import { existsSync } from 'node:fs';
import { arch } from 'node:os';
import {
  appDataDir,
  ControlClient,
  ControlError,
  controlEndpoint,
  DEFAULT_LOCAL_MODEL,
  folderMode,
  freeBytesAt,
  osKind,
  probeOllama,
  readToken,
  systemVersion,
  tokenPath,
  appReport,
  type AppName,
  type AppReport,
  type DoctorProbes,
} from '@bungee/core';

export function nodeProbes(o: { dev: boolean; env: NodeJS.ProcessEnv; timeoutMs?: number }): DoctorProbes {
  const names: AppName[] = o.dev || o.env.BUNGEE_DEV === '1' ? ['Bungee Dev'] : ['Bungee', 'Bungee Dev'];
  const withToken = names.find((n) => existsSync(tokenPath(appDataDir(n, o.env))));
  const dir = appDataDir(withToken ?? names[0]!, o.env);
  return {
    os: osKind(),
    osVersion: systemVersion(),
    arch: arch(),
    dataDir: dir,
    defaultLocalModel: DEFAULT_LOCAL_MODEL,
    dataDirMode: () => folderMode(dir),
    hasToken: () => withToken !== undefined,
    freeBytes: () => freeBytesAt(dir),
    app: async (): Promise<AppReport | null | 'refused'> => {
      if (!withToken) return null;
      let client: ControlClient;
      try {
        client = await ControlClient.connect({ endpoint: controlEndpoint(dir), token: readToken(tokenPath(dir)), client: 'cli', timeoutMs: o.timeoutMs ?? 5000 });
      } catch (e) {
        return e instanceof ControlError && e.code === 'auth' ? 'refused' : null;
      }
      try {
        const s = await client.call<Record<string, unknown>>('status');
        const permissions = await client.call<AppReport['permissions']>('permissions').catch(() => null);
        return appReport(s, permissions);
      } finally {
        client.close();
      }
    },
    localServer: () => probeOllama(),
  };
}
