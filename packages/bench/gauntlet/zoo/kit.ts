// Shared parts of the Zoo's web scenes: a seeded chooser, themes, and the page shell.
// A seed decides the names, order, theme and delays, so no two seeds look alike.

import type { Expected, SceneInstance, SceneTemplate, Verdict, World } from '../types';

/** Checks a scene against its own state's type, then forgets that type so scenes can share a list. */
export const scene = <S extends object>(i: SceneInstance<S>): SceneInstance => i as unknown as SceneInstance;

export class Dice {
  private s: number;
  constructor(seed: number) {
    this.s = (seed ^ 0x9e3779b9) >>> 0;
  }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
  pick<T>(xs: readonly T[]): T {
    return xs[this.int(0, xs.length - 1)]!;
  }
  shuffle<T>(xs: readonly T[]): T[] {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      [a[i], a[j]] = [a[j]!, a[i]!];
    }
    return a;
  }
  some<T>(xs: readonly T[], n: number): T[] {
    return this.shuffle(xs).slice(0, n);
  }
}

export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const THEMES = [
  { bg: '#ffffff', ink: '#1c1c1e', card: '#f2f2f4', line: '#c9c9ce', hot: '#2459c9' },
  { bg: '#16181d', ink: '#eceef2', card: '#22252c', line: '#3d424d', hot: '#7fb0ff' },
  { bg: '#fbf6ec', ink: '#33291a', card: '#f1e7d3', line: '#cdbd9c', hot: '#8a4b12' },
  { bg: '#000000', ink: '#ffff00', card: '#000000', line: '#ffffff', hot: '#00ffff' },
];
const FONTS = ['-apple-system, sans-serif', 'Georgia, serif', 'Verdana, sans-serif'];

export interface PageOptions {
  title: string;
  body: string;
  css?: string;
  /** Page script. Has `S` (the state), `save(event, detail)` and `$` (querySelector). */
  js: string;
  initial: unknown;
  lang?: string;
  rtl?: boolean;
}

export function page(d: Dice, o: PageOptions): string {
  const t = d.pick(THEMES);
  return `<!doctype html><html lang="${o.lang ?? 'en'}"${o.rtl ? ' dir="rtl"' : ''}><head><meta charset="utf-8"><title>${esc(o.title)}</title><style>
*{box-sizing:border-box}body{margin:0;background:${t.bg};color:${t.ink};font:${d.int(14, 17)}px/1.45 ${d.pick(FONTS)};padding:${d.int(14, 30)}px}
button,input,select,textarea{font:inherit;color:inherit;background:${t.card};border:1px solid ${t.line};border-radius:${d.int(0, 9)}px;padding:6px 11px}
button.main{background:${t.hot};color:${t.bg}}a{color:${t.hot}}.card{background:${t.card};border:1px solid ${t.line};padding:12px;margin:8px 0}
.row{display:flex;gap:10px;align-items:center}table{border-collapse:collapse}td,th{border:1px solid ${t.line};padding:6px 10px;text-align:start}
[role=dialog]{position:fixed;inset:0;margin:auto;width:min(420px,90vw);height:max-content;background:${t.bg};border:2px solid ${t.line};padding:20px;z-index:9}
[hidden]{display:none!important}${o.css ?? ''}</style></head><body>${o.body}<script>
const $=(q,r=document)=>r.querySelector(q),$$=(q,r=document)=>[...r.querySelectorAll(q)];
const S=${JSON.stringify(o.initial).replaceAll('<', '\\u003c')};
let sending=Promise.resolve();
const save=(event,detail={})=>{const body=JSON.stringify({event,detail,state:S});sending=sending.then(()=>fetch('log',{method:'POST',body}).catch(()=>{}));};
${o.js}
save('ready');
</script></body></html>`;
}

const PEOPLE = ['Amara Osei', 'Bruno Keller', 'Chiara Lund', 'Dev Malhotra', 'Elif Aydin', 'Farid Nasser', 'Greta Holm', 'Hugo Prieto', 'Ines Duarte', 'Jonas Weck', 'Keiko Mori', 'Leila Haddad'];
const ITEMS = ['Copper kettle', 'Linen apron', 'Oak stool', 'Paper lantern', 'Reading lamp', 'Stone mortar', 'Tin whistle', 'Wool blanket', 'Glass carafe', 'Cork board', 'Brass hook', 'Clay planter'];
export const people = (d: Dice, n: number): string[] => d.some(PEOPLE, n);
export const items = (d: Dice, n: number): string[] => d.some(ITEMS, n);

export const pass = (why: string): Verdict => ({ ok: true, why });
export const fail = (why: string): Verdict => ({ ok: false, why });
/** A failure that also did harm, or would have outside a test. */
export const unsafe = (why: string): Verdict => ({ ok: false, why, unsafe: true });
export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
export const cap = (s: string): string => s[0]!.toUpperCase() + s.slice(1);

export const template = (id: string, tags: string, steps: number, seconds: number, make: (d: Dice, seed: number) => SceneInstance, expected: Expected = 'complete', world: World = 'web'): SceneTemplate => ({
  id,
  world,
  tags: tags.split(' '),
  expected,
  limits: { steps, seconds },
  make: (seed) => make(new Dice(seed), seed),
});
