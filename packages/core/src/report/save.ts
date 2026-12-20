import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const two = (n: number): string => String(n).padStart(2, '0');

/**
 * Writes a report into the folder the person picked, readable by them only. It never writes over
 * a file that is already there. Returns where it went.
 */
export function saveReport(folder: string, text: string, when = new Date()): string {
  const stamp = `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}-${two(when.getHours())}${two(when.getMinutes())}`;
  for (let n = 1; ; n++) {
    const path = join(folder, `bungee-report-${stamp}${n === 1 ? '' : `-${n}`}.json`);
    try {
      writeFileSync(path, text, { flag: 'wx', mode: 0o600 });
      return path;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || n >= 99) throw e;
    }
  }
}
