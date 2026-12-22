// Screenshots at the six sizes in three engines, and a film strip of the motion.
// Usage: node tools/site/shots.mjs <name> [--query still=1] [--film 14] [--engines chromium,webkit,firefox]
//        [--sizes 390x844,1440x900] [--full] [--at '#snap-back']
import { chromium, webkit, firefox } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './serve.mjs';

const args = process.argv.slice(2);
const name = args[0] || 'pass';
const opt = (k, d) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
const flag = (k) => args.includes(`--${k}`);
const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.env.SHOTS_DIR || path.join(process.env.SITE_NOTES || path.resolve(here, '../../docs/site'), 'shots'), name);
const SIZES = opt('sizes', '360x800,390x844,768x1024,1280x800,1440x900,1920x1080').split(',').map((s) => s.split('x').map(Number));
const ENGINES = { chromium, webkit, firefox };
const engines = opt('engines', 'chromium,webkit,firefox').split(',');
const query = opt('query', 'still=1');
const film = Number(opt('film', 0));
const at = opt('at', '');
const page404 = opt('page', '');

await mkdir(out, { recursive: true });
const site = await serve();
const url = `${site.address}${page404}${query ? `?${query}` : ''}`;
const problems = [];

for (const engine of engines) {
  const browser = await ENGINES[engine].launch();
  for (const [width, height] of SIZES) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: width < 800 ? 2 : 1, hasTouch: width < 800 && engine !== 'firefox', colorScheme: 'dark' });
    const page = await context.newPage();
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(`${engine} ${width}: ${m.type()} ${m.text()}`));
    page.on('pageerror', (e) => problems.push(`${engine} ${width}: ${e.message}`));
    await page.goto(url, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    if (flag('scroll')) await page.evaluate(async () => { for (let y = 0; y < document.documentElement.scrollHeight; y += 400) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); } scrollTo(0, 0); });
    if (at) await page.locator(at).scrollIntoViewIfNeeded();
    await page.waitForTimeout(350);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (wide > 0) problems.push(`${engine} ${width}: page is ${wide}px wider than the screen`);
    const tile = Number(opt('tiles', 0));
    if (tile) {
      // The whole page as tiles, so each can be looked at closely.
      const tall = await page.evaluate(() => document.documentElement.scrollHeight);
      for (let y = 0, n = 1; y < tall; y += tile, n++) {
        await page.screenshot({ path: path.join(out, `${engine}-${width}-tile${String(n).padStart(2, '0')}.png`), fullPage: true, clip: { x: 0, y, width, height: Math.min(tile, tall - y) } });
      }
    } else await page.screenshot({ path: path.join(out, `${engine}-${width}x${height}.png`), fullPage: flag('full') });
    if (wide > 0) {
      const culprits = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((el) => el.getBoundingClientRect().right > innerWidth + 1 && getComputedStyle(el).position !== 'fixed').slice(0, 6).map((el) => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${el.className}`.slice(0, 60)));
      problems.push(`  wide: ${culprits.join(' | ')}`);
    }
    await context.close();
  }
  await browser.close();
}

if (film) {
  // A frame every 250 ms, laid out as one sheet.
  const [width, height] = opt('filmsize', '1280x800').split('x').map(Number);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width, height }, colorScheme: 'dark' });
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(`film: ${m.type()} ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`film: ${e.message}`));
  const filmQuery = opt('filmquery', '');
  await page.goto(`${site.address}${filmQuery ? `?${filmQuery}` : ''}`, { waitUntil: 'commit' });
  if (at) await page.locator(at).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const frames = [];
  const keep = opt('stills', '').split(',').filter(Boolean).map(Number);
  const t0 = Date.now();
  for (let i = 0; i < film * 4; i++) {
    const due = t0 + i * 250;
    if (due > Date.now()) await page.waitForTimeout(due - Date.now());
    let shot = null;
    // The very first frame can be asked for before the page has painted anything: try again.
    for (let tries = 0; !shot && tries < 4; tries++) shot = await page.screenshot({ type: 'jpeg', quality: keep.includes(i * 0.25) ? 88 : 70 }).catch(() => null);
    if (!shot) continue;
    if (keep.includes(i * 0.25)) await writeFile(path.join(out, `at-${(i * 0.25).toFixed(2)}s.jpg`), shot);
    frames.push(shot.toString('base64'));
  }
  const cols = Number(opt('cols', 6));
  const sheet = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await sheet.setContent(`<body style="margin:0;background:#000;display:grid;grid-template-columns:repeat(${cols},1fr);gap:4px;font:11px monospace;color:#9f9">${frames.map((f, i) => `<div style="position:relative"><img style="width:100%;display:block" src="data:image/jpeg;base64,${f}"><span style="position:absolute;left:4px;top:2px;background:#000a;padding:0 3px">${(i * 0.25).toFixed(2)}s</span></div>`).join('')}</body>`);
  const per = Number(opt('persheet', 24));
  const count = Math.ceil(frames.length / per);
  for (let n = 0; n < count; n++) {
    await sheet.evaluate(([a, b]) => { [...document.body.children].forEach((el, i) => { el.style.display = i >= a && i < b ? '' : 'none'; }); }, [n * per, (n + 1) * per]);
    await sheet.screenshot({ path: path.join(out, `film-${n + 1}.png`), fullPage: true });
  }
  await browser.close();
}

await site.close();
await writeFile(path.join(out, 'problems.txt'), problems.join('\n') + '\n');
console.log(`${out}\n${problems.length ? problems.join('\n') : 'no console problems, no sideways scroll'}`);
