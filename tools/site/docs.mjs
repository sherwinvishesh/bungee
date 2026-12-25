// Turns four of the repository's documents into pages of the site, so the footer's links
// resolve even while the repository itself is private. Run it again when a document changes.
// Usage: node tools/site/docs.mjs
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PAGES = [
  ['LICENSE', 'licence.html', 'Licence', 'Bungee is released under the Apache License, version 2.0.'],
  ['CREDITS.md', 'credits.html', 'Credits', 'The open-source work Bungee is built on, and what was studied.'],
  ['SECURITY.md', 'security.html', 'Security', 'What Bungee protects, who might attack it, and how to report a problem.'],
  ['PRIVACY.md', 'privacy.html', 'Privacy', 'What leaves your computer when you use Bungee, and what never does.'],
];

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Inline marks. Links to other files in the repository lose the link and keep their words. */
function inline(text) {
  const codes = [];
  let s = text.replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = esc(s)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, words, to) => (/^https:\/\//.test(to) ? `<a href="${to}" rel="noopener">${words}</a>` : words))
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/(^|[\s(])(https:\/\/[^\s<)]+[^\s<).,])/g, '$1<a href="$2" rel="noopener">$2</a>');
  // eslint-disable-next-line no-control-regex -- the marks put in above, which no text can hold
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[i])}</code>`);
}
function markdown(src) {
  const lines = src.replace(/\r/g, '').split('\n');
  const out = [];
  let i = 0;
  // A table cell can't hold a list in Markdown, so the documents write <br> there. It is the one tag let through.
  const cells = (row) => row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => inline(c.trim().replace(/\\\|/g, '|')).replace(/&lt;br ?\/?&gt;/g, '<br>'));
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const h = /^(#{1,4}) (.+)$/.exec(line);
    if (h) { const n = h[1].length; out.push(`<h${n}>${inline(h[2])}</h${n}>`); i++; continue; }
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
    <nav class="foot-nav" aria-label="Documents"><a href="licence.html">Licence</a><a href="credits.html">Credits</a><a href="security.html">Security</a><a href="privacy.html">Privacy</a><a href="index.html">Home</a></nav>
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
  await writeFile(path.join(root, 'websites', to), page(title, about, body, to));
  console.log(`${to}  from ${from}`);
}
