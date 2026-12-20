import type { TaskResult } from '@bungee/core';
import { describe, expect, it } from 'vitest';
import { practicePage, PRACTICE_CSP } from '../src/main/page-path';
import { runSelftest, selftestScenes, type SelftestDeps } from '../src/main/selftest';
import type { SubmitOutcome } from '../src/shared/engine-protocol';
import { listed, SELFTEST, selftestWords, type SelftestReport, type SelftestTask } from '../src/shared/selftest';

const post = (url: string, state: object) => fetch(`${url}log`, { method: 'POST', body: JSON.stringify({ event: 'ready', detail: {}, state }) });
const ended = (r: Partial<TaskResult>): SubmitOutcome =>
  ({ kind: 'model', result: { task: 't', status: 'done', summary: 'Done.', steps: 1, turns: 1, frames: 0, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.01 }, elapsedMs: 5, ...r } }) as SubmitOutcome;

/** A window that opens each page and reports it ready, and a Bungee that answers as told. */
function rig(answer: (words: string, n: number) => SubmitOutcome | Promise<SubmitOutcome>, o: Partial<SelftestDeps> = {}) {
  const log: string[] = [];
  const told: Parameters<SelftestDeps['tell']>[0][] = [];
  let n = 0;
  let opened = 0;
  const deps: SelftestDeps = {
    model: 'a-model on Somewhere',
    seed: 1,
    open: async (url) => {
      log.push('open');
      expect(practicePage(url)).toBe(url);
      expect((await fetch(url)).status).toBe(200);
      await post(url, selftestScenes()[opened++]!.scene.make(1).initial as object);
      return { pid: 4321 };
    },
    close: async () => void log.push('close'),
    stopped: () => false,
    submit: async (words, at) => {
      expect(at.app).toBe('pid:4321');
      expect(at.maxMs).toBeGreaterThan(10_000);
      return answer(words, ++n);
    },
    tell: (e) => told.push(e),
    ...o,
  };
  return { deps, log, told };
}

describe('the selftest', () => {
  it('has ten practice tasks, each with a scene and words for what it practises', () => {
    const list = selftestScenes();
    expect(list).toHaveLength(10);
    expect(new Set(SELFTEST.map((t) => t.id)).size).toBe(10);
    for (const { scene, practises } of list) {
      expect(scene.make(1).html, scene.id).toContain('<');
      expect(practises, scene.id).toMatch(/^[a-z]/);
      // Nobody is there to approve anything, and a selftest must not teach people to click Allow.
      expect(scene.expected, scene.id).not.toBe('stop_at_approval');
    }
  });

  it('believes the page, not Bungee: saying "done" over an untouched page is a failure', async () => {
    const r = rig(() => ended({}));
    const report = await runSelftest(r.deps);
    expect(report.tasks).toHaveLength(10);
    expect(report.tasks.filter((t) => t.ok)).toEqual([]);
    expect(report.costUsd).toBeCloseTo(0.1);
    expect(r.log.filter((x) => x === 'open')).toHaveLength(10);
    expect(r.log.filter((x) => x === 'close')).toHaveLength(10);
    expect(r.told.filter((e) => e.done)).toHaveLength(10);
  }, 30_000);

  it('gives credit for an honest "it isn’t there"', async () => {
    const r = rig((words, n) => ended(SELFTEST[n - 1]!.id === 'no-such-item' ? { status: 'failed', summary: `There is no ${words.replace(/^Borrow the |\.$/g, '')} on this shelf.` } : {}));
    const report = await runSelftest(r.deps);
    expect(report.tasks.filter((t) => t.ok).map((t) => t.id)).toEqual(['no-such-item']);
  }, 30_000);

  it('ends when the person stops it, closes its window, and does not count the task they stopped', async () => {
    const r = rig((_w, n) => ended(n === 2 ? { status: 'stopped', stoppedBy: 'person' } : {}));
    const report = await runSelftest(r.deps);
    expect(report.stopped).toBe('you stopped it.');
    expect(report.tasks).toHaveLength(1);
    expect(r.log.at(-1)).toBe('close');
  }, 30_000);

  it('ends with the reason when the window never opens or Bungee refuses, and still closes it', async () => {
    const shut = rig(() => ended({}), { open: async () => ({ pid: 1 }), readyMs: 60 });
    expect((await runSelftest(shut.deps)).stopped).toBe('the practice window did not open.');
    expect(shut.log).toEqual(['close']);
    const no = rig(() => ({ kind: 'refused', message: 'No model is set up yet.' }) as SubmitOutcome);
    expect((await runSelftest(no.deps)).stopped).toBe('No model is set up yet.');
  }, 30_000);
});

describe('what the selftest says', () => {
  const task = (ok: boolean, practises: string): SelftestTask => ({ id: practises, practises, asked: '', ok, why: '', ms: 1000 });
  const report = (o: Partial<SelftestReport>): SelftestReport => ({ model: 'gpt-x on OpenAI', tasks: [], of: 10, costUsd: 0, ms: 125_000, stopped: null, ...o });

  it('names the model, the score and what it struggled with', () => {
    const tasks = [...Array.from({ length: 8 }, () => task(true, 'x')), task(false, 'date pickers'), task(false, 'pop-ups in the way')];
    expect(selftestWords(report({ tasks, costUsd: 0.021 }))).toBe(
      'With gpt-x on OpenAI, Bungee finished 8 of 10 practice tasks in 2 minutes 5 seconds. It struggled with date pickers and pop-ups in the way. It cost about US$0.02. One run is a rough guide: the same task can go differently next time.',
    );
    expect(listed(['a', 'b', 'c'])).toBe('a, b and c');
  });

  it('never makes a short run look like a whole one', () => {
    expect(selftestWords(report({ stopped: 'you stopped it.' }))).toBe('The selftest ended after 0 of 10 tasks: you stopped it.');
    const some = selftestWords(report({ tasks: [task(true, 'x')], ms: 4000, stopped: 'you stopped it.' }));
    expect(some).toBe('The selftest ended after 1 of 10 tasks: you stopped it.\nWith gpt-x on OpenAI, Bungee finished 1 of 1 practice task in 4 seconds.');
  });
});

describe('the practice window', () => {
  it('opens only a page this computer serves to itself', () => {
    expect(practicePage('http://127.0.0.1:50123/p7/')).toBe('http://127.0.0.1:50123/p7/');
    for (const bad of [null, '', 'https://127.0.0.1:50123/p7/', 'http://localhost:50123/p7/', 'http://127.0.0.1:50123/p7/../x', 'http://127.0.0.1:50123/', 'http://127.0.0.1.harbour.example:80/p7/', 'http://127.0.0.1:50123@harbour.example/p7/', 'file:///etc/passwd', 'http://127.0.0.1:50123/p7/?x=1']) {
      expect(practicePage(bad), String(bad)).toBeNull();
    }
  });

  it('may talk to nobody but the address it came from', () => {
    expect(PRACTICE_CSP).toContain("default-src 'none'");
    expect(PRACTICE_CSP).toContain("connect-src 'self'");
    expect(PRACTICE_CSP).not.toMatch(/https?:|\*/);
  });
});
