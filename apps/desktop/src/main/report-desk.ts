// The "Report a bad run" window's memory: one task, written up, and the exact text on show.
// What is saved is that text and nothing else, so nobody saves something they have not seen.

import { badRunText, saveReport, withNote } from '@bungee/core';
import type { TaskReport } from '../shared/engine-protocol';
import type { ReportView } from '../shared/ipc';

export class ReportDesk {
  private held: TaskReport | null = null;
  private text = '';
  private taking: Promise<boolean> | null = null;

  /** `build` writes up the newest task, or answers null when there has not been one. */
  constructor(private readonly build: () => Promise<TaskReport | null>) {}

  /** Takes the newest task. True when that is another one than the task on show. */
  take(): Promise<boolean> {
    this.taking ??= this.build()
      .then((next) => {
        if (next?.task === this.held?.task) return false;
        this.held = next;
        this.text = '';
        return true;
      })
      .finally(() => {
        this.taking = null;
      });
    return this.taking;
  }

  /** The report with this note in it, as it would be saved. Null before the first task. */
  async show(note: string): Promise<ReportView | null> {
    if (!this.held) await this.take();
    if (!this.held) return null;
    const r = withNote(this.held.report, note);
    this.text = badRunText(r);
    return { request: r.request, status: r.status, text: this.text, steps: r.steps.length, screens: r.screens.length };
  }

  /** Writes the text last shown, and nothing newer. Returns where it went. */
  save(folder: string): string {
    if (!this.text) throw new Error('There is nothing to save yet.');
    return saveReport(folder, this.text);
  }

  clear(): void {
    this.held = null;
    this.text = '';
  }
}
