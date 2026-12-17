// Where a server lives, for the "what leaves this computer" table and for
// choosing timeouts. Only loopback counts as this computer.

import { isIP } from 'node:net';
import { isLoopback } from '@bungee/core';

export type Where = 'this-computer' | 'local-network' | 'cloud';

function privateV4(h: string): boolean {
  const [a, b] = h.split('.').map(Number) as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

export function whereIs(url: string): Where {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (isLoopback(host)) return 'this-computer';
  if (isIP(host) === 4 && privateV4(host)) return 'local-network';
  if (isIP(host) === 6 && /^(fc|fd|fe80)/.test(host)) return 'local-network';
  if (host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.home.arpa') || !host.includes('.')) return 'local-network';
  return 'cloud';
}

/** host:port as people read it. */
export function endpointOf(url: string): string {
  const u = new URL(url);
  return u.port ? `${u.hostname}:${u.port}` : u.hostname;
}
