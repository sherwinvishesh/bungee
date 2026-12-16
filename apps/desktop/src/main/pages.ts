// Serves Bungee's pages over bungee://app/ (see page-path.ts for why).

import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { protocol, type Session } from 'electron';
import { CONTENT_TYPES, CSP, resolvePagePath, SCHEME } from './page-path';
import { distDir } from './paths';

let registered = false;

/** Must run before the app is ready. */
export function registerScheme(): void {
  if (registered) return;
  registered = true;
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true } }]);
}

/** Answers bungee://app/ requests in this session from dist/renderer, read-only. */
export function servePages(s: Session): void {
  const root = join(distDir, 'renderer');
  s.protocol.handle(SCHEME, async (req) => {
    const file = req.method === 'GET' ? resolvePagePath(req.url, root) : null;
    if (!file) return new Response('Not found', { status: 404 });
    try {
      const body = await readFile(file);
      return new Response(body, {
        headers: { 'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream', 'content-security-policy': CSP, 'x-content-type-options': 'nosniff' },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}
