// The site's own checks. Everything here runs against a local copy served under a sub-path.
// Usage: node tools/site/check.mjs [--quick | --engine=webkit]
//   quick: Chromium only. engine: that browser only, so the three can run side by side.
import { chromium, webkit, firefox } from 'playwright-core';
import { readFile, readdir, stat } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { serve, SITE } from './serve.mjs';

const quick = process.argv.includes('--quick');
// Screenshots the checks take go beside the other notes: the repository's docs/site, or SITE_NOTES when it is set.
const NOTES = path.resolve(process.env.SITE_NOTES || path.resolve(SITE, '../docs/site'));
const only = process.argv.find((a) => a.startsWith('--engine='))?.slice(9);
const BROWSERS = { chromium, webkit, firefox };
if (only && !BROWSERS[only]) throw new Error(`No browser called "${only}"`);
const ENGINES = only ? { [only]: BROWSERS[only] } : quick ? { chromium } : BROWSERS;
const results = [];
const note = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const check = async (name, fn) => { try { const d = await fn(); note(name, true, d || ''); } catch (e) { note(name, false, String(e.message || e).split('\n')[0].slice(0, 220)); } };
const must = (cond, msg) => { if (!cond) throw new Error(msg); };

async function files(dir, base = '') {
  const out = [];
  for (const name of await readdir(dir)) {
    const full = path.join(dir, name);
    if ((await stat(full)).isDirectory()) out.push(...(await files(full, `${base}${name}/`)));
    else out.push(`${base}${name}`);
  }
  return out;
}
const all = await files(SITE);
const text = Object.fromEntries(await Promise.all(all.filter((f) => /\.(html|css|js|txt|xml|svg)$/.test(f)).map(async (f) => [f, await readFile(path.join(SITE, f), 'utf8')])));
const pages = all.filter((f) => f.endsWith('.html'));
const visible = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ');

// ---- Files on disk ----
await check('the package name appears nowhere before launch', () => {
  const state = /data-launch="(\w+)"/.exec(text['index.html'])[1];
  const hits = Object.entries(text).filter(([, t]) => /bungee-irci|npx /.test(t)).map(([f]) => f);
  if (state === 'prelaunch') must(!hits.length, `found in ${hits.join(', ')}`);
  if (state === 'prelaunch') return 'state: prelaunch';
  must(/<code data-cmd>npx bungee-irci<!--/.test(text['index.html']), 'live, but the command is missing');
  let onNpm = true;
  try { execFileSync('npm', ['view', 'bungee-irci', 'version'], { stdio: 'ignore' }); } catch { onNpm = false; }
  return onNpm ? 'state: live, and the package is on npm' : 'state: live. WARNING: the package is NOT on npm yet. Publish it before this site goes public';
});
await check('no word the brief rules out', () => {
  const bad = /\bcords?\b|revolutionary|seamless|supercharge|AI-powered|game-changing|\b10x\b|Y Combinator|\binvestors?\b/i;
  for (const f of ['index.html', '404.html']) { const m = bad.exec(visible(text[f])); must(!m, `"${m?.[0]}" in ${f}`); }
});
await check('nothing is loaded from another server', () => {
  for (const [f, t] of Object.entries(text)) {
    const m = /(?:src|href)\s*=\s*["'](?:https?:)?\/\/[^"']+|url\(\s*["']?(?:https?:)?\/\//.exec(t.replace(/<a [^>]*>/g, '').replace(/<link rel="canonical"[^>]*>/g, ''));
    must(!m || /\.(xml|txt)$/.test(f) || f.endsWith('.svg'), `${f}: ${m?.[0]}`);
  }
});
await check('every address is relative, and every link resolves', () => {
  let n = 0;
  for (const f of pages) {
    const html = text[f];
    const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    for (const m of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
      const to = m[1];
      n++;
      if (/^(https:|data:)/.test(to)) continue;
      if (f === '404.html') continue; // served at any depth, so its one link is an absolute path
      must(!to.startsWith('/'), `${f}: "${to}" starts with a slash`);
      if (to.startsWith('#')) { must(to === '#' || ids.has(to.slice(1)), `${f}: no element for ${to}`); continue; }
      const [there, hash] = to.split('#');
      const file = path.posix.join(path.posix.dirname(f), there.replace(/^\.\/$/, 'index.html'));
      must(all.includes(file), `${f}: "${to}" has no file`);
      must(!hash || text[file].includes(` id="${hash}"`), `${f}: "${to}" has no such part`);
    }
  }
  return `${n} addresses`;
});
await check('one h1, headings in order, landmarks, a skip link', () => {
  for (const f of pages) {
    const html = text[f];
    const levels = [...html.matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));
    must(levels.filter((l) => l === 1).length === 1, `${f}: ${levels.filter((l) => l === 1).length} h1`);
    levels.reduce((a, b) => { must(b <= a + 1, `${f}: h${a} then h${b}`); return b; }, 0);
    must(/<main[\s>]/.test(html), `${f}: no main`);
    if (f !== '404.html') must(/class="skip"/.test(html) && /<header/.test(html) && /<footer/.test(html), `${f}: skip link, header or footer missing`);
    must(!/<img(?![^>]*\salt=)/.test(html), `${f}: an image without alt`);
  }
});
await check('only transform and opacity are animated', () => {
  const css = text['css/site.css'] + text['404.html'];
  for (const m of css.matchAll(/transition:\s*([^;}]+)/g)) for (const part of m[1].split(/,(?![^(]*\))/)) must(/^\s*(transform|opacity|none)\b/.test(part), `transition on "${part.trim()}"`);
  for (const m of css.matchAll(/@keyframes\s+[\w-]+\s*\{((?:[^{}]*\{[^{}]*\})*)/g)) for (const d of m[1].matchAll(/([\w-]+)\s*:/g)) must(['transform', 'opacity'].includes(d[1]), `keyframes animate "${d[1]}"`);
  must(!/will-change/.test(text['css/site.css'].replace(/\.moving \{ will-change: transform; \}/, '')), 'will-change outside the moving state');
});
await check('every claim file exists', () => { must(pages.length >= 6, 'pages missing'); return `${pages.length} pages`; });
await check('the documents are the ones in the repository', () => {
  const r = spawnSync(process.execPath, [path.join(SITE, '../tools/site/docs.mjs'), '--check'], { encoding: 'utf8' });
  must(r.status === 0, r.stderr.trim());
  const listed = [...text['sitemap.xml'].matchAll(/<loc>https:\/\/[^/]+\/bungee\/([^<]*)<\/loc>/g)].map((m) => m[1] || 'index.html').sort();
  must(listed.join() === pages.filter((f) => f !== '404.html').sort().join(), 'the sitemap lists other pages (node tools/site/address.mjs)');
  return `${pages.length} pages`;
});
await check('each test status is the one in the README', async () => {
  const readme = (await readFile(path.join(SITE, '../README.md'), 'utf8')).split('\n').filter((l) => l.startsWith('|'));
  const html = text['index.html'];
  const status = (part) => { const all = [...part.matchAll(/<span class="st (?:ok|part|none)">([^<:]+):?<\/span>/g)].map((m) => m[1]); must(all.length === 1, `${all.length} statuses in "${visible(part).trim().slice(0, 40)}"`); return all[0]; };
  const said = [
    ...[...html.matchAll(/<article class="m-card[^>]*data-name="([^"]+)"[\s\S]*?<\/article>/g)].map((m) => [`**${m[1]}**`, status(m[0])]),
    ...[...html.matchAll(/<div class="a-head"><h3 [^>]*>([^<]+)<\/h3>[\s\S]*?<\/li>/g)].map((m) => [`**${m[1]}**`, status(m[0])]),
    ...[...html.slice(html.indexOf('<table class="platforms')).matchAll(/<tr><th scope="row">([^<]+)<\/th>[\s\S]*?<\/tr>/g)].map((m) => [m[1], status(m[0])]),
  ];
  must(said.length === 13, `found ${said.length} statuses`);
  for (const [name, word] of said) must(readme.some((l) => l.includes(name) && l.includes(word)), `the site says "${word}" for ${name}, the README does not`);
  return said.map(([name, word]) => `${name.replaceAll('*', '')}: ${word}`).join(', ');
});
await check('the questions search engines read are the ones on the page', () => {
  const html = text['index.html'];
  const shown = [...html.matchAll(/<details><summary>([^<]+)<\/summary><p>([\s\S]*?)<\/p><\/details>/g)].map((m) => [m[1], m[2].replace(/<[^>]+>/g, '')]);
  const told = [...html.matchAll(/<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/g)].map((m) => JSON.parse(m[1])).find((d) => d['@type'] === 'FAQPage').mainEntity.map((q) => [q.name, q.acceptedAnswer.text]);
  must(shown.length === told.length, `${shown.length} on the page, ${told.length} for search engines`);
  for (const [i, q] of shown.entries()) must(q.join('\n') === told[i].join('\n'), `they differ at "${q[0]}"`);
  return `${shown.length} questions`;
});
await check('weights', async () => {
  const gz = (f) => gzipSync(text[f] ?? '').length;
  const raw = async (f) => (await stat(path.join(SITE, f))).size;
  const js = all.filter((f) => f.endsWith('.js')).reduce((n, f) => n + gz(f), 0);
  const css = gz('css/site.css');
  let fonts = 0;
  for (const f of all.filter((x) => x.endsWith('.woff2'))) fonts += await raw(f);
  const first = gz('index.html') + css + js + fonts + (await raw('favicon.svg'));
  must(js <= 60_000, `JS ${js}`); must(css <= 30_000, `CSS ${css}`); must(fonts <= 120_000, `fonts ${fonts}`); must(first <= 350_000, `first load ${first}`);
  return `first load ${(first / 1024).toFixed(1)} KB: html ${(gz('index.html') / 1024).toFixed(1)}, css ${(css / 1024).toFixed(1)} gz (${(text['css/site.css'].length / 1024).toFixed(1)} raw), js ${(js / 1024).toFixed(1)} gz, fonts ${(fonts / 1024).toFixed(1)}`;
});

// ---- In the browser ----
const site = await serve();
const deep = await serve({ base: '/a/b/c/' });
const WIDTHS = [320, 360, 390, 480, 768, 1024, 1280, 1440, 1920, 2560];

for (const [engine, type] of Object.entries(ENGINES)) {
  const browser = await type.launch();
  const open = async (query = 'still=1', options = {}) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark', ...options });
    const page = await context.newPage();
    const problems = [];
    const requests = [];
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()));
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('request', (r) => requests.push(r.url()));
    await page.goto(`${options.address || site.address}${options.page || ''}${query ? `?${query}` : ''}`, { waitUntil: 'load' });
    if (!options.page && options.javaScriptEnabled !== false) await page.waitForFunction('window.bungeeReady', null, { timeout: 5000 });
    return { page, context, problems, requests };
  };
  const sweep = (page) => page.evaluate(async () => { for (let y = 0; y < document.documentElement.scrollHeight; y += 500) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 70)); } scrollTo(0, 0); });

  await check(`${engine}: no console errors or warnings, no request to another server, no cookie`, async () => {
    let n = 0;
    for (const p of ['', 'security.html', 'credits.html', 'privacy.html', 'licence.html', 'docs/index.html', 'docs/coding-agents.html', 'nothing-here']) {
      const { page, context, problems, requests } = await open(p ? '' : 'speed=8', { page: p });
      await sweep(page);
      await page.waitForTimeout(p ? 150 : 2600);
      const real = problems.filter((t) => !(p === 'nothing-here' && /404/.test(t)));
      must(!real.length, `${p || 'index'}: ${real[0]}`);
      const away = requests.filter((u) => !u.startsWith(site.address) && !u.startsWith('data:'));
      must(!away.length, `${p || 'index'} asked for ${away[0]}`);
      must((await page.evaluate(() => document.cookie)) === '', 'a cookie was set');
      const stored = await page.evaluate(() => [Object.keys(localStorage), Object.keys(sessionStorage)]);
      must(!stored[0].length && stored[1].every((k) => k === 'bungee-intro'), `storage: ${JSON.stringify(stored)}`);
      n += requests.length;
      await context.close();
    }
    return `${n} requests, all local`;
  });

  await check(`${engine}: no sideways scroll from 320 to 2560`, async () => {
    const { page, context } = await open('still=1');
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: 800 });
      await page.waitForTimeout(60);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      must(over <= 0, `${over}px too wide at ${w}`);
    }
    await context.close();
    return WIDTHS.join(', ');
  });

  await check(`${engine}: works from a deeper folder`, async () => {
    const { page, context, problems } = await open('still=1', { address: deep.address });
    await sweep(page);
    must(!problems.length, problems[0]);
    must(deep.hits.every((h) => h.startsWith('/a/b/c/')), `left the folder: ${deep.hits.find((h) => !h.startsWith('/a/b/c/'))}`);
    must(await page.evaluate(() => document.fonts.check('760 20px "Anybody Wide"')), 'the headline font did not load');
    await context.close();
  });

  await check(`${engine}: a scripted click cannot approve, a real one can`, async () => {
    const { page, context } = await open('still=1');
    await page.locator('#c-desk').scrollIntoViewIfNeeded();
    await page.evaluate(() => document.getElementById('c-yes').click());
    must(/script/.test(await page.textContent('#c-out')), 'the scripted click was not refused');
    must((await page.textContent('#c-send')) === 'Send', 'Send ran on a scripted click');
    await page.evaluate(() => document.getElementById('c-yes').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    must((await page.textContent('#c-send')) === 'Send', 'Send ran on a made-up event');
    await page.click('#c-yes');
    must(/Sent\./.test(await page.textContent('#c-out')) && (await page.textContent('#c-send')) === 'Sent', 'a real click did not send');
    await page.click('#c-again');
    await page.focus('#c-no');
    await page.keyboard.press('Enter');
    must(/Not sent/.test(await page.textContent('#c-out')), 'the keyboard could not say no');
    // Without a mouse, and without moving focus to a button first.
    await page.click('#c-again');
    await page.evaluate(() => { document.activeElement.blur(); dispatchEvent(new KeyboardEvent('keydown', { key: 'y' })); });
    must((await page.textContent('#c-send')) === 'Send' && /key press came from a script/.test(await page.textContent('#c-out')), 'a scripted Y was not refused');
    await page.keyboard.press('Control+y').catch(() => {});
    must((await page.textContent('#c-send')) === 'Send', 'Ctrl+Y sent it');
    await page.keyboard.press('y');
    must((await page.textContent('#c-send')) === 'Sent', 'Y did not send');
    await page.click('#c-again');
    await page.keyboard.press('n');
    must(/Not sent/.test(await page.textContent('#c-out')), 'N did not say no');
    await page.click('#c-again');
    await page.focus('#s-note');
    await page.locator('#c-desk').scrollIntoViewIfNeeded();
    await page.keyboard.type('y');
    must((await page.textContent('#c-send')) === 'Send', 'a y typed into the note sent it');
    await context.close();
  });

  await check(`${engine}: snap back reverses, keeps the visitor's change, and never runs Send`, async () => {
    const { page, context } = await open('still=1');
    await page.locator('#s-desk').scrollIntoViewIfNeeded();
    const state = () => page.evaluate(() => ({ name: document.getElementById('s-name').textContent, note: document.getElementById('s-note').value, pin: document.getElementById('s-switch').classList.contains('on'), dot: document.getElementById('s-pin-dot').classList.contains('on'), now: document.getElementById('s-handle').getAttribute('aria-valuenow'), outs: [...document.querySelectorAll('#s-steps .step-out')].map((e) => e.textContent) }));
    let s = await state();
    must(s.name === 'packing-list.txt' && s.pin && s.dot && s.now === '4', `start: ${JSON.stringify(s)}`);
    await page.click('#s-snap');
    s = await state();
    must(s.name === 'untitled.txt' && s.note === '' && !s.pin && !s.dot && s.now === '0', `after snap back: ${JSON.stringify(s)}`);
    must(/Put back/.test(s.outs[0]) && /can’t check/.test(s.outs[3]) && /Not run/.test(s.outs[4]), `results: ${s.outs.join(' | ')}`);
    await page.click('#s-redo');
    await page.fill('#s-note', 'Passport and my own list');
    await page.click('#s-snap');
    s = await state();
    must(s.note === 'Passport and my own list' && /Left as you have it/.test(s.outs[1]) && s.name === 'untitled.txt', `the visitor's change: ${JSON.stringify(s)}`);
    await page.fill('#s-note', '');
    await page.click('#s-redo');
    await page.focus('#s-handle');
    await page.keyboard.press('ArrowLeft');
    s = await state();
    must(s.now === '3' && !s.dot && s.pin, `arrow key: ${JSON.stringify(s)}`);
    await page.keyboard.press('Home');
    must((await state()).now === '0', 'Home did not go to the start');
    await page.keyboard.press('End');
    must((await state()).now === '4', 'End did not go to the end');
    const box = await page.locator('#s-track').boundingBox();
    await page.mouse.move(box.x + box.width, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
    must((await state()).now === '2', `drag to the middle gave ${(await state()).now}`);
    await context.close();
  });

  // The first screen: what its three small apps show, as one line each.
  const apps = (page) => page.evaluate(() => {
    const v = (id) => document.querySelector(`#${id} .v`).textContent;
    return {
      pics: [...document.querySelectorAll('#w-pics .v')].map((e) => e.textContent).join('|'),
      diary: [v('d-what'), v('d-from'), document.getElementById('d-meet').classList.contains('on') ? 'on' : 'off'].join('|'),
      form: [v('h-name'), v('h-email'), v('h-plan'), document.getElementById('h-check').classList.contains('on') ? 'on' : 'off'].join('|'),
      front: document.querySelector('.screen .win.front').id, face: document.getElementById('h-screen').dataset.face, pill: document.getElementById('h-doing').textContent,
    };
  });
  const BEFORE = { pics: 'IMG_187|IMG_204|IMG_219|IMG_193|IMG_211', diary: '||off', form: '|||off' };
  const AFTER = { pics: 'Harbour 1|Harbour 3|Harbour 5|Harbour 2|Harbour 4', diary: 'Plan the fair|13:00|on', form: 'Mira Costa|mira@example.com|Team|on' };

  await check(`${engine}: the hero does each of its three jobs, and snaps back from its button and from the ring`, async () => {
    const { page, context } = await open('still=1');
    let a = await apps(page);
    must(a.pics === AFTER.pics && a.diary === AFTER.diary && a.form === AFTER.form && a.pill === 'Done' && a.front === 'w-pics', `start: ${JSON.stringify(a)}`);
    must((await page.textContent('#h-asked')) === '“Rename these pictures Harbour 1 to 5, in the order they were taken”', 'the still page does not show what was said');
    await page.click('#h-snap');
    a = await apps(page);
    must(a.pics === BEFORE.pics && a.pill === 'Snapped back', `after the button: ${JSON.stringify(a)}`);
    must((await page.textContent('#h-snap-word')) === 'Do it again', 'the button did not offer to do it again');
    await page.click('#h-snap');
    must((await apps(page)).pics === AFTER.pics, 'doing it again did not rename the pictures');
    await page.focus('#pull-ring');
    await page.keyboard.press('Enter');
    must((await apps(page)).pics === BEFORE.pics, 'Enter on the ring did not snap back');
    for (const job of ['diary', 'form', 'pics']) {
      await page.click(`[data-job="${job}"]`);
      a = await apps(page);
      must(a[job] === AFTER[job] && a.front === (job === 'pics' ? 'w-pics' : `w-${job}`), `${job}: ${JSON.stringify(a)}`);
      must((await page.locator('#h-steps .step').count()) === { diary: 3, form: 4, pics: 5 }[job], `${job}: the journal has another number of steps`);
      await page.click('#h-snap');
      must((await apps(page))[job] === BEFORE[job], `${job} did not snap back`);
      must(/asked the app to undo/.test(await page.textContent('#h-result')) === (job === 'diary'), `${job}: the wrong thing is said about the press`);
    }
    await context.close();
    // The same with motion on: nothing left over from the spoken words may lie over the button.
    const live = await open('intro=0&speed=8');
    for (const job of ['diary', 'form']) {
      await live.page.click(`[data-job="${job}"]`);
      await live.page.waitForFunction(() => document.getElementById('h-doing').textContent === 'Done' && !document.getElementById('h-snap').disabled, null, { timeout: 9000 });
      must((await apps(live.page))[job] === AFTER[job], `${job} did not finish with motion on`);
      await live.page.click('#h-snap', { timeout: 2000 });
      await live.page.waitForFunction(() => document.getElementById('h-doing').textContent === 'Snapped back' && !document.getElementById('h-snap').disabled, null, { timeout: 5000 });
      must((await apps(live.page))[job] === BEFORE[job], `${job} did not snap back with motion on`);
    }
    await live.context.close();
  });

  await check(`${engine}: the job is said, not typed, and holding the key talks for as long as it is held`, async () => {
    const { page, context } = await open('', {});
    const face = (name) => page.waitForFunction((n) => document.getElementById('h-screen').dataset.face === n, name, { timeout: 9000 });
    const down = () => page.evaluate(() => document.getElementById('h-key').classList.contains('down'));
    await face('listen');
    must(await down(), 'the key is not down while someone talks');
    must(await page.evaluate(() => getComputedStyle(document.querySelector('#h-bar .eq')).display !== 'none' && getComputedStyle(document.querySelector('#h-bar .bp-mark')).display === 'none'), 'the pill does not show its three bars');
    must((await apps(page)).pics === BEFORE.pics, 'a picture was renamed before the words were heard');
    await face('heard');
    must((await page.textContent('#h-doing')) === '“Rename these pictures Harbour 1 to 5, in the order they were taken”' && !(await down()), 'the pill does not show what it heard, or the key is still down');
    // The visitor takes over, with the mouse on the page's key: the next job, and it listens until they let go.
    await page.locator('#h-key').scrollIntoViewIfNeeded();
    const box = await page.locator('#h-key').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await face('listen');
    await page.waitForTimeout(4600);
    let a = await apps(page);
    must(a.face === 'listen' && a.front === 'w-diary' && a.diary === BEFORE.diary, `while held: ${JSON.stringify(a)}`);
    must((await page.evaluate(() => [...document.querySelectorAll('#h-said span')].filter((w) => w.style.opacity !== '0').map((w) => w.textContent).join(' '))) === 'Add ‘Plan the fair’ at the first hour Priya and I are both free', 'the words are not all there');
    await page.mouse.up();
    await face('heard');
    // Then with the real key on the keyboard, cutting that job short. Let go at once and it still says the whole sentence.
    await face('work');
    await page.keyboard.down('Alt');
    await face('listen');
    must((await apps(page)).diary === AFTER.diary, 'the job that was cut short is not finished');
    await page.keyboard.up('Alt');
    await face('heard');
    must((await page.textContent('#h-doing')) === '“Fill in the sign-up form with my details”', `heard ${await page.textContent('#h-doing')}`);
    await context.close();
    const still = await open('still=1');
    must(await still.page.evaluate(() => [...document.querySelectorAll('.eq')].every((e) => getComputedStyle(e).display === 'none')), 'bars showing on the still page');
    await still.context.close();
  });

  await check(`${engine}: the first screen plays all three jobs by itself, through a scroll, and gives way to the visitor's pointer`, async () => {
    const { page, context } = await open('', {});
    must(await page.evaluate(() => document.documentElement.classList.contains('intro-on')), 'no intro on a first visit');
    if (engine === 'chromium') {
      await page.waitForFunction(() => document.querySelector('#w-pics .v').textContent === 'Harbour 1', null, { timeout: 12000 });
      const box = await page.locator('#w-pics').boundingBox();
      await page.mouse.move(box.x + 30, box.y + 30, { steps: 4 });
      await page.waitForTimeout(100);
      must((await apps(page)).pill === 'Paused while you use the mouse', `did not pause: ${(await apps(page)).pill}`);
      const before = (await apps(page)).pics;
      await page.waitForTimeout(700);
      must((await apps(page)).pics === before, 'kept going while paused');
      await page.mouse.move(5, 5, { steps: 3 });
      await page.waitForTimeout(120);
      must((await apps(page)).pill !== 'Paused while you use the mouse', 'did not carry on');
    }
    // A stop part-way leaves all three done.
    await page.click('#stop-motion');
    must(!(await page.evaluate(() => document.documentElement.classList.contains('intro-on'))), 'Stop motion did not end it');
    const a = await apps(page);
    must(a.pics === AFTER.pics && a.diary === AFTER.diary && a.form === AFTER.form && a.pill === 'Done', `stopped part-way: ${JSON.stringify(a)}`);
    must(await page.evaluate(() => document.documentElement.classList.contains('first')), 'the headline did not arrive on a first visit');
    await page.reload({ waitUntil: 'load' });
    must(!(await page.evaluate(() => document.documentElement.classList.contains('first'))), 'the headline arrived again in the same tab');
    must(await page.evaluate(() => document.documentElement.classList.contains('intro-on')), 'the screen did not build itself again');
    await page.goto(`${site.address}?intro=0`, { waitUntil: 'load' });
    must(!(await page.evaluate(() => document.documentElement.classList.contains('intro-on'))), 'intro=0 did not skip it');
    await context.close();
    // Left alone it does all three. A scroll away and back, a key and a press elsewhere don't end it.
    const whole = await open('speed=8');
    const seen = (what, name) => whole.page.waitForFunction(([w, n]) => document.getElementById('h-doing').textContent === w && document.querySelector('.screen .win.front').id === n, [what, name], { timeout: 12000 }).catch(() => { throw new Error(`never saw "${what}" on ${name}`); });
    await seen('Snapped back', 'w-pics');
    must((await apps(whole.page)).pics === BEFORE.pics, 'the first job was not put back');
    await whole.page.evaluate(() => scrollTo({ top: 2400, behavior: 'instant' }));
    await whole.page.waitForTimeout(500);
    const away = await apps(whole.page);
    await whole.page.waitForTimeout(500);
    must(JSON.stringify(await apps(whole.page)) === JSON.stringify(away), 'it went on while nobody could see it');
    await whole.page.keyboard.press('ArrowUp');
    await whole.page.mouse.click(4, 400);
    await whole.page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    await seen('Done', 'w-diary');
    await seen('Done', 'w-form');
    await whole.page.waitForFunction(() => !document.documentElement.classList.contains('intro-on'), null, { timeout: 5000 });
    const end = await apps(whole.page);
    must(end.diary === AFTER.diary && end.form === AFTER.form, `at the end: ${JSON.stringify(end)}`);
    await whole.context.close();
  });

  await check(`${engine}: a job's time runs for as long as it took, and the ring at the end leads back to the top`, async () => {
    const { page, context } = await open('intro=0&speed=8');
    const rows = await page.evaluate(() => [...document.querySelectorAll('.ask-row')].map((r) => [Number(r.dataset.ms), r.querySelector('.ask-s').textContent]));
    must(rows.length === 6 && rows.every(([ms, s]) => (ms / 1000).toFixed(1) === s), `a time differs from its run: ${JSON.stringify(rows)}`);
    const row = page.locator('.ask-row').last();
    await row.scrollIntoViewIfNeeded();
    await page.waitForTimeout(700);
    await row.locator('button').click();
    must(await row.evaluate((r) => r.classList.contains('on')) && (await page.locator('.ask-row.on').count()) === 1, 'pressing a time did not start it, or two run at once');
    await page.waitForFunction(() => !document.querySelector('.ask-row.on'), null, { timeout: 6000 });
    must((await row.locator('.ask-s').textContent()) === '5.4', 'the time did not come back');
    await page.locator('#end-ring').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => scrollY < 4, null, { timeout: 9000 });
    await context.close();
  });

  await check(`${engine}: a phone can't be pushed sideways while things move`, async () => {
    const { page, context } = await open('intro=0&speed=3', { viewport: { width: 390, height: 844 }, hasTouch: true });
    for (let y = 0; y < await page.evaluate(() => document.documentElement.scrollHeight); y += 1500) {
      await page.evaluate((v) => scrollTo({ top: v, behavior: 'instant' }), y);
      await page.waitForTimeout(160);
      const x = await page.evaluate(() => { scrollBy({ left: 300, behavior: 'instant' }); const at = scrollX; scrollTo({ left: 0, behavior: 'instant' }); return at; });
      must(x === 0, `it moved ${x}px at ${y}`);
    }
    await context.close();
  });

  await check(`${engine}: Esc twice, and the Stop motion button, stop everything`, async () => {
    const { page, context } = await open('intro=0');
    await page.keyboard.press('Escape');
    must(!(await page.evaluate(() => document.documentElement.classList.contains('stopped'))), 'one Esc was enough');
    await page.keyboard.press('Escape');
    must(await page.evaluate(() => document.documentElement.classList.contains('stopped')), 'Esc twice did not stop motion');
    must((await page.getAttribute('#stop-motion', 'aria-pressed')) === 'true', 'the button does not show it');
    await sweep(page);
    must(await page.evaluate(() => [...document.querySelectorAll('.ptr')].every((p) => getComputedStyle(p).display === 'none')), 'a pointer is still showing');
    must(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length === 0), 'something is still running');
    await page.click('#stop-motion');
    must(!(await page.evaluate(() => document.documentElement.classList.contains('stopped'))), 'the button did not switch motion back on');
    await context.close();
  });

  await check(`${engine}: the privacy switch, the model slot and the instant commands answer`, async () => {
    const { page, context } = await open('still=1');
    await page.click('#p-switch');
    must((await page.getAttribute('#p-grid', 'data-mode')) === 'cloud' && (await page.getAttribute('#p-switch', 'aria-checked')) === 'false', 'the switch did not flip');
    must(/provider/.test(await page.locator('#p-read .when-cloud').innerText()), 'the readout did not change');
    await page.getByRole('button', { name: /Anthropic/ }).click();
    must((await page.textContent('#m-slot-in')) === (await page.textContent('.m-card[data-name="Anthropic"]')), 'the slot did not take the model');
    await page.click('.cmd[data-cmd="tab"]');
    must((await page.locator('#f-tabs .tab').count()) === 2 && /No model was asked/.test(await page.textContent('#f-out')), 'new tab did nothing');
    must((await page.textContent('#f-heard')) === '“new tab”', 'the pill did not show what it heard');
    await page.click('.cmd[data-cmd="scroll"]');
    must(/translate3d\(0px, -62px/.test(await page.evaluate(() => document.getElementById('f-page').style.transform)), 'scroll down did nothing');
    await context.close();
  });

  await check(`${engine}: the coding agent's steps are done, stop at Publish, and snap back`, async () => {
    const state = (page) => page.evaluate(() => ({ ticks: ['a-tests', 'a-log-ok'].map((id) => document.getElementById(id).classList.contains('on')).join(), status: document.querySelector('#a-status .v').textContent, note: document.querySelector('#a-note .v').textContent, tag: document.getElementById('a-tag').textContent, said: document.getElementById('a-ask').textContent }));
    const DONE = { ticks: 'true,true', status: 'Ready', note: 'Fixes the login timeout', tag: 'Needs your yes', said: 'Run the tests, then do the release checklist.' };
    const BACK = { ...DONE, ticks: 'false,false', status: '', note: '', tag: 'Snapped back' };
    const same = async (page, want, when) => { const got = await state(page); must(JSON.stringify(got) === JSON.stringify(want), `${when}: ${JSON.stringify(got)}`); };
    const { page, context } = await open('still=1');
    await same(page, DONE, 'without motion');
    await page.click('#a-snap');
    await same(page, BACK, 'after snap back');
    await page.click('#a-snap');
    await same(page, DONE, 'run again');
    for (const id of ['claude-code', 'codex', 'antigravity']) must((await page.textContent(`#cmd-${id}`)) === `npx bungee-irci connect ${id}`, `${id} shows another command`);
    await context.close();
    // Playing by itself: it starts from an empty checklist, ends waiting for a yes, and a stop part-way ends in the same place.
    const live = await open('intro=0&speed=8');
    await live.page.locator('#a-desk').evaluate((el) => el.scrollIntoView());
    await live.page.waitForFunction(() => /^Working/.test(document.getElementById('a-tag').textContent), null, { timeout: 8000 });
    must(await live.page.locator('#a-snap').isDisabled(), 'Snap back can be pressed while the steps run');
    await live.page.waitForFunction(() => document.getElementById('a-tag').textContent === 'Needs your yes' && !document.getElementById('a-snap').disabled, null, { timeout: 8000 });
    await same(live.page, DONE, 'after playing');
    await live.context.close();
    const cut = await open('intro=0');
    await cut.page.locator('#a-desk').evaluate((el) => el.scrollIntoView());
    await cut.page.waitForFunction(() => document.getElementById('a-ask').textContent.length > 3 && document.getElementById('a-tag').textContent === 'Ready', null, { timeout: 8000 });
    await cut.page.click('#stop-motion');
    await same(cut.page, DONE, 'stopped part-way');
    await cut.context.close();
  });

  await check(`${engine}: with scripts off, every word is still there`, async () => {
    const { page, context } = await open('', { javaScriptEnabled: false });
    must(await page.locator('h1').isVisible(), 'no headline');
    for (const id of ['ask-title', 'snap-title', 'control-title', 'privacy-title', 'models-title', 'agents-title', 'fast-title', 'numbers-title', 'how-title', 'get-title', 'q-title']) must(await page.locator(`#${id}`).isVisible(), `${id} is hidden`);
    must((await page.locator('.m-card').first().isVisible()) && (await page.locator('.m-card').count()) === 6, 'the model list is hidden');
    must((await page.textContent('#w-pics .v')) === 'Harbour 1' && (await page.locator('#h-steps .step').count()) === 5, 'the hero demo is empty');
    must((await page.locator('.ask-row').last().isVisible()) && (await page.locator('.ask-row button').count()) === 0, 'the jobs are hidden, or have a button that does nothing');
    must(!(await page.locator('#stop-motion').isVisible()), 'a control that needs scripts is showing');
    const hidden = await page.evaluate(() => [...document.querySelectorAll('.rise')].filter((e) => getComputedStyle(e).opacity !== '1').length);
    must(hidden === 0, `${hidden} things are faded out`);
    if (engine === 'chromium') await page.screenshot({ path: path.join(NOTES, 'shots/no-scripts.png'), fullPage: true }).catch(() => {});
    await context.close();
  });

  await check(`${engine}: with reduced motion, finished states and no pointer`, async () => {
    const { page, context } = await open('', { reducedMotion: 'reduce' });
    must(await page.evaluate(() => document.documentElement.classList.contains('still')), 'not marked still');
    await sweep(page);
    must(await page.evaluate(() => document.getAnimations().length === 0), 'an animation is running');
    must(await page.evaluate(() => [...document.querySelectorAll('.ptr')].every((p) => getComputedStyle(p).display === 'none')), 'a pointer is showing');
    must((await page.textContent('#h-doing')) === 'Done', 'the hero is not in its finished state');
    await page.click('#h-snap');
    must((await page.textContent('#w-pics .v')) === 'IMG_187', 'snap back did not work without motion');
    if (engine === 'chromium') await page.screenshot({ path: path.join(NOTES, 'shots/reduced-motion.png'), fullPage: true }).catch(() => {});
    await context.close();
  });

  await check(`${engine}: the keyboard reaches everything, with a visible ring`, async () => {
    const { page, context } = await open('still=1');
    const seen = new Set();
    let ringless = '';
    for (let i = 0; i < 120; i++) {
      await page.keyboard.press('Tab');
      const info = await page.evaluate(() => { const a = document.activeElement; if (!a || a === document.body) return null; const s = getComputedStyle(a); return { key: a.id || a.textContent.trim().slice(0, 24) || a.tagName, ring: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2 }; });
      if (!info) continue;
      if (info.key === 'Skip to the content' && seen.size > 20) break; // round again
      seen.add(info.key);
      if (!info.ring) ringless = info.key;
    }
    must(!ringless, `no focus ring on "${ringless}"`);
    must([...seen].some((k) => /^Copy/.test(k)), 'Tab never reached the Copy button');
    for (const id of ['pull-ring', 'h-snap', 'h-key', 'end-ring', 's-note', 's-handle', 's-snap', 'c-no', 'c-yes', 'p-switch', 'a-snap', 'copy-claude-code', 'copy-codex', 'copy-antigravity', 'how-play', 'stop-motion']) must(seen.has(id), `Tab never reached #${id}`);
    await context.close();
    return `${seen.size} stops`;
  });

  await check(`${engine}: the documentation reads well at any width, copies commands, and works without scripts`, async () => {
    const { page, context } = await open('', { page: 'docs/index.html' });
    for (const name of pages.filter((f) => f.startsWith('docs/'))) {
      if (name !== 'docs/index.html') await page.goto(`${site.address}${name}`, { waitUntil: 'load' });
      must((await page.locator('.d-side [aria-current="page"]').count()) === 1, `${name} is not marked in the list of docs`);
      for (const w of [320, 390, 768, 1024, 1440]) {
        await page.setViewportSize({ width: w, height: 800 });
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        must(over <= 0, `${name} is ${over}px too wide at ${w}`);
        must((await page.locator('.d-side').isVisible()) !== (await page.locator('.d-menu').isVisible()), `${name} at ${w}: the list of docs is shown twice or not at all`);
      }
    }
    await page.goto(`${site.address}docs/coding-agents.html`, { waitUntil: 'load' });
    await page.evaluate(() => { window.copied = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.copied.push(t); } } }); });
    await page.locator('.d-code .copy').first().click();
    must((await page.evaluate(() => window.copied.join())) === 'npx bungee-irci connect claude-code', 'Copy took something else');
    await page.locator('.d-toc a', { hasText: 'Disconnect' }).click();
    must(page.url().endsWith('#disconnect'), 'the list of parts did not lead there');
    await context.close();
    const bare = await open('', { page: 'docs/without-a-mouse.html', javaScriptEnabled: false });
    must((await bare.page.locator('.d-main h2').count()) >= 5 && (await bare.page.locator('.copy').count()) === 0, 'without scripts the page is not whole');
    await bare.context.close();
    return `${pages.filter((f) => f.startsWith('docs/')).length} pages`;
  });

  await check(`${engine}: the 404 page is styled and leads home`, async () => {
    const { page, context } = await open('', { page: 'no/such/page' });
    must((await page.textContent('h1')) === 'Nothing to click here.', 'not the 404 page');
    must(await page.evaluate(() => document.fonts.check('760 20px "Anybody Wide"')), 'its font is missing');
    must((await page.getAttribute('a', 'href')) === '/bungee/', 'its link does not lead home');
    await context.close();
  });
  await browser.close();
}

// No long task during the intro on a slow phone: Chromium, 4x CPU slowdown, three runs.
await check('chromium at 4x slowdown: no task over 50 ms during the intro (best two of three runs)', async () => {
  const runs = [];
  for (let n = 0; n < 3; n++) {
    const browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.addInitScript(() => { window.longTasks = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.longTasks.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: 'longtask', buffered: true }); });
    await page.goto(site.address, { waitUntil: 'load' });
    await page.waitForTimeout(15000);
    runs.push(await page.evaluate(() => window.longTasks));
    await browser.close();
  }
  // The first second is the page's own parse, style and layout; after that the intro is all that runs.
  const during = runs.map((tasks) => tasks.filter(([start]) => start > 1000));
  const report = `each run as (start, ms): while loading ${JSON.stringify(runs.map((t) => t.filter(([s]) => s <= 1000)))}, during the intro ${JSON.stringify(during)}`;
  must(during.filter((t) => t.length === 0).length >= 2, report);
  return report;
});

await site.close();
await deep.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
