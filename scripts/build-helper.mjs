#!/usr/bin/env node
// Builds the native desktop helper for this platform into build/helper/.
//   node scripts/build-helper.mjs            build for this machine's architecture
//   node scripts/build-helper.mjs --universal  macOS only: arm64 + x86_64 in one file
//   node scripts/build-helper.mjs --windows    the Windows helper (x64), from any system with Go
//
// The macOS helper is signed ad hoc with a fixed identifier. It lives outside
// the app bundle in development, so rebuilding it does not change the bundle
// that holds the permission grants (see docs/adr/0001).
//
// The Windows helper is a Go program (docs/adr/0009) and builds the same on every system.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const outDir = join(root, 'build', 'helper');
const universal = process.argv.includes('--universal');
const windows = process.platform === 'win32' || process.argv.includes('--windows');

function run(cmd, args, opts = {}) {
  execFileSync(cmd, args, { stdio: 'inherit', cwd: root, ...opts });
}

function buildWindows() {
  if (spawnSync('go', ['version'], { stdio: 'ignore' }).status !== 0) {
    console.error('The Windows helper needs Go (https://go.dev/dl). Install it, or build in the CI job.');
    process.exit(1);
  }
  const out = join(outDir, 'bungee-helper.exe');
  // No window of its own (windowsgui), no paths from this computer in it (trimpath).
  run('go', ['build', '-trimpath', '-ldflags', '-s -w -H=windowsgui', '-o', out, '.'], {
    cwd: join(root, 'apps', 'desktop', 'native', 'windows'),
    env: { ...process.env, GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0' },
  });
  return out;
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
if (windows || process.platform === 'darwin') {
  const out = windows ? buildWindows() : buildMac();
  console.log(`built ${out} (${Math.round(statSync(out).size / 1024)} KB)`);
} else {
  console.log(`No native helper is built on ${process.platform} yet; that platform's driver is behind a flag (see docs/setup).`);
}
