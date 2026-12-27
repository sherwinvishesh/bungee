// A message that holds a command to paste: the command is found and set apart, the rest stays words.

import { describe, expect, it } from 'vitest';
import { CLAUDE_PLAN } from '../../../packages/agents/src/kinds';
import { isCommand, linesOf } from '../src/renderer/shared/words';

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
