// Lets one call through at a time. Each call's own promise settles when it has finished,
// and the next starts only then, even if the one before failed.

export class Turnstile {
  private tail: Promise<unknown> = Promise.resolve();

  pass<T>(f: () => Promise<T>): Promise<T> {
    const run = this.tail.then(f, f);
    this.tail = run.catch(() => undefined);
    return run;
  }
}
