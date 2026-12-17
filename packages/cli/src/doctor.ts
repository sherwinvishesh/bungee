// The probes `bungee doctor` uses on a real computer. The checks themselves live in
// core, so the Settings diagnostics page shows the same thing.

import { existsSync, readFileSync, statfsSync, statSync } from 'node:fs';
import { arch, release } from 'node:os';
import { dirname } from 'node:path';
import { appDataDir, ControlClient, ControlError, controlEndpoint, DEFAULT_LOCAL_MODEL, probeOllama, readToken, tokenPath, type AppName, type AppReport, type DoctorProbes } from '@bungee/core';

/** The product version people know: "26.3" on a Mac, not the kernel's number. */
export function systemVersion(platform: NodeJS.Platform = process.platform): string {
  try {
    if (platform === 'darwin') {
      const plist = readFileSync('/System/Library/CoreServices/SystemVersion.plist', 'utf8');
      const m = /<key>ProductVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
      if (m) return m[1]!;
    }
    if (platform === 'linux') {
      const m = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(readFileSync('/etc/os-release', 'utf8'));
      if (m) return m[1]!;
    }
  } catch {
    // Fall back to the kernel's version below.
  }
  return release();
}

/** The nearest folder that exists, for reading free space before the data folder is made. */
function existing(p: string): string {
  let d = p;
  while (!existsSync(d) && dirname(d) !== d) d = dirname(d);
  return d;
}

export function nodeProbes(o: { dev: boolean; env: NodeJS.ProcessEnv; timeoutMs?: number }): DoctorProbes {
  const names: AppName[] = o.dev || o.env.BUNGEE_DEV === '1' ? ['Bungee Dev'] : ['Bungee', 'Bungee Dev'];
  const withToken = names.find((n) => existsSync(tokenPath(appDataDir(n, o.env))));
  const dir = appDataDir(withToken ?? names[0]!, o.env);
  const os = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux';
  return {
    os,
    osVersion: systemVersion(),
    arch: arch(),
    dataDir: dir,
    defaultLocalModel: DEFAULT_LOCAL_MODEL,
    dataDirMode: () => {
      try {
        return statSync(dir).mode;
      } catch {
        return null;
      }
    },
    hasToken: () => withToken !== undefined,
    freeBytes: () => {
      try {
        const s = statfsSync(existing(dir));
        return s.bavail * s.bsize;
      } catch {
        return null;
      }
    },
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
        return {
          name: String(s.app ?? 'Bungee'),
          version: String(s.version ?? '?'),
          helper: (s.helper as AppReport['helper']) ?? null,
          problem: typeof s.problem === 'string' ? s.problem : null,
          permissions,
          model: (s.model as AppReport['model']) ?? null,
          shortcut: (s.shortcut as AppReport['shortcut']) ?? null,
          secureStorage: typeof s.secureStorage === 'boolean' ? s.secureStorage : null,
          networkGuard: (s.networkGuard as AppReport['networkGuard']) ?? null,
        };
      } finally {
        client.close();
      }
    },
    localServer: () => probeOllama(),
  };
}
