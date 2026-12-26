// The jobs that coding agents lead, by name. An agent reaches its job through Bungee's tools (MCP),
// from outside or because Bungee started it, and always in single calls: a look, or a reply. The job
// itself goes on in between, as the engine's one running task.

import { LedMind, ProviderError, type Shown } from '@bungee/core';
import type { ShownToAgent, SubmitOptions, SubmitOutcome } from '../shared/engine-protocol';
import type { Requests } from './requests';

/** A job stays this long after its end, for an answer that is still on its way. */
const KEPT_MS = 60_000;
/** An agent that has not answered for this long gives way when the person asks for something else. */
const SILENT_MS = 20_000;
/** And after this long its job ends by itself. It may be waiting for the person's answer to a question of its own. */
const GONE_MS = 10 * 60_000;

export class Jobs {
  /** `outside`: started from the agent's side. Bungee starts, and ends, the other kind itself. */
  private readonly all = new Map<string, { mind: LedMind; outside: boolean }>();

  /** Keeps a job where its agent finds it. Gives back what forgets it. */
  keep(job: string, mind: LedMind, outside: boolean): () => void {
    this.all.set(job, { mind, outside });
    if (outside) {
      const watch = setInterval(() => {
        if (mind.silentMs() > GONE_MS) mind.leave(new ProviderError('not-running', `${mind.who} stopped answering, so Bungee ended the job.`));
      }, 30_000);
      watch.unref();
      void mind.finished.then(() => clearInterval(watch));
    }
    return () => void setTimeout(() => this.all.delete(job), KEPT_MS).unref();
  }

  /** A whole job led from outside, from its start to its end. */
  async lead(text: string, o: SubmitOptions & { led: { job: string; who: string } }, requests: Requests): Promise<SubmitOutcome> {
    const mind = new LedMind(o.led.who);
    const forget = this.keep(o.led.job, mind, true);
    try {
      const out = await requests.lead(text, o, mind);
      if (out.kind === 'refused') mind.end({ status: 'failed', summary: out.message });
      return out;
    } catch (e) {
      mind.end({ status: 'failed', summary: e instanceof Error ? e.message : String(e) });
      throw e;
    } finally {
      forget();
    }
  }

  /** Ends a job from outside whose agent seems to have gone home, so that the person never waits for it. Whether there was one. */
  letGo(): boolean {
    for (const { mind, outside } of this.all.values()) {
      if (!outside || mind.silentMs() < SILENT_MS) continue;
      mind.leave(new ProviderError('not-running', `${mind.who} was not answering, so Bungee took your request instead.`));
      return true;
    }
    return false;
  }

  async look(job: unknown): Promise<ShownToAgent> {
    return toAgent(await this.of(job).look());
  }

  async reply(job: unknown, reply: unknown): Promise<ShownToAgent> {
    return toAgent(await this.of(job).reply(String(reply ?? '')));
  }

  leave(job: unknown): void {
    const mind = this.of(job);
    mind.leave(new ProviderError('not-running', `${mind.who} left before the job was finished.`));
  }

  private of(job: unknown): LedMind {
    const j = this.all.get(String(job ?? ''));
    if (!j) throw new Error('There is no such job. It may have ended a while ago.');
    return j.mind;
  }
}

/** What an agent is shown, in a form that can leave this process. */
function toAgent(s: Shown): ShownToAgent {
  if (s.over) return { say: s.say, over: s.over };
  return { say: s.say, ...(s.image ? { png: Buffer.from(s.image.png).toString('base64') } : {}) };
}
