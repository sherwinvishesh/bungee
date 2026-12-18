// bungee models pull: ask the Ollama on this computer to download a model.
// Bungee never fetches the model itself. It only talks to 127.0.0.1, through
// Ollama's documented /api/pull, and shows Ollama's progress.

export const OLLAMA_HERE = 'http://127.0.0.1:11434';

/** The same rule the app uses for a model name. */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;

export function modelNameOk(name: string): boolean {
  return MODEL_NAME.test(name) && !name.includes('..');
}

export class PullError extends Error {
  constructor(
    readonly code: 'no-server' | 'bad-name' | 'failed',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export interface PullOptions {
  fetch?: typeof fetch;
  /** Bytes done and in all, summed over the parts Ollama has announced so far. */
  progress?(done: number, total: number, status: string): void;
  signal?: AbortSignal;
}

/** Pulls a model through the local Ollama and resolves when Ollama says it is done. */
export async function pullOllama(name: string, o: PullOptions = {}): Promise<void> {
  if (!modelNameOk(name)) throw new PullError('bad-name', `${JSON.stringify(name)} is not a model name.`);
  const f = o.fetch ?? fetch;
  let res: Response;
  try {
    res = await f(`${OLLAMA_HERE}/api/pull`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: name, stream: true }),
      ...(o.signal ? { signal: o.signal } : {}),
    });
  } catch (e) {
    throw new PullError('no-server', 'Ollama is not running on this computer. Start it, then try again.', { cause: e });
  }
  if (!res.ok || !res.body) {
    const text = (await res.text().catch(() => '')).slice(0, 300);
    throw new PullError('failed', `Ollama refused the download (${res.status})${text ? `: ${errorText(text)}` : ''}.`);
  }
  const parts = new Map<string, { done: number; total: number }>();
  let ended = false;
  let buffer = '';
  const decoder = new TextDecoder();
  const handle = (line: string): void => {
    if (!line.trim()) return;
    let m: { status?: unknown; digest?: unknown; total?: unknown; completed?: unknown; error?: unknown };
    try {
      m = JSON.parse(line) as typeof m;
    } catch {
      return;
    }
    if (typeof m.error === 'string') throw new PullError('failed', `Ollama could not download ${name}: ${m.error}`);
    const status = typeof m.status === 'string' ? m.status : '';
    if (typeof m.digest === 'string' && typeof m.total === 'number' && m.total > 0) {
      parts.set(m.digest, { done: typeof m.completed === 'number' ? Math.min(m.completed, m.total) : 0, total: m.total });
    }
    let done = 0;
    let total = 0;
    for (const p of parts.values()) {
      done += p.done;
      total += p.total;
    }
    o.progress?.(done, total, status);
    if (status === 'success') ended = true;
  };
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      handle(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
    }
  }
  handle(buffer + decoder.decode());
  if (!ended) throw new PullError('failed', `Ollama stopped before ${name} was complete. Run the same command again to pick up where it stopped.`);
}

function errorText(body: string): string {
  try {
    const e = (JSON.parse(body) as { error?: unknown }).error;
    if (typeof e === 'string') return e;
  } catch {
    // not JSON
  }
  return body.trim();
}
