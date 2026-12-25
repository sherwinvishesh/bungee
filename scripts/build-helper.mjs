#!/usr/bin/env node
// Builds the native desktop helper for this platform into build/helper/.
//   node scripts/build-helper.mjs            build for this machine's architecture
//   node scripts/build-helper.mjs --universal  macOS only: arm64 + x86_64 in one file
//
// The macOS helper is signed ad hoc with a fixed identifier. It lives outside
// the app bundle in development, so rebuilding it does not change the bundle
// that holds the permission grants (see docs/adr/0001).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const outDir = join(root, 'build', 'helper');
const universal = process.argv.includes('--universal');

function run(cmd, args) {
  execFileSync(cmd, args, { stdio: 'inherit', cwd: root });
}

function buildMac() {
  const srcDir = join(root, 'apps', 'desktop', 'native', 'macos', 'Sources');
  const sources = readdirSync(srcDir).filter((f) => f.endsWith('.swift')).map((f) => join(srcDir, f));
  const sdk = execFileSync('xcrun', ['--show-sdk-path'], { encoding: 'utf8' }).trim();
  const frameworks = ['AppKit', 'ApplicationServices', 'ScreenCaptureKit', 'Carbon', 'AVFoundation', 'CoreAudio'].flatMap((f) => ['-framework', f]);
  const archs = universal ? ['arm64', 'x86_64'] : [process.arch === 'arm64' ? 'arm64' : 'x86_64'];
  const out = join(outDir, 'bungee-helper');
  const parts = [];
  for (const arch of archs) {
    const part = archs.length > 1 ? `${out}-${arch}` : out;
    run('swiftc', ['-O', '-swift-version', '5', '-target', `${arch}-apple-macos14.0`, '-sdk', sdk, ...frameworks, '-o', part, ...sources]);
    parts.push(part);
  }
  if (parts.length > 1) {
    run('lipo', ['-create', '-output', out, ...parts]);
    for (const p of parts) rmSync(p);
  }
  run('codesign', ['--force', '--sign', '-', '--identifier', 'app.bungee.helper', out]);
  return out;
}

mkdirSync(outDir, { recursive: true });
if (process.platform === 'darwin') {
  const out = buildMac();
  console.log(`built ${out} (${Math.round(statSync(out).size / 1024)} KB)`);
} else {
  console.log(`No native helper is built on ${process.platform} yet; that platform's driver is behind a flag (see docs/setup).`);
}
