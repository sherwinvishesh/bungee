// Writes everything that depends on the site's final address: the canonical and social tags,
// robots.txt, sitemap.xml, and the 404 page (whose one link must be an absolute path).
// Usage: node tools/site/address.mjs https://example.github.io/bungee/
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, '../../websites');
const given = process.argv[2];
if (!given || !/^https:\/\/[^\s]+\/$/.test(given)) {
  console.error('Give the address the site will have, with https and a closing slash.');
  process.exit(1);
}
const address = new URL(given);

const indexPath = path.join(site, 'index.html');
let index = await readFile(indexPath, 'utf8');
const tags = `<link rel="canonical" href="${address}">\n<meta property="og:url" content="${address}">\n<meta property="og:image" content="${address}og.png">\n<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="630">\n<meta property="og:image:alt" content="Bungee: the desktop agent you can rewind.">\n<meta name="twitter:image" content="${address}og.png">`;
const marker = /<!-- address:[^>]*-->(?:[\s\S]*?<!-- \/address -->)?/;
if (!marker.test(index)) throw new Error('index.html has lost its address marker');
index = index.replace(marker, `<!-- address: written by tools/site/address.mjs -->\n${tags}\n<!-- /address -->`);
await writeFile(indexPath, index);

await writeFile(path.join(site, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${address}sitemap.xml\n`);
const docs = (await readdir(path.join(site, 'docs'))).filter((f) => f.endsWith('.html')).sort().map((f) => `docs/${f}`);
const pages = ['', ...docs, 'licence.html', 'credits.html', 'security.html', 'privacy.html'];
await writeFile(path.join(site, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map((p) => `  <url><loc>${address}${p}</loc><lastmod>${new Date().toISOString().slice(0, 10)}</lastmod></url>`).join('\n')}\n</urlset>\n`);

const font = (await readFile(path.join(site, 'fonts/anybody-wide.woff2'))).toString('base64');
const template = await readFile(path.join(here, '404.template.html'), 'utf8');
await writeFile(path.join(site, '404.html'), template.replace('{{FONT}}', font).replaceAll('{{HOME}}', address.pathname));
console.log(`address set to ${address}  (home path ${address.pathname})`);
