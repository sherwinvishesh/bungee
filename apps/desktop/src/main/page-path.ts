// Bungee's pages are served from its own bungee://app/ scheme instead of file://,
// so a page can reach only the files under dist/renderer and nothing else on disk.
// This file holds the pure part (no Electron) so it can be tested directly.

import { extname, join, normalize, sep } from 'node:path';

export const SCHEME = 'bungee';
export const ORIGIN = `${SCHEME}://app`;

export const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

export const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

/** The URL of one of Bungee's pages, e.g. bungee://app/bar/index.html. */
export function pageUrl(name: string, hash?: string): string {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`Bad page name ${name}`);
  return `${ORIGIN}/${name}/index.html${hash ? `#${encodeURIComponent(hash)}` : ''}`;
}

/**
 * Maps a bungee://app/ URL to a file under `root`, or null if the URL is not one
 * of ours, escapes `root`, or asks for a kind of file pages never need.
 */
export function resolvePagePath(url: string, root: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== `${SCHEME}:` || u.host !== 'app' || u.username || u.password || u.port) return null;
  let rel: string;
  try {
    rel = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  if (rel.includes('\0') || rel.includes('\\')) return null;
  const base = normalize(root);
  const file = normalize(join(base, rel));
  if (!file.startsWith(base + sep)) return null;
  if (!Object.hasOwn(CONTENT_TYPES, extname(file))) return null;
  return file;
}
