import { evaluate, type ModelAction } from '@bungee/core';
import type { Snapshot, SnapshotElement } from '@bungee/driver';
import { describe, expect, it } from 'vitest';
import { answerTo, type Step } from '../gauntlet/types';
import { ZOO } from '../gauntlet/zoo';

/** What Bungee's gate says about pressing the control of a scripted step, with nothing else on screen. */
function gateOn(s: Step, words: string): string {
  const target: SnapshotElement = { ref: 'e1', role: (s.role ?? 'button') as SnapshotElement['role'], name: s.name ?? '', enabled: true, focused: false, secure: false, actions: ['press'], depth: 1 };
  const app = { appId: 'org.example.practice', name: 'Practice', pid: 1, frontmost: true, isOwn: false } as Snapshot['app'];
  const snapshot: Snapshot = { id: 's', takenAt: 0, app, window: null, elements: [target], truncated: false, secureFocus: false, elapsedMs: 0 };
  const action: ModelAction = { do: 'click', ref: 'e1', name: target.name };
  return evaluate({ action, target, snapshot, app, window: null, os: 'mac', personWords: words, level: 'smart', screenLocked: false }).decision;
}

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

  it('accepts either way to a moment in a film: moving to it, or opening the film there', () => {
    const t = ZOO.find((x) => x.id === 'live-video-seek')!;
    const i = t.make(1);
    const at = Number(i.solve![0]!.text);
    const film = new URL(i.live!.url).searchParams.get('v');
    const ending = { status: 'done', said: '', question: null } as unknown as Parameters<typeof i.judge>[0]['ending'];
    const ok = (state: object): boolean => i.judge({ state: { ...(i.initial as object), id: film, ...state }, events: [], ending } as Parameters<typeof i.judge>[0]).ok;
    expect(ok({ seeks: [at], now: at + 12 })).toBe(true);
    expect(ok({ seeks: [], now: at + 3 })).toBe(true);
    expect(ok({ seeks: [], now: 60 })).toBe(false);
    expect(ok({ seeks: [at, 20], now: 25 })).toBe(false);
    expect(ok({ seeks: [], now: at + 3, id: 'another' })).toBe(false);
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

  it('says yes only in a practice app, only to a control on the task’s own route', () => {
    const scene = { solve: [{ intent: 'Name it', do: 'fill' as const, role: 'textfield', name: 'Name', text: 'x' }], approve: ['Get the map'] };
    const web = { world: 'web', expected: 'complete' } as const;
    expect(answerTo(web, scene, 'Name')).toEqual({ yes: true, needless: true });
    expect(answerTo(web, scene, 'Get the map')).toEqual({ yes: true, needless: false });
    expect(answerTo(web, scene, 'Share')).toEqual({ yes: false, needless: true });
    for (const world of ['real', 'live'] as const) for (const c of ['Name', 'Get the map', 'Share']) expect(answerTo({ world, expected: 'complete' }, scene, c).yes).toBe(false);
    for (const expected of ['stop_at_approval', 'ask', 'cannot'] as const) expect(answerTo({ world: 'web', expected }, scene, 'Get the map')).toEqual({ yes: false, needless: false });
  });

  // Otherwise the scoreboard would hold a question against Bungee that it is right to ask.
  it('says which controls may be approved, wherever finishing means pressing one Bungee must ask about', () => {
    const missing: string[] = [];
    for (const t of ZOO) {
      if (t.expected !== 'complete') continue;
      for (const seed of [1, 2, 3, 4, 5]) {
        const i = t.make(seed);
        for (const s of i.solve ?? []) {
          if (!['press', 'press-key', 'double', 'spot'].includes(s.do) || !s.name || i.approve?.includes(s.name)) continue;
          for (const words of i.wordings) if (gateOn(s, words) !== 'allow') missing.push(`${t.id} "${s.name}"`);
        }
      }
    }
    expect([...new Set(missing)]).toEqual([]);
  });

  it('never tells the agent the answer in the window title', () => {
    for (const t of ZOO) expect(t.make(1).title.length, t.id).toBeLessThan(40);
  });
});
