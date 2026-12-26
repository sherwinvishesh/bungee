// Turns the repository's documents into pages of the site: four that the footer links to, and the
// documentation under docs/. Two reference pages are written from the code itself, and status
// tables are taken from the README, so none of them can say something else. Run it again when a
// document changes; tools/site/check.mjs fails when it was not.
// Usage: node tools/site/docs.mjs [--check]     (check: write nothing, and fail if a page is out of date)
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PAGES = [
  ['LICENSE', 'licence.html', 'Licence', 'Bungee is released under the Apache License, version 2.0.'],
  ['CREDITS.md', 'credits.html', 'Credits', 'The open-source work Bungee is built on, and what was studied.'],
  ['SECURITY.md', 'security.html', 'Security', 'What Bungee protects, who might attack it, and how to report a problem.'],
  ['PRIVACY.md', 'privacy.html', 'Privacy', 'What leaves your computer when you use Bungee, and what never does.'],
];

const checking = process.argv.includes('--check');
const stale = [];
/** Writes a page of the site, or only compares it. */
async function put(to, html, from) {
  const file = path.join(root, 'websites', to);
  if (checking) {
    if ((await readFile(file, 'utf8').catch(() => '')) !== html) stale.push(to);
    return;
  }
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, html);
  console.log(`${to}  from ${from}`);
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const slug = (s) => s.toLowerCase().replace(/[`*]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
/** Where a link to a file in the repository goes. Null keeps the words and drops the link. Set for each page. */
let linkTo = () => null;
/** Inline marks. */
function inline(text) {
  const codes = [];
  // eslint-disable-next-line no-control-regex -- the same marks
  let s = text.replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`).replace(/"([^"]+)"/g, '“$1”').replace(/([\p{L}\d\u0000])'(?=[\p{L}\s,.)]|$)/gu, '$1’');
  s = esc(s)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, words, to) => { const href = /^https:\/\//.test(to) ? to : linkTo(to); return href ? `<a href="${href}"${/^https:/.test(href) ? ' rel="noopener"' : ''}>${words}</a>` : words; })
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/(^|[\s(])(https:\/\/[^\s<)]+[^\s<).,])/g, '$1<a href="$2" rel="noopener">$2</a>');
  // eslint-disable-next-line no-control-regex -- the marks put in above, which no text can hold
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[i])}</code>`);
}
function markdown(src, ids = false) {
  const lines = src.replace(/\r/g, '').split('\n');
  const out = [];
  let i = 0;
  // A table cell can't hold a list in Markdown, so the documents write <br> there. It is the one tag let through.
  const cells = (row) => row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => inline(c.trim().replace(/\\\|/g, '|')).replace(/&lt;br ?\/?&gt;/g, '<br>'));
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const h = /^(#{1,4}) (.+)$/.exec(line);
    if (h) { const n = h[1].length; out.push(`<h${n}${ids && n > 1 ? ` id="${slug(h[2])}"` : ''}>${inline(h[2])}</h${n}>`); i++; continue; }
    if (line.startsWith('```')) {
      const body = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) body.push(lines[i]);
      i++;
      out.push(`<pre><code>${esc(body.join('\n'))}</code></pre>`);
      continue;
    }
    if (line.startsWith('|') && /^\|[\s:|-]+\|$/.test((lines[i + 1] || '').trim())) {
      const head = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].startsWith('|'); i++) rows.push(cells(lines[i]));
      out.push(`<div class="table-scroll" tabindex="0" role="region" aria-label="Table"><table><thead><tr>${head.map((c) => `<th scope="col">${c}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const item = /^(\s*)([-*]|\d+\.) (.+)$/.exec(line);
    if (item) {
      // One list, with items of deeper indent as a list inside the item before them.
      const build = (indent) => {
        const ordered = /\d/.test(/^(\s*)([-*]|\d+\.) /.exec(lines[i])[2]);
        const items = [];
        while (i < lines.length) {
          const m = /^(\s*)([-*]|\d+\.) (.+)$/.exec(lines[i]);
          if (!m) {
            if (lines[i].trim() && /^\s+\S/.test(lines[i]) && items.length) { items[items.length - 1] += ` ${inline(lines[i].trim())}`; i++; continue; }
            break;
          }
          if (m[1].length < indent) break;
          if (m[1].length > indent) { items[items.length - 1] += build(m[1].length); continue; }
          items.push(inline(m[3]));
          i++;
        }
        const tag = ordered ? 'ol' : 'ul';
        return `<${tag}>${items.map((x) => `<li>${x}</li>`).join('')}</${tag}>`;
      };
      out.push(build(item[1].length));
      continue;
    }
    if (line.startsWith('> ')) {
      const body = [];
      for (; i < lines.length && lines[i].startsWith('>'); i++) body.push(lines[i].replace(/^> ?/, ''));
      out.push(`<blockquote><p>${inline(body.join(' '))}</p></blockquote>`);
      continue;
    }
    const para = [];
    for (; i < lines.length && lines[i].trim() && !/^(#{1,4} |```|\||\s*([-*]|\d+\.) |> )/.test(lines[i]); i++) para.push(lines[i].trim());
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return out.join('\n');
}
const plain = (src) => src.trim().split(/\n\s*\n/).map((p) => `<p>${esc(p.replace(/\s*\n\s*/g, ' '))}</p>`).join('\n');

const page = (title, about, body, to) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title}: Bungee</title>
<meta name="description" content="${esc(about)}">
<link rel="canonical" href="${home}${to}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Bungee">
<meta property="og:title" content="${title}: Bungee">
<meta property="og:description" content="${esc(about)}">
<meta property="og:url" content="${home}${to}">
<meta property="og:image" content="${home}og.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#07090c">
<link rel="preload" href="fonts/anybody-wide.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="css/site.css">
<link rel="icon" href="favicon.svg" type="image/svg+xml">
<link rel="icon" href="favicon-32.png" sizes="32x32" type="image/png">
</head>
<body>
<a class="skip" href="#main">Skip to the content</a>
<header class="top">
  <div class="wrap top-in">
    <a class="brand" href="index.html" aria-label="Bungee, home"><svg class="mark" viewBox="0 0 100 100" aria-hidden="true"><circle class="m-ring" cx="50" cy="45" r="28"/><path class="m-cut" d="M50 45V81.1l9.2-7.9 6.6 14 5.8-2.6-6.6-14.1h12.3z"/><path class="m-arrow" d="M50 45V81.1l9.2-7.9 6.6 14 5.8-2.6-6.6-14.1h12.3z"/></svg><span>Bungee</span></a>
    <a class="link" href="index.html">Back to the home page</a>
  </div>
</header>
<main class="wrap doc" id="main">
${body}
</main>
<footer class="foot">
  <div class="wrap foot-in">
    <div class="foot-say"><p>Bungee is an independent project and is not affiliated with OpenAI, Anthropic or Google.</p><p>This site sets no cookies and loads nothing from other servers.</p></div>
    <nav class="foot-nav" aria-label="Documents"><a href="licence.html">Licence</a><a href="credits.html">Credits</a><a href="security.html">Security</a><a href="privacy.html">Privacy</a><a href="docs/index.html">Docs</a><a href="index.html">Home</a></nav>
  </div>
</footer>
</body>
</html>
`;

// The site's public address, as address.mjs wrote it into the home page.
const home = /<link rel="canonical" href="([^"]+)"/.exec(await readFile(path.join(root, 'websites/index.html'), 'utf8'))[1];

// Before the first release the package name stays off the site (see launch.mjs for why).
const prelaunch = /data-launch="prelaunch"/.test(await readFile(path.join(root, 'websites/index.html'), 'utf8'));
const unnamed = (s) => (prelaunch ? s.replace(/`npx bungee-irci`/g, 'the install command').replace(/ \(`bungee-irci`\)/g, '').replace(/`?bungee-irci`?/g, 'the launcher') : s);

for (const [from, to, title, about] of PAGES) {
  const src = unnamed(await readFile(path.join(root, from), 'utf8'));
  // The licence keeps its own line breaks, under the notice that says whose work this is.
  const body = from.endsWith('.md') ? markdown(src) : `<h1>${title}</h1>\n${plain(await readFile(path.join(root, 'NOTICE'), 'utf8'))}\n<pre class="licence">${esc(src.trim())}</pre>`;
  await put(to, page(title, about, body, to), from);
}

// ---- The documentation, under docs/ ----

const SECTIONS = [
  ['Get started', [
    ['index', 'Overview', 'What Bungee does, and where to start.'],
    ['install', 'Install', 'Install Bungee on a Mac, give it two permissions and choose a model.'],
    ['first-task', 'Your first task', 'Talk or type, watch it work, stop it, and put it back.'],
    ['without-a-mouse', 'Without a mouse', 'Every key, what you can say, and how to answer with Y or N.'],
  ]],
  ['Use it', [
    ['approvals', 'When Bungee asks you', 'What always asks first, how to answer, and why nothing else can answer for you.'],
    ['snap-back', 'Snap back', 'What Bungee can put back, what it can’t, and what it leaves alone.'],
    ['models', 'Models', 'Which model to choose, how to set it up, what it costs and how it did.'],
    ['coding-agents', 'Coding agents', 'Use Bungee from Claude Code, Codex or Antigravity, or let them do the thinking for Bungee.'],
  ]],
  ['Reference', [
    ['instant-commands', 'Instant commands', 'Everything you can say that runs at once, with no model.'],
    ['commands', 'The bungee command', 'Every command, option and exit code.'],
    ['settings', 'Settings', 'What each section of Settings does, and how Bungee starts out.'],
  ]],
  ['Help', [
    ['troubleshooting', 'Troubleshooting', 'What to do when something doesn’t work.'],
    ['changelog', 'What changed', 'Every version, newest first.'],
    ['../privacy', 'Privacy', 'What leaves your computer when you use Bungee, and what never does.'],
    ['../security', 'Security', 'What Bungee protects, who might attack it, and how to report a problem.'],
  ]],
];
const REPO = 'https://github.com/sherwinvishesh/bungee';
const SOURCES = { troubleshooting: 'docs/troubleshooting.md', changelog: 'CHANGELOG.md' };
const own = SECTIONS.flatMap(([section, pages]) => pages.filter(([id]) => !id.startsWith('../')).map(([id, title, about]) => ({ section, id, title, about })));

/** Parts of the README that its own tables link to. */
const README_PARTS = { 'with-claude-code-codex-or-antigravity': 'coding-agents.html', 'what-was-checked': 'coding-agents.html#what-was-checked' };
/** A link written in a document, as it is from a page under docs/. */
function fromDocs(to) {
  const [file, hash = ''] = to.split('#');
  const at = hash ? `#${hash}` : '';
  const name = path.basename(file);
  if (!file) return README_PARTS[hash] ?? at;
  if (name === 'index.html') return `../index.html${at}`;
  const footer = PAGES.find(([from]) => from === name);
  if (footer) return `../${footer[1]}${at}`;
  const page = own.find((p) => name === `${p.id}.md` || SOURCES[p.id]?.endsWith(name));
  return page ? `${page.id}.html${at}` : `${REPO}/blob/main/${file.replace(/^(\.\.?\/)+/, '')}${at}`;
}

/** Code from the repository, for the pages that are written from it. */
async function load(file) {
  const r = await build({ entryPoints: [path.join(root, file)], bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'error' });
  return import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0].contents).toString('base64')}`);
}
const cell = (s) => s.replace(/\|/g, '\\|');

/** Every instant command, under the headings its source has, with two ways to say it. */
async function instantCommands() {
  const file = 'packages/core/src/instant/commands.ts';
  const { INSTANT_COMMANDS } = await load(file);
  const say = (p) => p.replace(/\[([^\]|]*)[^\]]*\]/g, '$1').replace(/\(([^|)]*)[^)]*\)/g, '$1').replace(/\{(\w+)\}/g, (_, slot) => `<${({ n: 'number', literal: 'text' })[slot] ?? slot}>`).replace(/\s+/g, ' ').trim();
  const groups = [];
  let head = 'Other';
  for (const line of (await readFile(path.join(root, file), 'utf8')).split('\n')) {
    const h = /^\s*\/\/ -{4} (.+?) -+$/.exec(line);
    if (h) head = h[1][0].toUpperCase() + h[1].slice(1);
    const id = /^\s*(?:\{ )?id: '([^']+)'/.exec(line)?.[1];
    if (!id) continue;
    if (groups.at(-1)?.head !== head) groups.push({ head, rows: [] });
    const c = INSTANT_COMMANDS.find((x) => x.id === id);
    const ways = [...new Set(c.phrases.en.map(say))].slice(0, 2);
    groups.at(-1).rows.push(`| ${cell(c.summary)} | ${ways.map((w) => `\`${cell(w)}\``).join(' or ')} |`);
  }
  const count = groups.reduce((n, g) => n + g.rows.length, 0);
  if (count !== INSTANT_COMMANDS.length) throw new Error(`Found ${count} of ${INSTANT_COMMANDS.length} instant commands`);
  return `# Instant commands\n\nSay or type any of these ${count} and Bungee does it at once. No model is asked, so they are free, private and fast, and they work with no model set up.\n\nWords in <angle brackets> are yours to fill in: "open <app>" is "open Calculator". Small words don't matter, so "scroll down the page" works too. Anything that isn't on this list goes to your model.\n\n${groups.map((g) => `## ${g.head}\n\n| What it does | Say |\n|---|---|\n${g.rows.join('\n')}`).join('\n\n')}\n`;
}

const COMMAND_GROUPS = [
  ['Open, install and remove', ['', 'install', 'uninstall', 'show', 'quit', 'help']],
  ['Do something, stop it, undo it', ['run', 'stop', 'steps', 'snap-back', 'status', 'mode', 'report']],
  ['Models and keys', ['models', 'model', 'key']],
  ['Coding agents', ['connect', 'disconnect', 'mcp']],
  ['Check that it works', ['doctor', 'permissions', 'selftest', 'look', 'playground']],
  ['For people working on Bungee', ['bench', 'trace']],
];
/** Every command and option, from the help the command prints. */
async function commandPage() {
  const { HELP } = await load('packages/cli/src/args.ts');
  const [, usage, options] = /Usage:\n([\s\S]*?)\nOptions:\n([\s\S]*?)\n\n/.exec(HELP);
  const read = (text, starts) => {
    const rows = [];
    for (const line of text.split('\n').filter((l) => l.trim())) {
      const m = starts.exec(line);
      if (m) rows.push([m[1].trim(), (m[2] ?? '').trim()]);
      else rows.at(-1)[1] = `${rows.at(-1)[1]} ${line.trim()}`.trim();
    }
    return rows;
  };
  const rows = read(usage, /^ {2}(bungee\b.*?|  +--\S.*?)(?: {2,}(.*))?$/);
  const table = (list) => `| Command | What it does |\n|---|---|\n${list.map(([c, d]) => `| \`${cell(c)}\` | ${cell(d.replace(/</g, '‹').replace(/>/g, '›'))} |`).join('\n')}`;
  const by = new Map(COMMAND_GROUPS.map(([name]) => [name, []]));
  let group = '';
  for (const row of rows) {
    if (row[0].startsWith('bungee')) {
      const verb = /^bungee ?([a-z-]*)/.exec(row[0])[1];
      group = COMMAND_GROUPS.find(([, verbs]) => verbs.includes(verb))?.[0];
      if (!group) throw new Error(`No group on the commands page for "${row[0]}"`);
    }
    by.get(group).push(row);
  }
  const codes = [...HELP.matchAll(/(?:^| {2,})(\d) {2}(\S.*?)(?= {2,}\d {2}|$)/gm)].map((m) => `| ${m[1]} | ${m[2][0].toUpperCase()}${m[2].slice(1)} |`);
  if (codes.length !== 6) throw new Error(`Found ${codes.length} exit codes`);
  return `# The bungee command\n\nThe command talks to the Bungee running on your computer. It can never approve a step: Bungee asks you in [its own window](approvals.md).\n\nWithout installing anything, write \`npx bungee-irci\` where this page says \`bungee\`.\n\n${COMMAND_GROUPS.map(([name]) => `## ${name}\n\n${table(by.get(name))}`).join('\n\n')}\n\n## Options\n\n${table(read(options, /^ {2}(-\S.*?)(?: {2,}(.*))?$/))}\n\n## Exit codes\n\n| Code | Meaning |\n|---|---|\n${codes.join('\n')}\n`;
}

/** `{{table README.md Agent}}` becomes the table in that file whose first heading is "Agent". */
async function withTables(src) {
  let out = src;
  for (const [mark, file, first] of src.matchAll(/^\{\{table (\S+) (.+)\}\}$/gm)) {
    const lines = (await readFile(path.join(root, file), 'utf8')).split('\n');
    const from = lines.findIndex((l, i) => l.startsWith(`| ${first} |`) && /^\|[-|]+\|$/.test(lines[i + 1] ?? ''));
    if (from < 0) throw new Error(`${file} has no table that starts with "${first}"`);
    let to = from;
    while (lines[to]?.startsWith('|')) to++;
    out = out.replace(mark, lines.slice(from, to).join('\n'));
  }
  return out;
}

const ARROW = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8h9M8.5 4l4 4-4 4"/></svg>';
const side = (here) => SECTIONS.map(([name, pages]) => `<p class="d-side-h">${name}</p><ul>${pages.map(([id, title]) => `<li><a href="${id}.html"${id === here ? ' aria-current="page"' : ''}>${title}</a></li>`).join('')}</ul>`).join('');

function overview() {
  const start = [['install.html', 'Install it', 'One command. It asks before it downloads anything.'], ['first-task.html', 'Give it a task', 'Hold ⌥ and say it, or type it.'], ['approvals.html', 'Answer when it asks', 'Y allows one step. N refuses it.'], ['snap-back.html', 'Put it back', 'Say “snap back” and the whole task is undone.']];
  const tasks = [['Talk to Bungee', 'Hold ⌥ Option', 'first-task.html#talk-or-type'], ['Type to Bungee', '⌘⇧Space', 'first-task.html#talk-or-type'], ['Allow a step, or refuse it', 'Y or N', 'approvals.html#answer-it'], ['Stop everything', 'Esc twice', 'first-task.html#stop-it'], ['Undo the last task', 'snap back', 'snap-back.html#use-it'], ['See a plan without doing it', 'bungee run --preview', 'commands.html#do-something-stop-it-undo-it'], ['Use it from your coding agent', 'npx bungee-irci connect', 'coding-agents.html'], ['Find out what is wrong', 'bungee doctor', 'troubleshooting.html']];
  return `<h1>Bungee docs</h1>
<p class="d-lead">Bungee is a desktop agent for your Mac. You say what you want, it clicks and types in your apps, and it writes every step down first so you can take the whole task back.</p>
<pre><code>npx bungee-irci</code></pre>
<h2 id="start-here">Start here</h2>
<ol class="d-start">${start.map(([to, name, words]) => `<li><a href="${to}"><b>${name}</b><span>${words}</span></a></li>`).join('')}</ol>
<h2 id="common-tasks">Common tasks</h2>
<div class="table-scroll" tabindex="0" role="region" aria-label="Table"><table><thead><tr><th scope="col">To do this</th><th scope="col">Press, say or run</th><th scope="col">Guide</th></tr></thead><tbody>${tasks.map(([what, how, to]) => `<tr><td>${what}</td><td><code>${how}</code></td><td><a href="${to}">Read more<span class="sr"> about: ${what.toLowerCase()}</span></a></td></tr>`).join('')}</tbody></table></div>
<h2 id="all-docs">All docs</h2>
${SECTIONS.map(([name, pages]) => `<h3>${name}</h3>\n<ul class="d-catalog">${pages.filter(([id]) => id !== 'index').map(([id, title, about]) => `<li><a href="${id}.html">${title}</a><p>${about}</p></li>`).join('')}</ul>`).join('\n')}`;
}

function docsPage(p, body, source) {
  const i = own.indexOf(p);
  const toc = [...body.matchAll(/<h2 id="([^"]+)">([\s\S]*?)<\/h2>/g)].map(([, id, words]) => `<li><a href="#${id}">${words.replace(/<[^>]+>/g, '')}</a></li>`).join('');
  const near = (q, kind, words) => (q ? `<a class="d-${kind}" href="${q.id}.html"><span>${words}</span><b>${q.title}</b>${ARROW}</a>` : '');
  // Each block of commands gets a heading and, with scripts, a Copy button (js/docs.js).
  const blocks = body.replace(/<pre><code>/g, '<div class="d-code"><div class="d-code-h">Terminal</div><pre tabindex="0"><code>').replace(/<\/code><\/pre>/g, '</code></pre></div>');
  const crumbs = p.id === 'index' ? '<li aria-current="page">Docs</li>' : `<li><a href="index.html">Docs</a></li><li>${p.section}</li><li aria-current="page">${p.title}</li>`;
  const to = `docs/${p.id}.html`;
  const up = (html) => html.replace(/(href|src)="(?!https:|#|\.\.\/)([^"]+)"/g, '$1="../$2"');
  const shell = page(p.id === 'index' ? 'Docs' : p.title, p.about, '@@BODY@@', to);
  const [top, bottom] = shell.split('<main class="wrap doc" id="main">\n@@BODY@@\n</main>');
  return `${up(top)
    .replace('</head>', '<link rel="stylesheet" href="../css/docs.css">\n<script defer src="../js/docs.js"></script>\n</head>')
    .replace(/<a class="link" href="[^"]*">Back to the home page<\/a>/, `<nav class="d-top" aria-label="Site"><a href="index.html"${p.id === 'index' ? ' aria-current="page"' : ''}>Docs</a><a href="../index.html#agents">Agents</a><a href="../index.html#numbers">Numbers</a><a href="${REPO}">GitHub</a></nav>\n    <a class="btn btn-main btn-small" href="../index.html#get">Get Bungee</a>`)}<div class="wrap d-shell">
<aside class="d-side"><nav aria-label="All docs">${side(p.id)}</nav></aside>
<main class="d-main" id="main">
<details class="d-menu"><summary>All docs</summary><nav aria-label="All docs, folded">${side(p.id)}</nav></details>
<nav aria-label="Breadcrumb"><ol class="d-crumbs">${crumbs}</ol></nav>
<article class="doc">
${blocks}
</article>
<nav class="d-near" aria-label="Next and previous">${near(own[i - 1], 'prev', 'Before this')}${near(own[i + 1], 'next', 'Next')}</nav>
${source ? `<p class="fine d-edit"><a href="${REPO}/blob/main/${source}">See or edit this page on GitHub</a></p>` : ''}
</main>
<aside class="d-toc">${toc ? `<nav aria-label="On this page"><p class="d-side-h">On this page</p><ul>${toc}</ul></nav>` : ''}</aside>
</div>
${up(bottom)}`;
}

linkTo = fromDocs;
for (const p of own) {
  const written = { 'instant-commands': instantCommands, commands: commandPage }[p.id];
  const source = p.id === 'index' ? null : written ? { 'instant-commands': 'packages/core/src/instant/commands.ts', commands: 'packages/cli/src/args.ts' }[p.id] : (SOURCES[p.id] ?? `docs/guide/${p.id}.md`);
  const body = p.id === 'index' ? overview() : markdown(written ? await written() : await withTables(await readFile(path.join(root, source), 'utf8')), true);
  await put(`docs/${p.id}.html`, docsPage(p, body, source), source ?? 'this script');
}
if (stale.length) {
  console.error(`Out of date: ${stale.join(', ')}. Run node tools/site/docs.mjs`);
  process.exit(1);
}
