// Rates with the honest width around them.

/** The 95% Wilson interval for k of n, as shares from 0 to 1. */
export function wilson(k: number, n: number): [number, number] {
  if (n === 0) return [0, 1];
  const z = 1.959964;
  const p = k / n;
  const mid = p + (z * z) / (2 * n);
  const half = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  const d = 1 + (z * z) / n;
  return [Math.max(0, (mid - half) / d), Math.min(1, (mid + half) / d)];
}

const pc = (x: number): string => `${Math.round(x * 100)}%`;

/** "41 of 60, 68% (56% to 79%)". */
export function withInterval(k: number, n: number): string {
  if (n === 0) return 'none';
  const [lo, hi] = wilson(k, n);
  return `${k} of ${n}, ${pc(k / n)} (${pc(lo)} to ${pc(hi)})`;
}

export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
