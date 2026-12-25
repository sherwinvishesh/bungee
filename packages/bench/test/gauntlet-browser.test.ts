import { describe, expect, it } from 'vitest';
import { pickBuild } from '../gauntlet/browser';

describe('which test browser a sweep uses', () => {
  it('stays with the build the tasks were frozen with when a newer one turns up', () => {
    expect(pickBuild(['chromium-1255', 'chromium-1260'], '')).toBe('chromium-1255');
    expect(pickBuild(['chromium-1260'], '')).toBeNull();
  });

  it('uses another one only when it is asked for by number, and never quietly instead of it', () => {
    expect(pickBuild(['chromium-1255', 'chromium-1260'], '1260')).toBe('chromium-1260');
    expect(() => pickBuild(['chromium-1255'], '1260')).toThrow('1260 is not installed');
  });
});
