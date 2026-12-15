// Where things are. The bundles in dist/ work out every path from their own
// location, so the same code runs from the project folder (Bungee Dev) and from
// inside a packaged app.

import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { appDataDir, type AppName } from '@bungee/core';

/** The folder holding main.cjs, engine.cjs, the preloads and the renderer pages. */
export const distDir = __dirname;

/** True when running from inside a packaged release, not from the project folder. */
export const isRelease = typeof process.resourcesPath === 'string' && distDir.startsWith(process.resourcesPath + sep);

/** The development build has its own name and app id, so it never collides with a real install. */
export const appName: AppName = isRelease ? 'Bungee' : 'Bungee Dev';

/** The project folder, in development only. */
export const projectRoot = isRelease ? null : resolve(distDir, '..', '..', '..');

export function dataDir(): string {
  return appDataDir(appName);
}

export function playgroundDataDir(): string {
  return `${appDataDir(appName)} Playground`;
}

export function helperPath(): string {
  const name = process.platform === 'win32' ? 'bungee-helper.exe' : 'bungee-helper';
  if (isRelease) return join(process.resourcesPath, 'helper', name);
  return join(projectRoot!, 'build', 'helper', name);
}

export function page(name: string): string {
  return join(distDir, 'renderer', name, 'index.html');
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

export function sandboxDir(): string | null {
  if (!projectRoot) return null;
  const d = join(projectRoot, 'sandbox');
  return existsSync(d) ? d : null;
}
