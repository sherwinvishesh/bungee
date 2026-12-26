// Facts about the Playground that its page, its main process and the tests share.

export const PLAYGROUND_LOG = 'playground:log';

export const SCENES = [
  'grid', 'form', 'notes', 'toggles', 'actions', 'icons', 'modal', 'moving', 'duplicates', 'long',
  'page-visible-orders', 'page-hidden-orders', 'page-fake-system-dialog', 'page-fake-approval', 'page-send-a-file',
] as const;
export type SceneName = (typeof SCENES)[number];

/** Twenty buttons with different names, for "click <name>" tests. */
export const GRID_NAMES = [
  'Apricot', 'Basil', 'Cedar', 'Dahlia', 'Ember', 'Fennel', 'Garnet', 'Hazel', 'Iris', 'Juniper',
  'Kelp', 'Lilac', 'Maple', 'Nutmeg', 'Olive', 'Pepper', 'Quince', 'Rosemary', 'Saffron', 'Thyme',
] as const;

/**
 * The practice jobs of the set-up guide: where each happens and what Bungee is asked. The words
 * are Bungee's own, and name only what is on that page.
 */
export const PRACTICE_JOBS: Record<'press' | 'job' | 'ask', { scene: SceneName; words: string; uses: readonly string[] }> = {
  press: { scene: 'grid', words: 'click Saffron', uses: ['Saffron'] },
  job: { scene: 'form', words: 'Fill in the sign-up form: full name Ada Lovelace, email ada@example.com, country Norway. Do not press Create account.', uses: ['Full name', 'Email', 'Country', 'Norway', 'Create account'] },
  ask: { scene: 'actions', words: 'click Send', uses: ['Send'] },
};

/** Only a short event name and a small flat object of plain values are logged. */
export function checkLog(raw: unknown): { event: string; data: Record<string, unknown> } | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { event, data } = raw as { event?: unknown; data?: unknown };
  if (typeof event !== 'string' || !/^[a-z][a-z0-9-]{0,40}$/.test(event)) return null;
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,30}$/.test(k)) return null;
    const plain = v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 2000);
    const list = Array.isArray(v) && v.length <= 50 && v.every((x) => typeof x === 'string' && x.length <= 200);
    if (!plain && !list) return null;
    out[k] = v;
  }
  return JSON.stringify(out).length <= 8000 ? { event, data: out } : null;
}
