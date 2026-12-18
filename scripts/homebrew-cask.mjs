#!/usr/bin/env node
// Writes the Homebrew cask for the Mac app: packaging/homebrew/Casks/bungee.rb.
// packaging/homebrew/ is laid out as a tap, so it can be pushed as a repository
// named homebrew-bungee. Then: brew install --cask <owner>/bungee/bungee
//
//   node scripts/homebrew-cask.mjs --repo <owner>/<name>   write the cask
//   node scripts/homebrew-cask.mjs --repo OWNER/bungee     the placeholder copy kept in the project
//   node scripts/homebrew-cask.mjs --check                 fail if the cask does not match the zip
//
// Options:
//   --repo <owner>/<name>  the GitHub repository with the releases. Without it, the
//                          origin remote is used if it is on GitHub.
//   --url <url>            download from this address instead of the GitHub release
//                          (for a local test: --url file:///path/to/the.zip)
//   --out <file>           write here instead of packaging/homebrew/Casks/bungee.rb
//
// The version comes from apps/desktop/package.json, like scripts/package.mjs. The
// SHA-256 is worked out from release/Bungee-<version>-mac-arm64.zip each time.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const show = (p) => (p.startsWith(root + sep) ? relative(root, p) : p);

let opts;
try {
  opts = parseArgs({
    options: { repo: { type: 'string' }, url: { type: 'string' }, out: { type: 'string' }, check: { type: 'boolean', default: false } },
  }).values;
} catch (e) {
  fail(`${e.message}\nUsage: node scripts/homebrew-cask.mjs --repo <owner>/<name> [--url <url>] [--out <file>] [--check]`);
}

const version = JSON.parse(readFileSync(join(root, 'apps', 'desktop', 'package.json'), 'utf8')).version;
const zipName = `Bungee-${version}-mac-arm64.zip`;
const zip = join(root, 'release', zipName);
const out = resolve(opts.out ?? join(root, 'packaging', 'homebrew', 'Casks', 'bungee.rb'));

function fail(msg, code = 1) {
  console.error(msg);
  process.exit(code);
}

const sha256 = (p) =>
  new Promise((ok, no) => {
    const h = createHash('sha256');
    createReadStream(p).on('data', (c) => h.update(c)).on('end', () => ok(h.digest('hex'))).on('error', no);
  });

/** owner/name from the origin remote, or null when there is none or it is not on GitHub. */
function originRepo() {
  let url;
  try {
    url = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
  const m = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url);
  return m ? `${m[1]}/${m[2]}` : null;
}

const repo = opts.check ? null : (opts.repo ?? originRepo());
if (!opts.check) {
  if (!repo) fail('No GitHub repository given and no origin remote on GitHub. Pass --repo <owner>/<name>, or --repo OWNER/bungee for the placeholder copy kept in the project.');
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo)) fail(`--repo must look like owner/name, not "${repo}".`);
  // The address goes inside a Ruby string, so keep out anything Ruby would read as code.
  if (opts.url !== undefined && !/^(https|file):\/\/[^\s"'\\#{}]+$/.test(opts.url)) fail('--url must be an https:// or file:// address with no spaces, quotes, backslashes, # or braces (percent-encode them).');
}

if (!existsSync(zip)) fail(`Missing ${show(zip)}. Run node scripts/package.mjs first.`, 2);
const sha = await sha256(zip);

if (opts.check) {
  if (!existsSync(out)) fail(`No cask at ${show(out)}. Run node scripts/homebrew-cask.mjs --repo <owner>/<name> first.`);
  const text = readFileSync(out, 'utf8');
  const got = { version: /^\s*version "([^"]*)"/m.exec(text)?.[1], sha256: /^\s*sha256 "([^"]*)"/m.exec(text)?.[1] };
  const want = { version, sha256: sha };
  const wrong = Object.keys(want).filter((k) => got[k] !== want[k]);
  if (wrong.length) {
    for (const k of wrong) console.error(`${k}: the cask says ${got[k] ?? 'nothing'}, ${zipName} is ${want[k]}`);
    fail(`${show(out)} does not match ${zipName}. Run node scripts/homebrew-cask.mjs --repo <owner>/<name> again.`);
  }
  console.log(`${show(out)} matches ${zipName}: version ${version}, sha256 ${sha}`);
  process.exit(0);
}

const homepage = `https://github.com/${repo}`;
// Homebrew wants the version in the address as #{version}, so an override gets the same treatment.
const url = opts.url?.replaceAll(version, '#{version}') ?? `${homepage}/releases/download/v#{version}/Bungee-#{version}-mac-arm64.zip`;
// livecheck asks GitHub for the latest release. With --url it still points at the repository.
const livecheckUrl = opts.url === undefined ? ':url' : `"${homepage}"`;

const cask = `# Written by scripts/homebrew-cask.mjs from release/${zipName}.
# Run it again rather than editing this file.
cask "bungee" do
  version "${version}"
  sha256 "${sha}"

  url "${url}"
  name "Bungee"
  desc "Desktop agent that can snap back what it did"
  homepage "${homepage}"

  livecheck do
    url ${livecheckUrl}
    strategy :github_latest
  end

  depends_on arch: :arm64
  depends_on macos: :sonoma

  app "Bungee.app"

  zap trash: [
    "~/Library/Application Support/Bungee Playground",
    "~/Library/Application Support/Bungee",
    "~/Library/Caches/app.bungee.desktop",
    "~/Library/HTTPStorages/app.bungee.desktop",
    "~/Library/Preferences/app.bungee.desktop.plist",
    "~/Library/Saved Application State/app.bungee.desktop.savedState",
  ]

  caveats <<~EOS
    Bungee is not notarised by Apple, so macOS blocks it the first time you open it.
    To open it, go to System Settings > Privacy & Security, scroll down to the
    message about Bungee and press Open Anyway.

    After every upgrade, macOS treats the new build as a new app, so Bungee may
    say Accessibility or Screen Recording is off although its switch is on. Press
    Reset under Permissions in Bungee's Settings, then turn Bungee on again when
    macOS asks. Or, in System Settings > Privacy & Security > Accessibility, remove
    the old Bungee entry with the minus (-) button and turn on the new one. Do the
    same in Screen Recording.
  EOS
end
`;

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, cask);
console.log(`Wrote ${show(out)}: version ${version}, sha256 ${sha}, ${opts.url ?? `${homepage}/releases/download/v${version}/${zipName}`}`);
