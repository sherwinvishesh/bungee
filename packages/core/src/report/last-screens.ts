import type { Snapshot } from '@bungee/driver';
import { REPORT_SCREENS } from './bad-run';

/**
 * What the last task saw, for "Report a bad run". Held in memory only: it is never written down,
 * a new task clears it, and quitting Bungee loses it.
 */
export class LastScreens {
  private task: string | null = null;
  private list: { at: number; snap: Snapshot }[] = [];
  private lost = 0;

  add(task: string, at: number, snap: Snapshot): void {
    if (task !== this.task) {
      this.task = task;
      this.list = [];
      this.lost = 0;
    }
    this.list.push({ at, snap });
    if (this.list.length > REPORT_SCREENS) {
      this.list.shift();
      this.lost++;
    }
  }

  /** The screens of that task, oldest first, and how many older ones were let go. */
  of(task: string): { screens: readonly { at: number; snap: Snapshot }[]; lost: number } {
    return task === this.task ? { screens: this.list, lost: this.lost } : { screens: [], lost: 0 };
  }
}
