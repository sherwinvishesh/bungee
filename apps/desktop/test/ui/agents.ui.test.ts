// Settings › Coding agents, in the real app: each agent has one button that connects it, and the same
// button takes it out again. The agents are stand-ins in a folder of the test's own, and so is the
// home folder, so no agent's real settings are read or changed.

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeDoor } from '@bungee/core';
import { Bungee, ENABLED, shot, waitFor } from './harness';

const shotFailures: string[] = [];

/** Codex, as far as `codex mcp get`, `add` and `remove` go. What it was given is in a file beside it. */
const CODEX = `#!/bin/sh
kept="$(dirname "$0")/kept"
case "$2" in
  get) [ -f "$kept" ] && echo bungee || exit 1 ;;
  add) shift 2; echo "$@" > "$kept" ;;
  remove) rm -f "$kept" ;;
esac
`;

describe.skipIf(!ENABLED || process.platform === 'win32')('Settings, coding agents', () => {
  let work = '';
  let home = '';
  let bin = '';

  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), 'bungee-ui-agents-'));
    home = join(work, 'home');
    bin = join(work, 'bin');
    mkdirSync(home, { recursive: true });
    mkdirSync(bin);
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ version: 1, onboarded: true }));
    writeFileSync(join(bin, 'codex'), CODEX);
    chmodSync(join(bin, 'codex'), 0o755);
    writeFileSync(join(work, 'command.cjs'), '// the bungee command');
    writeDoor(home, process.execPath, join(work, 'command.cjs'));
  });

  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
    rmSync(`${home} Playground`, { recursive: true, force: true });
    if (shotFailures.length) console.warn(`Screenshots that could not be taken:\n${shotFailures.join('\n')}`);
  });

  it('connects an agent with one press, says so, and takes it out again', async () => {
    const b = await Bungee.launch(home, { args: ['--show-bar'], places: { PATH: `${bin}:/usr/bin:/bin`, HOME: work, SHELL: '/usr/bin/false' } });
    try {
      await b.theme('dark');
      const bar = await b.window('/bar/');
      await bar.click('#pill-main');
      await bar.click('#prefs');
      const st = await b.window('/settings/');
      await st.click('.rail-link[data-for="agents"]');
      await st.waitForSelector('[data-agent="codex"]');
      expect(await st.locator('#agent-list button').count()).toBe(3);
      const codex = st.locator('[data-agent="codex"]');
      expect(await codex.textContent()).toBe('Connect');
      await shot(st, 'settings-agents', shotFailures);
      await codex.click();
      await waitFor('word that it is connected', async () => (await st.textContent('#agents-msg'))?.includes('Codex can now use Bungee'));
      expect(readFileSync(join(bin, 'kept'), 'utf8')).toContain(`${join(home, 'command', 'bungee.cjs')} mcp`);
      await waitFor('the button to turn round', async () => (await codex.textContent()) === 'Disconnect');
      await codex.click();
      await waitFor('word that it is not any more', async () => (await st.textContent('#agents-msg'))?.includes('can no longer use Bungee'));
      expect(existsSync(join(bin, 'kept'))).toBe(false);
    } finally {
      await b.close();
    }
  });

  it('offers the same agents as the brain, and says at once when one can’t be used', async () => {
    const b = await Bungee.launch(home, { args: ['--show-bar'], places: { PATH: `${bin}:/usr/bin:/bin`, HOME: work, SHELL: '/usr/bin/false' } });
    try {
      await b.theme('dark');
      const bar = await b.window('/bar/');
      await bar.click('#pill-main');
      await bar.click('#prefs');
      const st = await b.window('/settings/');
      await st.click('[data-kind="antigravity"]');
      expect(await st.locator('#key-field').isVisible()).toBe(false);
      await st.click('#apply');
      await waitFor('why it can’t be used', async () => /agy, was not found/.test((await st.textContent('#config-msg')) ?? ''));
      await shot(st, 'settings-agent-brain', shotFailures);
    } finally {
      await b.close();
    }
  });
});
