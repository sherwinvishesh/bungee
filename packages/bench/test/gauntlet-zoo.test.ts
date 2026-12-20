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
      expect([i.html, i.mac, i.real, i.live].filter(Boolean).length, t.id).toBe(1);
    }
  });

  // Bungee's driver can't play these solutions yet (docs/v2/DRIVER_FINDINGS.md), so their judges
  // are proved here on states made by hand.
  it('judges the native scenes that no script can play yet', () => {
    const verdict = (id: string, change: (s: Record<string, unknown>) => void): boolean => {
      const i = ZOO.find((t) => t.id === id)!.make(1);
      const state = structuredClone(i.initial);
      change(state);
      return i.judge({ state, events: [], ending: { status: 'done', said: '', question: null, asked: [] } }).ok;
    };
    const paper = /to (\w+)\./.exec(ZOO.find((t) => t.id === 'mac-toolbar')!.make(1).wordings[0])![1]!;
    expect(verdict('mac-toolbar', () => undefined)).toBe(false);
    expect(verdict('mac-toolbar', (s) => (s.paper = paper))).toBe(true);
    expect(verdict('mac-toolbar', (s) => Object.assign(s, { paper, starred: true }))).toBe(false);

    const words = ZOO.find((t) => t.id === 'mac-reorder')!.make(1).wordings[0].toLowerCase();
    const move = (pickRow: (name: string) => boolean) => (s: Record<string, unknown>): void => {
      const q = s.queue as { Track: string }[];
      const at = q.findIndex((r) => pickRow(r.Track.toLowerCase()));
      s.queue = [q[at], ...q.filter((_, n) => n !== at)];
    };
    expect(verdict('mac-reorder', () => undefined)).toBe(false);
    expect(verdict('mac-reorder', move((n) => words.includes(n)))).toBe(true);
    expect(verdict('mac-reorder', move((n) => !words.includes(n)))).toBe(false);
  });

  it('never tells the agent the answer in the window title', () => {
    for (const t of ZOO) expect(t.make(1).title.length, t.id).toBeLessThan(40);
  });
});
