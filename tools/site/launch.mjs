// Flips the site between its two states. Before the first release the package name appears
// nowhere on the site, because a name that is advertised but unregistered can be taken by
// someone else. This script is the only place it is written.
// Usage: node tools/site/launch.mjs            reports which state applies, changes nothing
//        node tools/site/launch.mjs --live     only works once `npm view` finds the package
//        node tools/site/launch.mjs --live --before-publish   the owner's call: prepare the page ahead of the release
//        node tools/site/launch.mjs --prelaunch
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE = 'bungee-irci';
const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../websites/index.html');
let published = '';
try {
  published = execFileSync('npm', ['view', PACKAGE, 'version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
} catch {
  published = '';
}
const want = process.argv.includes('--live') ? 'live' : process.argv.includes('--prelaunch') ? 'prelaunch' : '';
const early = process.argv.includes('--before-publish');
let html = await readFile(file, 'utf8');
const now = /data-launch="(\w+)"/.exec(html)[1];
console.log(`npm: ${published ? `${PACKAGE}@${published} is published` : `${PACKAGE} is not published`}. The site is in "${now}".`);
if (!want) process.exit(0);
if (want === 'live' && !published && !early) {
  console.error('Not switching to live: the package is not on npm, so the command would not work. To prepare the page ahead of the release, add --before-publish.');
  process.exit(1);
}
if (want === 'live' && !published) console.warn('WARNING: the page now names a package that is not on npm. Publish the package before this site goes public, or someone else can register the name.');
const command = want === 'live' ? `npx ${PACKAGE}` : '';
html = html
  .replace(/data-launch="\w+"/, `data-launch="${want}"`)
  .replace(/(<code data-cmd>)[\s\S]*?(<\/code>)/g, `$1${command}<!-- launch:command -->$2`)
  .replace(/,"creativeWorkStatus":"[^"]*"/, '');
if (want === 'prelaunch') html = html.replace('"softwareVersion":"0.1.0"', '"softwareVersion":"0.1.0","creativeWorkStatus":"Not yet released"');
await writeFile(file, html);
console.log(`The site is now in "${want}".`);
