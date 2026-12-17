// Makes any network use other than this machine fail loudly. Tests use it to
// prove that instant commands, the gate and local-model runs send nothing out.
// The app uses it in the engine process when "Local only" is on.

import dgram from 'node:dgram';
import net from 'node:net';

export interface NetworkGuard {
  /** Every refused destination, as host:port or a URL. */
  readonly refused: string[];
  /** Every allowed connection to this computer, as host:port, a URL or a socket path. Evidence that traffic went through the guard. */
  readonly allowed: string[];
  restore(): void;
}

export class NetworkRefused extends Error {
  constructor(readonly destination: string) {
    super(`Bungee's network guard refused a connection to ${destination}. Only this computer is allowed.`);
  }
}

const LOOPBACK_NAMES = new Set(['localhost', 'localhost.', 'ip6-localhost', 'ip6-loopback']);

/** True for names and addresses that can only mean this computer. */
export function isLoopback(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (LOOPBACK_NAMES.has(h) || h.endsWith('.localhost')) return true;
  if (net.isIPv4(h)) return h.split('.')[0] === '127';
  if (net.isIPv6(h)) {
    if (h === '::1' || /^0{0,4}(:0{0,4}){6}:0{0,3}1$/.test(h)) return true;
    const mapped = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return !!mapped && mapped[1]!.split('.')[0] === '127';
  }
  return false;
}

interface ConnectTarget {
  path?: string;
  host?: string;
  port?: number | string;
}

function targetOf(args: unknown[]): ConnectTarget {
  let first = args[0];
  // net.connect() hands the socket an already-normalised [options, callback] array.
  if (Array.isArray(first)) first = first[0];
  if (first && typeof first === 'object') return first as ConnectTarget;
  if (typeof first === 'string' && !/^\d+$/.test(first)) return { path: first };
  return { port: first as number, host: typeof args[1] === 'string' ? args[1] : 'localhost' };
}

let active: NetworkGuard | null = null;

/** Installs the guard for this process. Only one can be active. */
export function installNetworkGuard(): NetworkGuard {
  if (active) throw new Error('The network guard is already installed.');
  const refused: string[] = [];
  const allowed: string[] = [];
  // The engine runs for days with the guard on, so only the latest are kept.
  const allow = (where: string) => {
    if (allowed.length >= 500) allowed.shift();
    allowed.push(where);
  };
  const originalConnect = net.Socket.prototype.connect;
  const originalSend = dgram.Socket.prototype.send;
  const originalFetch = globalThis.fetch;

  net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
    const t = targetOf(args);
    if (t.path === undefined) {
      const host = t.host ?? 'localhost';
      if (!isLoopback(host)) {
        const where = `${host}:${t.port ?? '?'}`;
        refused.push(where);
        throw new NetworkRefused(where);
      }
      allow(`${host}:${t.port ?? '?'}`);
    } else {
      allow(t.path);
    }
    return (originalConnect as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect;

  dgram.Socket.prototype.send = function guardedSend(this: dgram.Socket, ...args: unknown[]) {
    const host = args.find((a, i) => i > 0 && typeof a === 'string') as string | undefined;
    if (host !== undefined && !isLoopback(host)) {
      refused.push(`udp:${host}`);
      throw new NetworkRefused(`udp:${host}`);
    }
    return (originalSend as (...a: unknown[]) => void).apply(this, args);
  } as typeof dgram.Socket.prototype.send;

  if (originalFetch) {
    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (!isLoopback(url.hostname)) {
        refused.push(url.origin);
        throw new NetworkRefused(url.origin);
      }
      allow(url.origin);
      return originalFetch(input, init);
    };
  }

  const guard: NetworkGuard = {
    refused,
    allowed,
    restore() {
      net.Socket.prototype.connect = originalConnect;
      dgram.Socket.prototype.send = originalSend;
      if (originalFetch) globalThis.fetch = originalFetch;
      active = null;
    },
  };
  active = guard;
  return guard;
}
