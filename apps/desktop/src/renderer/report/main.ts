// Report a bad run: the note, the exact text of the file, and Save.

import type { ReportSaved, ReportView } from '../../shared/ipc';

interface Bridge {
  show(note: string): Promise<ReportView | null>;
  save(): Promise<ReportSaved>;
}
const bridge = (window as unknown as { bungee: Bridge }).bungee;

const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const note = el<HTMLTextAreaElement>('note');
const save = el<HTMLButtonElement>('save');
const msg = el('msg');

const ENDED: Record<string, string> = {
  done: 'Bungee said it was done',
  'done-unconfirmed': 'Bungee thought it was done',
  failed: 'Bungee could not do it',
  stopped: 'Stopped before the end',
  'needs-person': 'Bungee needed you',
  limit: 'Bungee ran out of steps, time or money',
  previewed: 'A preview only',
};
const some = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

function tell(text: string, tone: '' | 'good' | 'bad' = ''): void {
  msg.textContent = text;
  msg.className = `msg ${tone}`.trim();
}

function empty(title?: string, text?: string): void {
  if (title) el('empty-title').textContent = title;
  if (text) el('empty-text').textContent = text;
  el('report').hidden = true;
  el('empty').hidden = false;
}

let latest = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Asks for the text with the note in it. Save stays off until what is on screen is what would be saved. */
async function refresh(): Promise<void> {
  const mine = ++latest;
  save.disabled = true;
  try {
    const v = await bridge.show(note.value);
    if (mine !== latest) return;
    if (!v) return empty();
    el('request').textContent = v.request;
    el('facts').textContent = [ENDED[v.status] ?? 'It never finished', some(v.steps, 'step'), some(v.screens, 'screen')].join(' · ');
    el('text').textContent = v.text;
    el('report').hidden = false;
    save.disabled = false;
  } catch {
    if (mine === latest) empty('The report could not be made', 'Bungee’s engine did not answer. Close this window, wait a moment and open it again.');
  }
}

note.addEventListener('input', () => {
  save.disabled = true;
  latest++;
  tell('');
  clearTimeout(timer);
  timer = setTimeout(() => void refresh(), 350);
});

save.addEventListener('click', () => {
  save.disabled = true;
  note.readOnly = true;
  tell('');
  void bridge
    .save()
    .then((r) => {
      if ('path' in r) tell(`Saved as ${r.path}`, 'good');
      else if ('problem' in r) tell(r.problem, 'bad');
    })
    .catch(() => tell('It could not be saved. Try again.', 'bad'))
    .finally(() => {
      note.readOnly = false;
      save.disabled = false;
    });
});

if (/Mac/.test(navigator.userAgent)) document.body.classList.add('mac');
void refresh();
