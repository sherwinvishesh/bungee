// The same kind of page inside an Electron window, whose contents stay hidden from
// accessibility until something asks the right way. Each has its own seeds, so none is a
// copy of its browser twin.

import type { SceneTemplate } from '../types';
import { WEB_1 } from './web-1';
import { WEB_2 } from './web-2';
import { WEB_3 } from './web-3';
import { WEB_4 } from './web-4';

const TWINS = ['row-buttons', 'toggle-state', 'slow-search', 'date-picker', 'edit-paragraph', 'stock-table', 'other-language', 'tiny-close'];
const all = [...WEB_1, ...WEB_2, ...WEB_3, ...WEB_4];

export const SHELL_1: SceneTemplate[] = TWINS.map((id) => {
  const t = all.find((x) => x.id === id);
  if (!t) throw new Error(`There is no scene called ${id}.`);
  return { ...t, id: `shell-${id}`, world: 'electron', tags: [...t.tags, 'electron', 'tree-empty-until-asked'], make: (seed) => t.make(seed + 500) };
});
