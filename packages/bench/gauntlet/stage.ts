// Puts a scene on the real screen: Bungee Dev with its test door open, and a browser with
// a throwaway profile. Everything started here is stopped here.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { appDataDir, ControlClient, controlEndpoint, readToken, tokenPath } from '@bungee/core';
import type { DesktopDriver, WindowInfo } from '@bungee/driver';
import { throwawayBrowser } from './browser';
import { sleep, until } from './mac';
import { openRelay } from './relay';

const DEV_APP = resolve('build', 'Bungee Dev.app');
const DEV_DIR = appDataDir('Bungee Dev', process.env);
export const SANDBOX = resolve('sandbox');

const devRuns = (): boolean => spawnSync('pgrep', ['-f', 'Bungee Dev.app/Contents/MacOS/']).status === 0;

async function quitDev(): Promise<void> {
  const c = await ControlClient.connect({ endpoint: controlEndpoint(DEV_DIR), token: readToken(tokenPath(DEV_DIR)), client: 'cli', timeoutMs: 5000 }).catch(() => null);
  await c?.call('quit').catch(() => undefined);
  c?.close();
  await until('Bungee Dev to quit', () => !devRuns(), 15_000);
}

/** Starts Bungee Dev with the door open and returns the driver behind it. */
export async function openDesk(): Promise<{ driver: DesktopDriver; close(): Promise<void> }> {
  if (!existsSync(DEV_APP)) throw new Error('Build Bungee Dev first: npm run dev.');
  const door = join(DEV_DIR, 'gauntlet.sock');
  if (devRuns()) await quitDev();
  rmSync(door, { force: true });
  spawnSync('open', ['-g', '--env', 'BUNGEE_GAUNTLET=1', '--env', 'BUNGEE_SKIP_ONBOARDING=1', DEV_APP]);
  const driver = await until('Bungee Dev’s test door', () => (existsSync(door) ? openRelay(door, readToken(tokenPath(DEV_DIR))).catch(() => null) : null), 30_000);
  const p = await driver.permissions();
  if (p.accessibility !== 'granted' || p.screenRecording !== 'granted') throw new Error(`Bungee Dev needs Accessibility and Screen Recording. macOS says: ${p.accessibility}, ${p.screenRecording}.`);
  return {
    driver,
    close: async () => {
      await driver.releaseAll().catch(() => undefined);
      await driver.close();
      await quitDev().catch(() => undefined);
    },
  };
}

export interface Placed {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A Chromium of our own with an empty profile, one window for each address. */
export class TestBrowser {
  private constructor(
    private readonly child: ChildProcess,
    readonly profile: string,
    readonly pid: number,
  ) {}

  static async open(url: string, at: Placed, more: string[] = []): Promise<TestBrowser> {
    mkdirSync(join(SANDBOX, 'profiles'), { recursive: true, mode: 0o700 });
    const profile = mkdtempSync(join(SANDBOX, 'profiles', 'p-'));
    const args = [`--user-data-dir=${profile}`, `--window-position=${at.x},${at.y}`, `--window-size=${at.width},${at.height}`, '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--password-store=basic', '--disable-sync', '--disable-background-networking', '--disable-component-update', '--test-type', '--mute-audio', ...more, '--new-window', url];
    const child = spawn(throwawayBrowser(), args, { stdio: 'ignore' });
    if (!child.pid) throw new Error('The test browser did not start.');
    return new TestBrowser(child, profile, child.pid);
  }

  /** Another window in the same browser. */
  another(url: string, at: Placed): void {
    spawnSync(throwawayBrowser(), [`--user-data-dir=${this.profile}`, `--window-position=${at.x},${at.y}`, `--window-size=${at.width},${at.height}`, '--new-window', url], { stdio: 'ignore', timeout: 10_000 });
  }

  async windows(d: DesktopDriver): Promise<WindowInfo[]> {
    return (await d.windows()).filter((w) => w.app.pid === this.pid && !w.popup);
  }

  async close(): Promise<void> {
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill('SIGTERM');
      const gone = until('the test browser to close', () => this.child.exitCode !== null || this.child.signalCode !== null, 5000);
      await gone.catch(() => this.child.kill('SIGKILL'));
    }
    await sleep(150);
    rmSync(this.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
