// The look-alike window: a browser stacks its second window exactly on the first.
import { describe, expect, it } from 'vitest';
import type { DriverAction, DesktopDriver, Rect, WindowInfo } from '@bungee/driver';
import { overTwin } from '../gauntlet/run';

const PID = 4242;

/** Windows front to back, where a click brings the one under it to the front. */
function stacked(...places: [string, Rect][]) {
  const order = places.map(([id, bounds]) => ({ id, bounds: { ...bounds } }));
  const info = (): WindowInfo[] =>
    order.map((w, i) => ({ id: w.id, title: w.id, bounds: w.bounds, focused: i === 0, app: { name: 'Browser', appId: 'test.browser', pid: PID, frontmost: true, isOwn: false } }) as unknown as WindowInfo);
  const act = (a: DriverAction) => {
    if (a.kind === 'moveWindow') order.find((w) => w.id === a.window)!.bounds = { ...a.bounds };
    if (a.kind === 'click' && a.point) {
      const p = a.point;
      const i = order.findIndex(({ bounds: b }) => p.x >= b.x && p.y >= b.y && p.x < b.x + b.width && p.y < b.y + b.height);
      if (i > 0) order.unshift(...order.splice(i, 1));
    }
    return Promise.resolve({ ok: true, delivered: 'event-global', elapsedMs: 0 });
  };
  return { desk: { windows: () => Promise.resolve(info()), act } as unknown as DesktopDriver, info };
}

describe('a look-alike window', () => {
  const place = { x: 120, y: 80, width: 1100, height: 760 };

  it('gives the front back to the task’s own window when both sit in the same place', async () => {
    const { desk, info } = stacked(['twin', place], ['mine', place]);
    await overTwin(desk, PID, info()[1]!);
    expect(info().find((w) => w.focused)?.id).toBe('mine');
  });

  it('leaves the look-alike open, and the task’s own window where it was', async () => {
    const { desk, info } = stacked(['twin', place], ['mine', place]);
    await overTwin(desk, PID, info()[1]!);
    expect(info().map((w) => w.id).sort()).toEqual(['mine', 'twin']);
    expect(info().find((w) => w.id === 'mine')?.bounds).toEqual(place);
  });
});
