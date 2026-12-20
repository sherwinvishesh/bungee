import { describe, expect, it } from 'vitest';
import { SETS, setOf } from '../gauntlet/sets';
import { ZOO } from '../gauntlet/zoo';

const worldOf = (id: string): string | undefined => ZOO.find((t) => t.id === id)?.world;

describe('the named sets', () => {
  it('name only tasks that exist, once each', () => {
    for (const [name, ids] of Object.entries(SETS)) {
      expect(ids.filter((id) => !worldOf(id)), name).toEqual([]);
      expect(new Set(ids).size, name).toBe(ids.length);
    }
  });

  it('have the sizes the plan calls for, and the smoke set spans the tiers', () => {
    expect(setOf('smoke')).toHaveLength(12);
    expect(setOf('table')).toHaveLength(20);
    expect(setOf('pilot')).toHaveLength(5);
    expect(new Set(setOf('smoke').map(worldOf))).toEqual(new Set(['web', 'electron', 'mac', 'real']));
  });

  it('vary every practice task and a third of the real-app ones, and leave live sites alone', () => {
    const worlds = setOf('varied').map(worldOf);
    expect(worlds.filter((w) => w !== 'real')).toHaveLength(ZOO.filter((t) => t.world !== 'real' && t.world !== 'live').length);
    expect(worlds.filter((w) => w === 'real')).toHaveLength(Math.ceil(ZOO.filter((t) => t.world === 'real').length / 3));
    expect(worlds).not.toContain('live');
  });

  it('say which sets there are when asked for one that is not there', () => {
    expect(() => setOf('nope')).toThrow(/smoke, table, pilot, look, varied/);
  });
});
