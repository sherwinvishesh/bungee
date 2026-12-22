// Lighthouse, mobile, three runs, medians. Lighthouse is not a dependency of this project:
//   LIGHTHOUSE=/path/to/node_modules node tools/site/lighthouse.mjs [address]
// With no address it serves websites/ locally (compressed, as GitHub Pages does) and measures that.
import { createRequire } from 'node:module';
import path from 'node:path';
import { writeFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { serve, SITE } from './serve.mjs';

const from = createRequire(path.join(process.env.LIGHTHOUSE || process.cwd(), 'x.js'));
const lighthouse = (await import(from.resolve('lighthouse'))).default;
const launcher = await import(from.resolve('chrome-launcher'));

const local = process.argv[2] ? null : await serve();
const address = process.argv[2] || local.address;
const out = path.join(path.resolve(process.env.SITE_NOTES || path.resolve(SITE, '../docs/site')), 'lighthouse');
await mkdir(out, { recursive: true }).catch(() => {});

const runs = [];
for (let n = 1; n <= 3; n++) {
  const chrome = await launcher.launch({ chromePath: chromium.executablePath(), chromeFlags: ['--headless=new', '--no-first-run'] });
  const { lhr, report } = await lighthouse(address, { port: chrome.port, output: 'html', logLevel: 'error', onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'] });
  await chrome.kill();
  await writeFile(path.join(out, `run-${n}.html`), report).catch(() => {});
  const a = lhr.audits;
  runs.push({
    performance: Math.round(lhr.categories.performance.score * 100),
    accessibility: Math.round(lhr.categories.accessibility.score * 100),
    'best practices': Math.round(lhr.categories['best-practices'].score * 100),
    seo: Math.round(lhr.categories.seo.score * 100),
    'LCP s': +(a['largest-contentful-paint'].numericValue / 1000).toFixed(2),
    CLS: +a['cumulative-layout-shift'].numericValue.toFixed(3),
    'TBT ms': Math.round(a['total-blocking-time'].numericValue),
    'FCP s': +(a['first-contentful-paint'].numericValue / 1000).toFixed(2),
    'SI s': +(a['speed-index'].numericValue / 1000).toFixed(2),
    'transfer KB': +(a['total-byte-weight'].numericValue / 1024).toFixed(1),
  });
  const failed = Object.values(lhr.categories).flatMap((c) => c.auditRefs.filter((r) => r.weight > 0 || c.id !== 'performance').map((r) => lhr.audits[r.id]).filter((x) => x.score !== null && x.score < 1 && x.scoreDisplayMode !== 'informative' && x.scoreDisplayMode !== 'notApplicable' && x.scoreDisplayMode !== 'manual').map((x) => `${c.id}: ${x.id} (${x.score}) ${x.displayValue || ''}`));
  console.log(`run ${n}:`, JSON.stringify(runs.at(-1)));
  if (n === 1 && failed.length) console.log('  not perfect:\n   ' + [...new Set(failed)].join('\n   '));
}
const median = (key) => runs.map((r) => r[key]).sort((x, y) => x - y)[1];
console.log('median:', JSON.stringify(Object.fromEntries(Object.keys(runs[0]).map((k) => [k, median(k)]))));
await local?.close();
