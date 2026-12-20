// Builds and starts the native practice app (native/Fieldwork.swift).

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { MacScene, ZooEvent } from './types';

const SOURCE = resolve('packages', 'bench', 'gauntlet', 'native', 'Fieldwork.swift');
const APP = resolve('build', 'Fieldwork.app');
const BINARY = join(APP, 'Contents', 'MacOS', 'Fieldwork');
export const FIELDWORK_ID = 'test.fieldwork';

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Fieldwork</string><key>CFBundleIdentifier</key><string>${FIELDWORK_ID}</string>
<key>CFBundleName</key><string>Fieldwork</string><key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string><key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSHighResolutionCapable</key><true/><key>NSPrincipalClass</key><string>NSApplication</string>
</dict></plist>`;

export function buildFieldwork(): void {
  if (existsSync(BINARY) && statSync(BINARY).mtimeMs > statSync(SOURCE).mtimeMs) return;
  mkdirSync(join(APP, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(join(APP, 'Contents', 'Info.plist'), PLIST);
  const sdk = execFileSync('xcrun', ['--show-sdk-path'], { encoding: 'utf8' }).trim();
  execFileSync('swiftc', ['-O', '-swift-version', '5', '-sdk', sdk, '-framework', 'AppKit', '-o', BINARY, SOURCE], { stdio: 'inherit' });
  execFileSync('codesign', ['--force', '--sign', '-', APP], { stdio: 'pipe' });
}

export class Fieldwork {
  private constructor(
    readonly child: ChildProcess,
    readonly pid: number,
    private readonly log: string,
    private readonly initial: Record<string, unknown>,
  ) {}

  /** `dir` is the run's own folder; `files`, inside it, is what the scene's panels show. */
  static open(scene: MacScene, dir: string, files: string, place: { x: number; y: number }): Fieldwork {
    buildFieldwork();
    const log = join(dir, 'log.jsonl');
    const spec = join(dir, 'scene.json');
    writeFileSync(log, '', { mode: 0o600 });
    writeFileSync(spec, JSON.stringify({ ...scene, place }).replaceAll('$DIR', files), { mode: 0o600 });
    // Windows are never put back from an earlier run.
    const child = spawn(BINARY, [spec, log, '-ApplePersistenceIgnoreState', 'YES', '-NSQuitAlwaysKeepsWindows', 'NO'], { stdio: 'ignore' });
    if (!child.pid) throw new Error('The practice app did not start.');
    return new Fieldwork(child, child.pid, log, scene.state);
  }

  events(): ZooEvent[] {
    return readFileSync(this.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as ZooEvent);
  }

  state(): Record<string, unknown> {
    return (this.events().at(-1)?.state as Record<string, unknown> | undefined) ?? this.initial;
  }
}
