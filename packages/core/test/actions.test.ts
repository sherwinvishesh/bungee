import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { ActionStreamParser, INSTRUCTIONS, REPLY_SCHEMA, replySchema, describeAction, normaliseRef, parseReply, readGoal, readThought, repairJsonText, validateAction, type ModelAction } from '../src/index';

const actionsOf = (text: string, truncated = false) => {
  const r = parseReply(text, truncated);
  return { actions: r.items.filter((i) => i.ok).map((i) => (i as { action: ModelAction }).action), bad: r.items.filter((i) => !i.ok), problem: r.problem };
};

describe('validateAction', () => {
  it('accepts the plain format', () => {
    expect(validateAction({ do: 'click', ref: 'e12' })).toMatchObject({ ok: true, action: { do: 'click', ref: 'e12' } });
    expect(validateAction({ do: 'fill', ref: 'e3', text: 'Ada' })).toMatchObject({ ok: true, action: { do: 'fill', ref: 'e3', text: 'Ada' } });
    expect(validateAction({ do: 'check', ref: 'e7', on: true })).toMatchObject({ ok: true, action: { do: 'check', ref: 'e7', on: true } });
    expect(validateAction({ do: 'done', summary: 'ok', evidence: ['e9'] })).toMatchObject({ ok: true, action: { do: 'done', evidence: ['e9'] } });
  });

  it('reads the usual slips of small models', () => {
    expect(validateAction({ action: 'press', element: '[e12]' })).toMatchObject({ ok: true, action: { do: 'click', ref: 'e12' } });
    expect(validateAction({ action: 'set_value', id: 12, value: 'x' })).toMatchObject({ ok: true, action: { do: 'fill', ref: 'e12', text: 'x' } });
    expect(validateAction({ do: 'toggle', ref: '@e4', checked: 'true' })).toMatchObject({ ok: true, action: { do: 'check', ref: 'e4', on: true } });
    expect(validateAction({ do: 'Press Key', key: 'Enter' })).toMatchObject({ ok: true, action: { do: 'key', keys: 'enter' } });
    expect(validateAction({ do: 'finish', message: 'all done' })).toMatchObject({ ok: true, action: { do: 'done', summary: 'all done' } });
    expect(validateAction({ do: 'launch', application: 'TextEdit' })).toMatchObject({ ok: true, action: { do: 'open', app: 'TextEdit' } });
  });

  it('reads set as a number for a slider, and as a fill when it carries words', () => {
    expect(validateAction({ do: 'set', ref: 'e15', value: 150 })).toEqual({ ok: true, action: { do: 'set', ref: 'e15', value: 150 }, repaired: [] });
    expect(validateAction({ do: 'set', ref: 'e15', value: '72.5' })).toMatchObject({ ok: true, action: { do: 'set', ref: 'e15', value: 72.5 } });
    expect(validateAction({ do: 'seek', ref: 'e15', to: 90 })).toMatchObject({ ok: true, action: { do: 'set', ref: 'e15', value: 90 } });
    expect(validateAction({ do: 'set', ref: 'e3', value: 'Ada' })).toMatchObject({ ok: true, action: { do: 'fill', ref: 'e3', text: 'Ada' } });
    expect(validateAction({ do: 'set', value: 3 }).ok).toBe(false);
    expect(validateAction({ do: 'set', ref: 'e1' }).ok).toBe(false);
  });

  it('reads a drag: two different references, and an edge when given', () => {
    expect(validateAction({ do: 'drag', ref: 'e3', to: 'e9' })).toMatchObject({ ok: true, action: { do: 'drag', ref: 'e3', to: 'e9' } });
    expect(validateAction({ do: 'drag_and_drop', ref: '[e3]', onto: 'e9', edge: 'Top' })).toMatchObject({ ok: true, action: { do: 'drag', ref: 'e3', to: 'e9', edge: 'top' } });
    expect(validateAction({ do: 'drag', ref: 'e3' })).toMatchObject({ ok: false });
    expect(validateAction({ do: 'drag', ref: 'e3', to: 'e3' })).toMatchObject({ ok: false });
    expect(validateAction({ do: 'drag', ref: 'e3', to: 'e9', edge: 'middle' })).toMatchObject({ ok: false });
    expect(describeAction({ do: 'drag', ref: 'e3', to: 'e9' })).toBe('drag e3 onto e9');
    expect(describeAction({ do: 'drag', ref: 'e3', to: 'e9', edge: 'top' })).toBe('drag e3 to the top edge of e9');
  });

  it('refuses what it cannot be sure of', () => {
    expect(validateAction({ do: 'click' }).ok).toBe(false);
    expect(validateAction({ do: 'click', x: 10, y: 20 }).ok).toBe(false); // a point must carry a name
    expect(validateAction({ do: 'click', ref: 'the blue button' }).ok).toBe(false);
    expect(validateAction({ do: 'fill', ref: 'e1' }).ok).toBe(false);
    expect(validateAction({ do: 'check', ref: 'e1', on: 'maybe' }).ok).toBe(false);
    expect(validateAction({ do: 'teleport' }).ok).toBe(false);
    expect(validateAction('click e1').ok).toBe(false);
    expect(validateAction(null).ok).toBe(false);
    expect(validateAction([{ do: 'click', ref: 'e1' }]).ok).toBe(false);
  });

  it('keeps the model risk flag and maps unknown flags to "other"', () => {
    expect(validateAction({ do: 'click', ref: 'e1', risk: 'send' })).toMatchObject({ ok: true, action: { risk: 'send' } });
    expect(validateAction({ do: 'click', ref: 'e1', risk: 'scary' })).toMatchObject({ ok: true, action: { risk: 'other' } });
    expect(validateAction({ do: 'click', ref: 'e1', risk: null })).toMatchObject({ ok: true, action: { do: 'click', ref: 'e1' } });
  });

  it('bounds numbers', () => {
    expect(validateAction({ do: 'wait', ms: 999999 })).toMatchObject({ ok: true, action: { ms: 10000 } });
    expect(validateAction({ do: 'scroll', direction: 'down', amount: 500 })).toMatchObject({ ok: true, action: { amount: 50 } });
  });

  it('normalises references', () => {
    expect(['e12', 'E12', '[e12]', '@e12', '12', ' e12 ', '(e12)'].map(normaliseRef)).toEqual(Array(7).fill('e12'));
    expect(['e', 'ex', 'button', '', 'e1e2'].map(normaliseRef)).toEqual(Array(5).fill(undefined));
  });
});

describe('parsing whole replies', () => {
  it('reads the requested shape', () => {
    const r = actionsOf('{"actions":[{"do":"click","ref":"e1"},{"do":"fill","ref":"e2","text":"hi"}]}');
    expect(r.actions).toEqual([
      { do: 'click', ref: 'e1' },
      { do: 'fill', ref: 'e2', text: 'hi' },
    ]);
    expect(r.problem).toBeNull();
  });

  it('reads a bare array, a single object and one object per line', () => {
    expect(actionsOf('[{"do":"click","ref":"e1"}]').actions).toHaveLength(1);
    expect(actionsOf('{"do":"click","ref":"e1"}').actions).toHaveLength(1);
    expect(actionsOf('{"do":"click","ref":"e1"}\n{"do":"key","keys":"enter"}').actions).toHaveLength(2);
  });

  it('ignores prose, code fences and think blocks', () => {
    const text = 'Sure! Here is my plan.\n<think>I should click {e1} first, then [maybe] e2</think>\n```json\n{"actions": [{"do": "click", "ref": "e1"}]}\n```\nLet me know {if} that helps.';
    const r = actionsOf(text);
    expect(r.actions).toEqual([{ do: 'click', ref: 'e1' }]);
    expect(r.bad).toHaveLength(0);
  });

  it('repairs trailing commas and Python literals, outside strings only', () => {
    const r = actionsOf('{"actions":[{"do":"check","ref":"e3","on":True,},{"do":"fill","ref":"e4","text":"True, False,]"},]}');
    expect(r.actions).toEqual([
      { do: 'check', ref: 'e3', on: true },
      { do: 'fill', ref: 'e4', text: 'True, False,]' },
    ]);
    expect(repairJsonText('{"a":"x,}"}')).toBe('{"a":"x,}"}');
  });

  it('keeps braces and quotes inside strings intact', () => {
    const r = actionsOf('{"actions":[{"do":"type","text":"if (a) { b(\\"}\\") }"}]}');
    expect(r.actions).toEqual([{ do: 'type', text: 'if (a) { b("}") }' }]);
  });

  it('never runs a truncated last action', () => {
    const r = actionsOf('{"actions":[{"do":"click","ref":"e1"},{"do":"fill","ref":"e2","text":"Hel', true);
    expect(r.actions).toEqual([{ do: 'click', ref: 'e1' }]);
    expect(r.problem).toMatch(/cut off/);
  });

  it('reports bad items with the error the repair turn needs', () => {
    const r = actionsOf('{"actions":[{"do":"click","ref":"e1"},{"do":"click"}]}');
    expect(r.actions).toHaveLength(1);
    expect(r.bad[0]).toMatchObject({ ok: false, error: expect.stringMatching(/ref/) });
  });

  it('says when there is nothing to run', () => {
    expect(actionsOf('I clicked the button for you.').problem).toMatch(/no JSON/);
    expect(actionsOf('{"thought":"hmm"}').bad).toHaveLength(1);
    expect(actionsOf('').problem).toMatch(/no JSON/);
  });

  it('ignores anything after the action list has closed', () => {
    const r = actionsOf('{"actions":[{"do":"click","ref":"e1"}]} and then {"do":"key","keys":"cmd+q"}');
    expect(r.actions).toEqual([{ do: 'click', ref: 'e1' }]);
  });

  it('does not treat a nested "actions" key as the list', () => {
    const r = actionsOf('{"actions":[{"do":"done","summary":"ok","evidence":["e1","e2"]}]}');
    expect(r.actions).toEqual([{ do: 'done', summary: 'ok', evidence: ['e1', 'e2'] }]);
  });
});

describe('streaming', () => {
  it('hands over each action as soon as its closing brace arrives', () => {
    const p = new ActionStreamParser();
    expect(p.push('{"actions":[{"do":"click",')).toEqual([]);
    const first = p.push('"ref":"e1"},{"do":"fill"');
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ ok: true, action: { do: 'click', ref: 'e1' } });
    const second = p.push(',"ref":"e2","text":"x"}]}');
    expect(second).toHaveLength(1);
    expect(p.end().problem).toBeNull();
  });

  it('handles a think tag split across chunks', () => {
    const p = new ActionStreamParser();
    const out = [...p.push('<thi'), ...p.push('nk>{"do":"key","keys":"x"}</th'), ...p.push('ink>{"do":"click","ref":"e5"}')];
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ ok: true, action: { do: 'click', ref: 'e5' } });
  });

  it('gives the same result however the text is split', () => {
    const text = 'Plan:\n<think>a { b</think>{"actions":[{"do":"click","ref":"e1","name":"Save \\"now\\""},{"do":"fill","ref":"e2","text":"a,b]}"},{"do":"done","summary":"ok"}]}';
    const whole = parseReply(text).items;
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: text.length - 1 }), { maxLength: 12 }), (cuts) => {
        const points = [...new Set(cuts)].sort((a, b) => a - b);
        const p = new ActionStreamParser();
        const items = [];
        let last = 0;
        for (const c of [...points, text.length]) {
          items.push(...p.push(text.slice(last, c)));
          last = c;
        }
        items.push(...p.end().items);
        expect(items).toEqual(whole);
      }),
      { numRuns: 300 },
    );
  });

  it('never throws on arbitrary text', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300 }), (s) => {
        parseReply(s);
        parseReply(s, true);
      }),
      { numRuns: 500 },
    );
  });
});

describe('reply schema', () => {
  it('is flat so local grammar decoders can follow it', () => {
    expect(JSON.stringify(REPLY_SCHEMA)).not.toMatch(/oneOf|anyOf|allOf|\$ref/);
    // Dragging is offered only while its switch is on, and then with the edge it can take.
    expect(REPLY_SCHEMA.properties.actions.items.properties.do.enum).not.toContain('drag');
    const withDrag = replySchema({ drag: true }).properties.actions.items;
    expect(withDrag.properties.do.enum).toContain('drag');
    expect(Object.keys(withDrag.properties)).toContain('edge');
    expect(replySchema({})).toBe(REPLY_SCHEMA);
  });

  it('allows every field the instructions offer, so constrained decoding never rules one out', () => {
    // Field names quoted in the instructions' action list, e.g. "double":true.
    const offered = new Set([...INSTRUCTIONS.matchAll(/"([a-z]+)":/g)].map((m) => m[1]!));
    offered.delete('actions');
    // The plan and the goal the model writes before its actions sit beside them, not in an action.
    offered.delete('thought');
    offered.delete('goal');
    expect(Object.keys(REPLY_SCHEMA.properties)).toEqual(expect.arrayContaining(['thought', 'goal']));
    const allowed = Object.keys(REPLY_SCHEMA.properties.actions.items.properties);
    expect([...offered].filter((f) => !allowed.includes(f))).toEqual([]);
    expect(offered.size).toBeGreaterThan(10);
  });
});

describe('the plan before the actions', () => {
  it('reads actions after a thought that holds braces, brackets and quotes', () => {
    const reply = '{"thought":"Chrome is in front. Open {a new tab} [then] type \\"youtube.com\\".","actions":[{"do":"key","keys":"cmd+t"},{"do":"type","text":"youtube.com"},{"do":"key","keys":"enter"}]}';
    const out = parseReply(reply);
    expect(out.problem).toBeNull();
    expect(out.items.map((i) => (i.ok ? i.action.do : 'bad'))).toEqual(['key', 'type', 'key']);
    expect(readThought(reply)).toBe('Chrome is in front. Open {a new tab} [then] type "youtube.com".');
  });

  it('gives the thought only once its string is complete, and null when there is none', () => {
    expect(readThought('{"thought":"Open Chr')).toBeNull();
    expect(readThought('{"actions":[]}')).toBeNull();
    expect(readThought('{"thought":"  ","actions":[]}')).toBeNull();
  });

  it('reads the goal the model sets on its first turn, and still reads its actions', () => {
    const reply = '{"thought":"Open Calculator, then work out 27 x 4.","goal":"Calculator\'s display shows 108.","actions":[{"do":"open","app":"Calculator"}]}';
    expect(readGoal(reply)).toBe("Calculator's display shows 108.");
    expect(readThought(reply)).toBe('Open Calculator, then work out 27 x 4.');
    expect(parseReply(reply).items.map((i) => (i.ok ? i.action.do : 'bad'))).toEqual(['open']);
    expect(readGoal('{"thought":"x","actions":[]}')).toBeNull();
  });
});
