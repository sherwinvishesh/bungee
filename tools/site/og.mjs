// Draws the social card and the icon fallbacks from pages, so they match the site's own type.
// Usage: node tools/site/og.mjs
import { chromium } from 'playwright-core';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, '../../websites');
const browser = await chromium.launch();
const card = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await card.goto(pathToFileURL(path.join(here, 'og.html')).href);
await card.waitForSelector('body[data-ready]');
await card.screenshot({ path: path.join(site, 'og.png') });
for (const [size, name] of [[32, 'favicon-32.png'], [180, 'apple-touch-icon.png']]) {
  const icon = await browser.newPage({ viewport: { width: size, height: size } });
  // The touch icon is square: the phone rounds it.
  await icon.setContent(`<body style="margin:0;background:#07090c"><img src="${pathToFileURL(path.join(site, 'favicon.svg')).href}" style="display:block;width:${size}px;height:${size}px">`);
  await icon.screenshot({ path: path.join(site, name), omitBackground: size === 32 });
}
await browser.close();
console.log('og.png, favicon-32.png, apple-touch-icon.png');
