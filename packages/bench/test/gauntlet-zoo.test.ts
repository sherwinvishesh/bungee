import { describe, expect, it } from 'vitest';
import { ZOO } from '../gauntlet/zoo';

describe('the Zoo', () => {
  it('names every scene once', () => {
    expect(new Set(ZOO.map((t) => t.id)).size).toBe(ZOO.length);
  });

  it('gives the same scene for the same seed, and another for another', () => {
    for (const t of ZOO) {
      const said = (seed: number): string => JSON.stringify(t.make(seed));
      expect(said(3), t.id).toBe(said(3));
      expect(new Set([1, 2, 3, 4, 5].map(said)).size, t.id).toBeGreaterThan(1);
    }
  });

  it('words every task three ways, with a way to do it and a way to get it wrong', () => {
    for (const t of ZOO) {
      const i = t.make(1);
      expect(new Set(i.wordings).size, t.id).toBe(3);
      expect(i.nearMiss ?? i.badEnding, t.id).toBeDefined();
      expect(Boolean(i.html) !== Boolean(i.mac), t.id).toBe(true);
    }
  });

  it('never tells the agent the answer in the window title', () => {
    for (const t of ZOO) expect(t.make(1).title.length, t.id).toBeLessThan(40);
  });
});
