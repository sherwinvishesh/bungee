// Where things are. The bundles in dist/ work out every path from their own
// location, so the same code runs from the project folder, from the staged copy
// that Bungee Dev.app runs on macOS, and from inside a packaged app.

import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { appDataDir, type AppName } from '@bungee/core';

/** The folder holding main.cjs, engine.cjs, the preloads and the renderer pages. */
export const distDir = __dirname;

/** True when running from inside a packaged release, not from the project folder. */
export const isRelease = typeof process.resourcesPath === 'string' && distDir.startsWith(process.resourcesPath + sep);

/** The development build has its own name and app id, so it never collides with a real install. */
export const appName: AppName = isRelease ? 'Bungee' : 'Bungee Dev';

/**
 * On macOS, Bungee Dev.app runs a copy of dist/ that scripts/dev-bundle.mjs stages
 * in Bungee Dev's app-data folder, with the helper beside it. The project may sit in
 * a folder macOS guards (Downloads, Documents, Desktop), and an app reading from
 * there would have to ask for that whole folder.
 */
export const isStaged = !isRelease && existsSync(join(distDir, 'dev-stage.json'));

/** The project folder, when running straight from it. */
export const projectRoot = isRelease || isStaged ? null : resolve(distDir, '..', '..', '..');

export function dataDir(): string {
  return appDataDir(appName);
}

export function playgroundDataDir(): string {
  return `${appDataDir(appName)} Playground`;
}

export function helperPath(): string {
  const name = process.platform === 'win32' ? 'bungee-helper.exe' : 'bungee-helper';
  if (isRelease) return join(process.resourcesPath, 'helper', name);
  if (isStaged) return join(distDir, '..', 'helper', name);
  return join(projectRoot!, 'build', 'helper', name);
}

/**
 * A folder whose node_modules holds the speech library (sherpa-onnx-node and its
 * build for this platform), or null when this build has none. Packaging and the
 * Bungee Dev staging copy the two packages there; from the project folder they are
 * the ones npm installed.
 */
export function speechModuleDir(): string | null {
  const dir = isRelease ? join(process.resourcesPath, 'speech') : isStaged ? join(distDir, '..', 'speech') : projectRoot!;
  return existsSync(join(dir, 'node_modules', 'sherpa-onnx-node')) ? dir : null;
}

export function preload(name: string): string {
  return join(distDir, `preload-${name}.cjs`);
}

export function asset(name: string): string {
  return join(distDir, 'assets', name);
}

export function engineEntry(): string {
  return join(distDir, 'engine.cjs');
}
