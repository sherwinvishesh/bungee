// Requests sent to the engine and not answered yet, oldest first. A task is started by
// the one with its words; any other sent with it only steered it. So that one, and only
// that one, is who the bar says asked, and what "Try another way" runs again.

/** `how` is how it was sent (a preview, spoken, for one app), so a second try is sent the same way. */
export interface SentRequest<F, H = undefined> {
  text: string;
  from: F;
  how: H;
}

export class SentRequests<F, H = undefined> {
  private readonly sent: SentRequest<F, H>[] = [];

  /** Keeps a request until its answer comes back. Call what it returns then, whatever the answer. */
  add(text: string, from: F, how: H): () => void {
    const r = { text, from, how };
    this.sent.push(r);
    return () => {
      const i = this.sent.indexOf(r);
      if (i >= 0) this.sent.splice(i, 1);
    };
  }

  /** The request that started the task with these words: the oldest one sent with them, the engine taking requests in order. */
  starter(request: string): SentRequest<F, H> | null {
    return this.sent.find((r) => r.text === request) ?? null;
  }
}
