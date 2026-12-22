// A small static server for the site, under a sub-path, so every test also proves the
// site works from a folder (as it will on GitHub Pages). Nothing is cached.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../websites');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.json': 'application/json', '.ico': 'image/x-icon' };

/** Serves `dir` at http://127.0.0.1:<port><base>. Unknown paths get 404.html, as GitHub Pages does. */
export async function serve({ dir = SITE, base = '/bungee/', port = 0 } = {}) {
  const hits = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    hits.push(url.pathname);
    let rel = decodeURIComponent(url.pathname);
    if (!rel.startsWith(base)) rel = null;
    else rel = rel.slice(base.length) || 'index.html';
    if (rel?.endsWith('/')) rel += 'index.html';
    const file = rel === null ? null : path.join(dir, rel);
    const ok = file && file.startsWith(dir) && (await stat(file).then((s) => s.isFile(), () => false));
    const send = ok ? file : path.join(dir, '404.html');
    let body = await readFile(send).catch(() => Buffer.from('Not found'));
    const head = { 'content-type': TYPES[path.extname(send)] || 'application/octet-stream', 'cache-control': 'no-store' };
    // Text goes out compressed, as GitHub Pages sends it, so sizes and timings measured here are honest.
    if (/^(text|application\/(xml|json))|svg/.test(head['content-type']) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      body = gzipSync(body);
      head['content-encoding'] = 'gzip';
    }
    res.writeHead(ok ? 200 : 404, head);
    res.end(body);
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const address = `http://127.0.0.1:${server.address().port}${base}`;
  return { address, hits, close: () => new Promise((r) => server.close(r)) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await serve({ port: Number(process.argv[2]) || 4173, base: process.argv[3] || '/bungee/' });
  console.log(s.address);
}
