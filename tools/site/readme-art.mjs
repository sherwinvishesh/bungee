// Draws the two pictures in the README: docs/assets/banner.svg and docs/assets/demo.svg.
// Usage: node tools/site/readme-art.mjs
//
// Both are single files with their fonts inside, so they look the same on GitHub as on the site.
// They move with CSS only, stop for people who ask for less motion, and are illustrations: the demo
// plays one of the jobs the website's first screen plays, not a recording.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const out = path.join(root, 'docs/assets');
const font = async (file) => (await readFile(path.join(root, 'websites/fonts', file))).toString('base64');
const [wide, next] = await Promise.all([font('anybody-wide.woff2'), font('atkinson-next.woff2')]);
const FONTS = `@font-face{font-family:"Anybody Wide";src:url(data:font/woff2;base64,${wide}) format("woff2");font-weight:760}
@font-face{font-family:"Atkinson Next";src:url(data:font/woff2;base64,${next}) format("woff2");font-weight:400 700}`;
const C = { ground: '#07090c', panel: '#0c1015', panel2: '#121821', panel3: '#19212c', ink: '#e6ebf0', muted: '#8b97a4', line: '#2a333e', signal: '#c8f53c', on: '#0a0e02', good: '#4fdc9a', deep: ['#0a0e0c', '#0f1610', '#152014', '#1d2d17', '#293f1a'] };
const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
const MARK = (x, y, k, cut) => `<g transform="translate(${x} ${y}) scale(${k})"><circle cx="50" cy="45" r="28" fill="none" stroke="${C.ink}" stroke-width="8"/><path d="M50 45V81.1l9.2-7.9 6.6 14 5.8-2.6-6.6-14.1h12.3z" fill="none" stroke="${cut}" stroke-width="9" stroke-linejoin="round"/><path d="M50 45V81.1l9.2-7.9 6.6 14 5.8-2.6-6.6-14.1h12.3z" fill="${C.signal}"/></g>`;
const POINTER = `<path d="M0 0V26l6.6-5.7 4.8 10.1 4.2-1.9-4.8-10.1h8.9z" transform="scale(1.25)" fill="${C.signal}" stroke="${C.on}" stroke-width="1.4" stroke-linejoin="round"/><rect x="20" y="36" width="66" height="23" rx="8" fill="${C.signal}"/><text x="53" y="52" text-anchor="middle" font-size="14" font-weight="600" style="fill:${C.on}">Bungee</text>`;
const page = (w, h, title, desc, css, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-labelledby="t d">
<title id="t">${esc(title)}</title>
<desc id="d">${esc(desc)}</desc>
<!-- Drawn by tools/site/readme-art.mjs. Fonts: Anybody and Atkinson Hyperlegible Next, OFL 1.1 (websites/fonts). -->
<style>${FONTS}
text{font-family:"Atkinson Next",-apple-system,"Segoe UI",Helvetica,Arial,sans-serif;fill:${C.ink}}
.w{font-family:"Anybody Wide","Arial Black",Arial,sans-serif;font-weight:760;letter-spacing:-.024em}
${css}
</style>
${body}
</svg>
`;

/** Keyframes from moments in seconds: at(0, 'opacity:0'), at(2.5, 'opacity:1')… `ease` goes on every step. */
function clock(total) {
  const rules = [];
  let n = 0;
  return {
    css: () => rules.join('\n'),
    /** Returns a class name that plays these moments for ever. */
    play(moments, ease = 'linear', rest = '') {
      const name = `k${n++}`;
      const at = moments.map(([t, d]) => `${((Math.min(t, total) / total) * 100).toFixed(2)}%{${d}}`).join('');
      rules.push(`@keyframes ${name}{${at}}.${name}{animation:${name} ${total}s ${ease} infinite}`);
      if (rest) rules.push(`@media (prefers-reduced-motion:reduce){.${name}{animation:none;${rest}}}`);
      return name;
    },
    /** Shown only between two moments. */
    during(from, to, still = 'opacity:0') {
      return this.play([[0, 'opacity:0'], [from, 'opacity:0'], [from + 0.12, 'opacity:1'], [to, 'opacity:1'], [to + 0.12, 'opacity:0'], [total, 'opacity:0']], 'linear', still);
    },
  };
}

let banner;
// ---- The banner: the headline on its elastic. The ring is pulled, the word stretches, and it snaps back. ----
{
  const c = clock(7);
  // Widths of the words in ems, measured: "you can " is 5.992 and "rewind." is 5.51. The ring is 0.6 across.
  const [x, size] = [62, 77];
  const word = x + 5.992 * size;
  const ring = word + (5.51 + 0.12 + 0.3) * size;
  const pull = 104;
  // The damped spring from the site, sampled.
  const spring = (t) => 1 - Math.exp(-6.2 * t) * (Math.cos(8.27 * t) + 0.75 * Math.sin(8.27 * t));
  const back = [0.1, 0.2, 0.3, 0.42, 0.55, 0.7, 0.85, 1].map((t) => [t * 0.72, 1 - spring(t)]);
  const moments = (draw) => [[0, draw(0)], [2.2, draw(0)], [2.6, draw(0.55)], [2.95, draw(0.9)], [3.3, draw(1)], [3.55, draw(1)], ...back.map(([t, k]) => [3.55 + t, draw(k)]), [7, draw(0)]];
  const wide = 5.51 * size;
  const stretch = c.play(moments((k) => `transform:scaleX(${(1 + (pull * k) / wide).toFixed(4)})`), 'linear', 'transform:none');
  const slide = c.play(moments((k) => `transform:translateX(${(pull * k).toFixed(1)}px)`), 'linear', 'transform:none');
  const hand = c.play([[0, 'transform:translate(70px,96px);opacity:0'], [1.1, 'transform:translate(70px,96px);opacity:0'], [1.3, 'transform:translate(64px,88px);opacity:1'], [2.05, 'transform:translate(0,0);opacity:1'], [2.2, 'transform:translate(0,0);opacity:1'], [2.6, `transform:translate(${pull * 0.55}px,0);opacity:1`], [2.95, `transform:translate(${pull * 0.9}px,0);opacity:1`], [3.3, `transform:translate(${pull}px,0);opacity:1`], [4.6, `transform:translate(${pull}px,0);opacity:1`], [5, `transform:translate(${pull + 14}px,22px);opacity:0`], [7, 'transform:translate(70px,96px);opacity:0']], 'ease-in-out', 'opacity:0');
  const glow = c.play([[0, 'opacity:0'], [2.1, 'opacity:0'], [2.25, 'opacity:.28'], [3.55, 'opacity:.28'], [3.7, 'opacity:0'], [7, 'opacity:0']], 'linear', 'opacity:0');
  const y = 268;
  const body = `<clipPath id="r"><rect width="1200" height="380" rx="22"/></clipPath><g clip-path="url(#r)">
<rect width="1200" height="380" fill="${C.ground}"/>
${[560, 400, 250, 120].map((r, i) => `<circle cx="${ring}" cy="${y - 23}" r="${r}" fill="${C.deep[i]}"/>`).join('')}
${MARK(46, 26, 0.5, C.ground)}<text class="w" x="104" y="57" font-size="24">Bungee</text>
<text class="w" x="${x}" y="${y - 84}" font-size="${size}">The desktop agent</text>
<text class="w" x="${x}" y="${y}" font-size="${size}">you can</text>
<g class="${stretch}" style="transform-origin:${word.toFixed(1)}px ${y}px"><text class="w" x="${word.toFixed(1)}" y="${y}" font-size="${size}">rewind.</text></g>
<g class="${slide}"><circle cx="${ring.toFixed(1)}" cy="${y - 19}" r="18.5" fill="none" stroke="${C.signal}" stroke-width="9.1"/><circle class="${glow}" cx="${ring.toFixed(1)}" cy="${y - 19}" r="18.5" fill="${C.signal}"/></g>
<text x="${x + 2}" y="334" font-size="25" style="fill:${C.muted}">Say the whole job. Watch it get done in your own apps. Snap it back.</text>
<g transform="translate(${ring.toFixed(1)} ${y - 17})"><g class="${hand}">${POINTER}</g></g>
</g>`;
  banner = { c, body };
}

// ---- The demo: the pictures are renamed in the order they were taken, then every name goes back. ----
const T = 17;
const c = clock(T);
const PICS = [
  ['IMG_187', '05:52', 1, '#f0a58a', '#ffe3bd', [30, 40, 9], '#a9627c', '#7c4f79', '#2a1b33'],
  ['IMG_204', '12:40', 3, '#5bb4e8', '#fffbe3', [62, 14, 8], '#3f8f5c', '#1f6fb0', '#ffffff'],
  ['IMG_219', '22:15', 5, '#13204a', '#e9edff', [94, 17, 7], '#0b1128', '#0d1738', '#4c5f9e'],
  ['IMG_193', '08:30', 2, '#a6d7ec', '#fff4c8', [40, 22, 8], '#5f9b8b', '#3f87a9', '#f5f2e9'],
  ['IMG_211', '19:05', 4, '#dc6540', '#ffcb5e', [88, 38, 9], '#5b2c4b', '#412547', '#170e1d'],
];
const WORDS = [['Rename', 'these', 'pictures', 'Harbour', '1', 'to', '5,'], ['in', 'the', 'order', 'they', 'were', 'taken']];
const HEAR = 0.7; // the key goes down
const HEARD = 4.3; // and comes up
const step = (i) => 5.3 + (i - 1) * 1.08; // when step i is written
const DONE = step(5) + 0.75;
const PULL = DONE + 1.7;
const backAt = (i) => PULL + (5 - i) * 0.22;
const HOME = backAt(1) + 0.4;
const END = T - 0.5;

const tile = ([name, taken, i, sky, sun, [cx, cy, r], hill, sea, boat], k) => {
  const x = 74 + (k % 3) * 150;
  const y = 112 + Math.floor(k / 3) * 158;
  const old = c.play([[0, 'opacity:1'], [step(i), 'opacity:1'], [step(i) + 0.1, 'opacity:0'], [backAt(i), 'opacity:0'], [backAt(i) + 0.1, 'opacity:1'], [T, 'opacity:1']], 'linear', 'opacity:0');
  const now = c.play([[0, 'opacity:0'], [step(i), 'opacity:0'], [step(i) + 0.1, 'opacity:1'], [backAt(i), 'opacity:1'], [backAt(i) + 0.1, 'opacity:0'], [T, 'opacity:0']], 'linear', 'opacity:1');
  const lit = c.during(step(i) - 0.25, step(i) + 0.42);
  const nudge = c.play([[0, 'transform:none'], [backAt(i), 'transform:none'], [backAt(i) + 0.05, 'transform:translateX(-13px)'], [backAt(i) + 0.24, 'transform:translateX(3px)'], [backAt(i) + 0.4, 'transform:none'], [T, 'transform:none']], 'linear', 'transform:none');
  return `<g class="${nudge}"><g transform="translate(${x} ${y}) scale(1.1)"><clipPath id="p${k}"><rect width="120" height="78" rx="5"/></clipPath><g clip-path="url(#p${k})"><path fill="${sky}" d="M0 0h120v78H0z"/><circle fill="${sun}" cx="${cx}" cy="${cy}" r="${r}"/><path fill="${hill}" d="m0 44 18-9 20 7 24-13 26 11 32-9v18H0z"/><path fill="${sea}" d="M0 48h120v30H0z"/><path fill="${boat}" d="M52 60h26l-5 7H57zM64 34v23H52zM67 40l10 17H67z"/></g></g>
<rect class="${lit}" x="${x + 21}" y="${y + 92}" width="90" height="25" rx="5" fill="${C.signal}"/>
<text class="${old}" x="${x + 66}" y="${y + 110}" text-anchor="middle" font-size="16" font-weight="600">${name}</text><g class="${old}"><g class="${lit}"><text x="${x + 66}" y="${y + 110}" text-anchor="middle" font-size="16" font-weight="600" style="fill:${C.on}">${name}</text></g></g><g class="${now}"><text x="${x + 66}" y="${y + 110}" text-anchor="middle" font-size="16" font-weight="600">Harbour ${i}</text><g class="${lit}"><text x="${x + 66}" y="${y + 110}" text-anchor="middle" font-size="16" font-weight="600" style="fill:${C.on}">Harbour ${i}</text></g></g>
<text x="${x + 66}" y="${y + 130}" text-anchor="middle" font-size="14" style="fill:${C.muted}">${taken}</text></g>`;
};

const order = [...PICS].sort((a, b) => a[2] - b[2]);
const row = ([name, , i]) => {
  const y = 176 + (i - 1) * 44;
  const show = c.play([[0, 'opacity:0;transform:translateY(8px)'], [step(i) + 0.3, 'opacity:0;transform:translateY(8px)'], [step(i) + 0.5, 'opacity:1;transform:none'], [END, 'opacity:1;transform:none'], [T, 'opacity:0;transform:none']], 'linear', 'opacity:1;transform:none');
  const tick = c.play([[0, 'opacity:0;transform:scale(.3)'], [backAt(i) + 0.05, 'opacity:0;transform:scale(.3)'], [backAt(i) + 0.2, 'opacity:1;transform:scale(1.15)'], [backAt(i) + 0.32, 'opacity:1;transform:none'], [END, 'opacity:1;transform:none'], [T, 'opacity:0;transform:none']], 'linear', 'opacity:0');
  return `<g class="${show}"><path d="M6 3.5 3 6.5l3 3M3 6.5h6.2a3.3 3.3 0 0 1 0 6.6H7" transform="translate(700 ${y - 16}) scale(1.35)" fill="none" stroke="${C.good}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><text x="734" y="${y}" font-size="18">Renamed ${name} to “Harbour ${i}”</text><g class="${tick}" style="transform-origin:1106px ${y - 6}px"><circle cx="1106" cy="${y - 6}" r="10" fill="${C.good}"/><path d="m1101.5 ${y - 5.5} 3 3 6-7" fill="none" stroke="${C.on}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></g></g>`;
};

/** The pill: its width fits its words. */
const pill = (cls, words, dot) => {
  const w = Math.round(words.length * 8.7 + 74);
  return `<g class="${cls}"><rect x="${600 - w / 2}" y="560" width="${w}" height="48" rx="24" fill="${C.panel}" stroke="${C.line}"/>${MARK(600 - w / 2 + 9, 566, 0.34, C.panel)}${dot ?? ''}<text x="${600 - w / 2 + 48}" y="590" font-size="18" font-weight="600">${esc(words)}</text></g>`;
};
let at = HEAR + 0.35;
const said = WORDS.map((line, l) => {
  const spans = line.map((w) => {
    const from = at;
    at += 0.11 + w.length * 0.024;
    const name = c.play([[0, 'opacity:0'], [from, 'opacity:0'], [from + 0.12, 'opacity:1'], [HEARD + 0.5, 'opacity:1'], [HEARD + 0.7, 'opacity:0'], [T, 'opacity:0']], 'linear', 'opacity:0');
    return `<tspan class="${name}">${w}</tspan>`;
  });
  return `<text x="600" y="${488 + l * 36}" text-anchor="middle" font-size="29" font-weight="600">${spans.join(' ')}</text>`;
}).join('');

const spot = (i) => {
  const k = PICS.findIndex((p) => p[2] === i);
  return [74 + (k % 3) * 150 + 96, 112 + Math.floor(k / 3) * 158 + 104];
};
const xy = ([x, y]) => `transform:translate(${x}px,${y}px)`;
const start = [590, 590];
const hand = c.play([[0, `${xy(start)};opacity:0`], [step(1) - 0.85, `${xy(start)};opacity:0`], [step(1) - 0.75, `${xy(start)};opacity:1`], ...[1, 2, 3, 4, 5].flatMap((i) => [[step(i) - 0.28, `${xy(spot(i))};opacity:1`], [step(i) + 0.42, `${xy(spot(i))};opacity:1`]]), [DONE + 0.2, `${xy([910, 408])};opacity:1`], [PULL - 0.1, `${xy([910, 408])};opacity:1`], [PULL + 0.5, `${xy([910, 408])};opacity:0`], [T, `${xy(start)};opacity:0`]], 'cubic-bezier(.5,0,.2,1)', 'opacity:0');
const listening = c.during(HEAR, HEARD);
const RINGS = [560, 400, 255, 130];
const pulse = c.play([[0, 'transform:none'], [HEAR, 'transform:none'], ...[0, 1, 2, 3].flatMap((n) => [[HEAR + 0.45 + n * 0.9, 'transform:scale(1.07)'], [HEAR + 0.9 + n * 0.9, 'transform:none']]), [T, 'transform:none']], 'ease-in-out', 'transform:none');
const bar = (n) => `<rect x="${590 + n * 8}" y="${574}" width="5" height="20" rx="2.5" fill="${C.signal}" class="eq" style="animation-duration:${[0.46, 0.34, 0.4][n]}s;animation-delay:${-0.12 * n}s"/>`;
const press = c.play([[0, 'transform:none'], [PULL - 0.12, 'transform:none'], [PULL, 'transform:scale(.97)'], [PULL + 0.12, 'transform:none'], [T, 'transform:none']], 'linear', 'transform:none');
const button = c.play([[0, 'opacity:0'], [DONE - 0.1, 'opacity:0'], [DONE + 0.1, 'opacity:1'], [END, 'opacity:1'], [T, 'opacity:0']], 'linear', 'opacity:1');
const ask = c.play([[0, 'opacity:0'], [HEARD + 0.1, 'opacity:0'], [HEARD + 0.3, 'opacity:1'], [END, 'opacity:1'], [T, 'opacity:0']], 'linear', 'opacity:1');
const demo = `<clipPath id="r"><rect width="1200" height="640" rx="22"/></clipPath><g clip-path="url(#r)">
<rect width="1200" height="640" fill="${C.deep[0]}"/>
<g class="${pulse}" style="transform-origin:600px 584px">${RINGS.map((r, i) => `<circle cx="600" cy="584" r="${r}" fill="${C.deep[i + 1]}"/>`).join('')}</g>
<g><rect x="40" y="36" width="516" height="398" rx="14" fill="${C.panel2}" stroke="${C.line}"/><text x="62" y="68" font-size="16" style="fill:${C.muted}">Pictures</text><text x="534" y="68" text-anchor="end" font-size="16" style="fill:${C.muted}">Harbour trip</text><path d="M40 84h516" stroke="${C.line}"/>${PICS.map(tile).join('\n')}</g>
<g><rect x="668" y="36" width="492" height="398" rx="14" fill="${C.panel}" stroke="${C.line}"/><text x="700" y="76" font-size="16" style="fill:${C.muted}">What Bungee wrote down</text>
<g class="${ask}"><text x="700" y="106" font-size="19" font-weight="600">“Rename these pictures Harbour 1 to 5,</text><text x="700" y="131" font-size="19" font-weight="600">in the order they were taken”</text></g>
${order.map(row).join('\n')}
<g class="${button}"><g class="${press}" style="transform-origin:914px 397px"><rect x="700" y="374" width="428" height="44" rx="10" fill="${C.panel3}" stroke="${C.line}"/><path d="M6 3.5 3 6.5l3 3M3 6.5h6.2a3.3 3.3 0 0 1 0 6.6H7" transform="translate(852 385) scale(1.35)" fill="none" stroke="${C.ink}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><text x="884" y="402" font-size="18" font-weight="600">Snap back</text></g></g></g>
${said}
<g class="${c.play([[0, 'opacity:1'], [HEAR, 'opacity:1'], [HEAR + 0.1, 'opacity:0'], [T - 0.2, 'opacity:0'], [T, 'opacity:1']], 'linear', 'opacity:0')}"><circle cx="600" cy="584" r="24" fill="${C.panel}" stroke="${C.line}"/>${MARK(583, 568, 0.34, C.panel)}</g>
<g class="${listening}"><rect x="564" y="560" width="72" height="48" rx="24" fill="${C.panel}" stroke="${C.line}"/>${[0, 1, 2].map(bar).join('')}</g>
${pill(c.during(HEARD + 0.15, step(1) - 0.35), 'Reading the names and times')}
${order.map(([name, taken, i]) => pill(c.during(i === 1 ? step(1) - 0.2 : step(i - 1) + 0.6, i === 5 ? DONE - 0.12 : step(i) + 0.45), `Renaming ${name}, taken at ${taken}`)).join('\n')}
${pill(c.during(DONE, PULL - 0.02, 'opacity:1'), 'Done')}
${pill(c.during(PULL + 0.12, HOME - 0.12), 'Snapping back, newest first')}
${pill(c.during(HOME, T - 0.35), 'Snapped back')}
<g class="${hand}">${POINTER}</g>
</g>`;

await mkdir(out, { recursive: true });
const { c: bc, body } = banner;
await writeFile(path.join(out, 'banner.svg'), page(1200, 380, 'Bungee: the desktop agent you can rewind', 'The headline, with a ring at the end of the word rewind. Bungee’s pointer pulls the ring, the word stretches, and it snaps back.', bc.css(), body));
await writeFile(path.join(out, 'demo.svg'), page(1200, 640, 'Bungee renames five pictures in the order they were taken, then snaps back', 'A drawn demo. Someone says “Rename these pictures Harbour 1 to 5, in the order they were taken”. Bungee’s pointer renames each one and writes each step down. Snap back is pressed and every name returns, newest first.', `@keyframes eq{from{transform:scaleY(.3)}to{transform:scaleY(1)}}.eq{transform-box:fill-box;transform-origin:center;animation:eq .4s ease-in-out infinite alternate}@media (prefers-reduced-motion:reduce){.eq{animation:none}}\n${c.css()}`, demo));
console.log('docs/assets/banner.svg and docs/assets/demo.svg written');
