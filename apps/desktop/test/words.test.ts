// A message that holds a command to paste: the command is found and set apart, the rest stays words.

import { describe, expect, it } from 'vitest';
import { CLAUDE_PLAN } from '../../../packages/agents/src/kinds';
import { isCommand, linesOf } from '../src/renderer/shared/words';
import { KINDS, otherWay } from '../src/shared/models';

describe('words with a command to paste', () => {
  it('knows a command from a sentence', () => {
    expect(isCommand('npx bungee-irci connect claude-code')).toBe(true);
    expect(isCommand('  bungee permissions open accessibility')).toBe(true);
    expect(isCommand('Paste this into Terminal, then ask Claude Code.')).toBe(false);
    expect(isCommand('npx')).toBe(false);
    expect(isCommand('Bungee is ready.')).toBe(false);
  });

  it('leaves a message of one line as it is', () => {
    expect(linesOf('The key was refused.')).toEqual([{ text: 'The key was refused.', command: false }]);
  });

  it('what is said about a Claude plan: that it cannot work, the one command that does, and the other way', () => {
    const lines = linesOf(CLAUDE_PLAN);
    expect(lines.map((l) => l.command)).toEqual([false, false, true, false]);
    expect(lines[0]!.text).toMatch(/does not let other apps run on a plan, so it cannot do the thinking for Bungee/);
    expect(lines[2]!.text).toBe('npx bungee-irci connect claude-code');
    expect(lines[3]!.text).toMatch(/Anthropic API key in Settings › Model/);
  });
});

describe('a coding agent, the other way round', () => {
  it('gives every agent the command that lets it use Bungee, and no other kind of model one', () => {
    for (const k of KINDS) {
      const o = otherWay(k.kind);
      if (!k.agent) {
        expect(o, k.kind).toBeNull();
        continue;
      }
      expect(o!.command, k.kind).toBe(`npx bungee-irci connect ${k.kind}`);
      expect(isCommand(o!.command)).toBe(true);
      expect(o!.words).toContain(`ask ${k.label} to use Bungee`);
      expect(o!.words).toMatch(/Paste this into Terminal/);
    }
    expect(KINDS.filter((k) => k.agent).map((k) => k.kind).sort()).toEqual(['antigravity', 'claude-code', 'codex']);
  });

  it('says, for Claude Code, that a Claude plan cannot do the thinking, before it says what does work', () => {
    const o = otherWay('claude-code')!;
    expect(o.words).toMatch(/^On a Claude plan this cannot work: Anthropic does not let other apps run on a plan\./);
    expect(o.words.indexOf('cannot work')).toBeLessThan(o.words.indexOf('other way round'));
  });
});
