import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { appVersion } from '../gauntlet/mac';

describe.skipIf(process.platform !== 'darwin')('the version of the app under test', () => {
  it('is read from the bundle a process runs from', () => {
    const finder = Number(spawnSync('pgrep', ['-x', 'Finder'], { encoding: 'utf8' }).stdout.split('\n')[0]);
    if (!finder) return; // A build machine without a desktop.
    expect(appVersion(finder)).toEqual(['Finder', expect.stringMatching(/^\d+(\.\d+)*$/)]);
  });

  it('is left out for a program that is not an app, or is gone', () => {
    expect(appVersion(process.pid)).toBeNull();
    expect(appVersion(999_999_999)).toBeNull();
  });
});
