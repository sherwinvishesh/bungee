import { execFileSync } from 'node:child_process';

/**
 * Settings of the whole Mac that no run may change. On 23 December 2026 a model pressed the
 * screen reader's shortcut in a test app, the setting stayed on, and every browser run after it
 * was measured on pages the baseline never saw. The runner now looks before and after each run.
 *
 * Read with `defaults`, which changes nothing.
 */
const WATCHED: { domain: string; key: string; says: string }[] = [
  { domain: 'com.apple.universalaccess', key: 'voiceOverOnOffKey', says: 'the screen reader' },
  { domain: 'com.apple.universalaccess', key: 'closeViewZoomedIn', says: 'screen zoom' },
  { domain: 'com.apple.universalaccess', key: 'whiteOnBlack', says: 'inverted colours' },
  { domain: 'com.apple.universalaccess', key: 'grayscale', says: 'grey display' },
  { domain: 'com.apple.universalaccess', key: 'stickyKey', says: 'sticky keys' },
  { domain: 'com.apple.universalaccess', key: 'slowKey', says: 'slow keys' },
  { domain: 'com.apple.universalaccess', key: 'mouseDriver', says: 'mouse keys' },
  { domain: 'com.apple.dock', key: 'autohide', says: 'hiding the Dock' },
];

export type MachineSettings = Record<string, string>;

/** Each watched setting as `defaults` prints it, or "" when it was never set. */
export function machineSettings(): MachineSettings {
  if (process.platform !== 'darwin') return {};
  const out: MachineSettings = {};
  for (const w of WATCHED) {
    try {
      out[w.says] = execFileSync('/usr/bin/defaults', ['read', w.domain, w.key], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim();
    } catch {
      out[w.says] = '';
    }
  }
  return out;
}

const on = (v: string | undefined): boolean => v !== undefined && v !== '' && v !== '0' && v !== 'false';

/** In words, what is different between two readings. Never set and off are the same thing. */
export function settingsChanged(before: MachineSettings, after: MachineSettings): string[] {
  return Object.keys(after)
    .filter((k) => on(before[k]) !== on(after[k]))
    .map((k) => `${k} was switched ${on(after[k]) ? 'on' : 'off'}`);
}

export const screenReaderOn = (s: MachineSettings = machineSettings()): boolean => on(s['the screen reader']);
