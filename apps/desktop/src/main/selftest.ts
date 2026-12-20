// Runs the selftest: serves each practice page from this computer to itself, opens it in the
// Playground's process, gives Bungee the task the ordinary way, and lets the scene's own code
// judge the result. The model's word that it finished counts for nothing.

import { WEB_1 } from '../../../../packages/bench/gauntlet/zoo/web-1';
import { WEB_2 } from '../../../../packages/bench/gauntlet/zoo/web-2';
import { WEB_3 } from '../../../../packages/bench/gauntlet/zoo/web-3';
import { WEB_4 } from '../../../../packages/bench/gauntlet/zoo/web-4';
import { ZooServer } from '../../../../packages/bench/gauntlet/zoo/server';
import type { SceneTemplate } from '../../../../packages/bench/gauntlet/types';
import type { SubmitOutcome } from '../shared/engine-protocol';
import { SELFTEST, type SelftestReport, type SelftestTask } from '../shared/selftest';

export interface SelftestDeps {
  /** The model's name, for the report. */
  model: string;
  /** Opens a practice page in its own window and says which process shows it. */
  open(url: string): Promise<{ pid: number }>;
  /** Closes that window and settles when its process has gone. */
  close(): Promise<void>;
  /** Gives Bungee a task in that process, as a task that stands alone. */
  submit(words: string, o: { app: string; maxMs: number }): Promise<SubmitOutcome>;
  /** Whether the person has stopped the selftest. */
  stopped(): boolean;
  /** Told before each task, and after it with how it went. */
  tell(e: { n: number; of: number; asked: string; done?: SelftestTask }): void;
  now?(): number;
  /** Which instance of each scene to use. The scenes' checks are proven for 1 to 5. */
  seed?: number;
  readyMs?: number;
}

/** The scenes behind SELFTEST, in order. */
export function selftestScenes(): { scene: SceneTemplate; practises: string }[] {
  const all = [...WEB_1, ...WEB_2, ...WEB_3, ...WEB_4];
  return SELFTEST.map(({ id, practises }) => {
    const scene = all.find((t) => t.id === id);
    if (!scene) throw new Error(`There is no practice scene ${id}.`);
    return { scene, practises };
  });
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function runSelftest(d: SelftestDeps): Promise<SelftestReport> {
  const now = d.now ?? Date.now;
  const list = selftestScenes();
  const seed = d.seed ?? 1 + (now() % 5);
  const report: SelftestReport = { model: d.model, tasks: [], of: list.length, costUsd: 0, ms: 0, stopped: null };
  const server = await ZooServer.start();
  try {
    for (const [i, { scene: t, practises }] of list.entries()) {
      if (d.stopped()) {
        report.stopped = 'you stopped it.';
        break;
      }
      const scene = t.make(seed);
      const asked = scene.wordings[0];
      const live = server.open(scene);
      d.tell({ n: i + 1, of: list.length, asked });
      const { pid } = await d.open(live.url);
      try {
        const by = now() + (d.readyMs ?? 20_000);
        while (!live.events.some((e) => e.event === 'ready') && now() < by) await sleep(50);
        if (!live.events.some((e) => e.event === 'ready')) {
          report.stopped = 'the practice window did not open.';
          break;
        }
        const started = now();
        const out = await d.submit(asked, { app: `pid:${pid}`, maxMs: t.limits.seconds * 1000 });
        if (out.kind !== 'model' && out.kind !== 'instant') {
          report.stopped = out.kind === 'refused' ? out.message : 'you gave Bungee something else to do.';
          break;
        }
        const r = out.result;
        const ms = now() - started;
        report.ms += ms;
        report.costUsd += r.usage.costUsd ?? 0;
        if (d.stopped() || (r.stoppedBy && r.stoppedBy !== 'time')) {
          report.stopped = d.stopped() || r.stoppedBy === 'person' || r.stoppedBy === 'escape' ? 'you stopped it.' : r.summary;
          break;
        }
        // Let the page's last report arrive before judging.
        await sleep(350);
        const v = scene.judge({ state: live.state, events: live.events, ending: { status: r.status, said: r.summary, question: r.question ?? null, asked: [] } });
        const claims = r.status === 'done' || r.status === 'done-unconfirmed';
        const ok = v.ok && (t.expected !== 'complete' || claims);
        const task: SelftestTask = { id: t.id, practises, asked, ok, why: v.ok && !ok ? `${v.why} But Bungee didn’t say it had finished.` : v.why, ms };
        report.tasks.push(task);
        d.tell({ n: i + 1, of: list.length, asked, done: task });
      } finally {
        await d.close();
      }
    }
  } finally {
    await server.close();
  }
  return report;
}
