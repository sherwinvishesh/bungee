// The way the person names is part of the task. Found on 27 December 2026: asked to get from one
// page to another "through the links", a model opened the second page by its address, and a page
// that lists what links to it, each in a new tab. The instructions told it to take the most direct
// way and to reach a site by its address, and said nothing about a way the person had named.

import { describe, expect, it } from 'vitest';
import { onlyFlags, resolveFlags } from '../src/engine/flags';
import { instructionsFor } from '../src/engine/prompt';

const LINE = /When the person says how to do it .* that way is part of the task: do it that way, even where another is shorter\./;

describe('as-asked', () => {
  it('is in the instructions a person’s own Bungee uses, right after the rule it limits', () => {
    const told = instructionsFor(resolveFlags()).split('\n');
    const at = told.findIndex((l) => LINE.test(l));
    expect(at).toBeGreaterThan(0);
    expect(told[at - 1]).toMatch(/^- Take the most direct way an expert would/);
    expect(told[at]).toContain('An address opened with "go" is not a link on a page.');
  });

  it('is left out when the switch is off, and nothing else changes', () => {
    const on = instructionsFor(resolveFlags()).split('\n');
    const off = instructionsFor(resolveFlags(['no-as-asked'])).split('\n');
    expect(off.some((l) => LINE.test(l))).toBe(false);
    expect(on.filter((l) => !LINE.test(l))).toEqual(off);
    expect(instructionsFor(onlyFlags([])).split('\n').some((l) => LINE.test(l))).toBe(false);
  });
});
