// Requests sent to the engine and not answered yet, oldest first. A task is started by
// the one with its words; any other sent with it only steered it. So that one, and only
// that one, is who the bar says asked, and what "Switch to Drive and try again" runs.

export interface SentRequest<F> {
  text: string;
  from: F;
}

export class SentRequests<F> {
  private readonly sent: SentRequest<F>[] = [];

  /** Keeps a request until its answer comes back. Call what it returns then, whatever the answer. */
  add(text: string, from: F): () => void {
    const r = { text, from };
    this.sent.push(r);
    return () => {
      const i = this.sent.indexOf(r);
      if (i >= 0) this.sent.splice(i, 1);
    };
  }

  /** The request that started the task with these words: the oldest one sent with them, the engine taking requests in order. */
  starter(request: string): SentRequest<F> | null {
    return this.sent.find((r) => r.text === request) ?? null;
  }
}
