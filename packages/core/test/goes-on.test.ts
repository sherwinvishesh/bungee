// A question is for what only the person knows. On the owner's Mac a model stopped three times in
// one job to ask whether to go on, whether to keep following links, and whether where it had got
// to would do. The instructions said when to ask; they did not say what is never worth asking.

import { describe, expect, it } from 'vitest';
import { onlyFlags, resolveFlags } from '../src/engine/flags';
import { instructionsFor } from '../src/engine/prompt';

const LINE = /^- A question stops the task and makes the person wait\. Never ask whether to go on, whether to take another way, or whether what you reached will do/;

describe('goes-on', () => {
  it('is in the instructions a person’s own Bungee uses, right after the rule on when to ask', () => {
    const told = instructionsFor(resolveFlags()).split('\n');
    const at = told.findIndex((l) => LINE.test(l));
    expect(at).toBeGreaterThan(0);
    expect(told[at - 1]).toMatch(/ask only for details about the person or a choice with real consequences\.$/);
    expect(told[at]).toContain('finding another way to the same end is your work, not a question for the person.');
  });

  it('leaves the rules that do ask as they were', () => {
    const told = instructionsFor(resolveFlags());
    expect(told).toContain('when two or more things on the screen fit the request equally, ask which one');
    expect(told).toContain('ask which one before changing anything. Never pick one yourself.');
  });

  it('is left out when the switch is off, and nothing else changes', () => {
    const on = instructionsFor(resolveFlags()).split('\n');
    const off = instructionsFor(resolveFlags(['no-goes-on'])).split('\n');
    expect(off.some((l) => LINE.test(l))).toBe(false);
    expect(on.filter((l) => !LINE.test(l))).toEqual(off);
    expect(instructionsFor(onlyFlags([])).split('\n').some((l) => LINE.test(l))).toBe(false);
  });
});
