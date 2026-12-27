// Words Bungee shows that hold a command to paste into a terminal. A command on a line of its
// own is set apart as one piece that a single click selects whole, so it can be copied without
// dragging over it. Everything goes in as text: nothing here is ever read as markup.

/** A line that is a command for the terminal. */
export const isCommand = (line: string): boolean => /^(npx|bungee) \S/.test(line.trim());

/** The lines of a message, each marked as a command or as plain words. */
export function linesOf(text: string): { text: string; command: boolean }[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => ({ text: l, command: isCommand(l) }));
}

/**
 * Copies what an element says. The pages may not use the clipboard on their own, so the text is
 * selected and the copy is the one a person's own Copy would make; the selection stays, so that
 * where even this is refused, the next press of the copy keys does it.
 */
export function copyFrom(el: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel) return false;
  const range = document.createRange();
  range.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(range);
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  }
}

/** A command to paste into a terminal: the command, which one click selects whole, and a button that copies it. */
export function commandBox(command: string): HTMLElement {
  const box = document.createElement('div');
  box.className = 'words-box';
  const code = document.createElement('code');
  code.className = 'words-command';
  code.textContent = command;
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'btn words-copy';
  copy.textContent = 'Copy';
  copy.setAttribute('aria-label', `Copy the command ${command}`);
  let back = 0;
  copy.addEventListener('click', () => {
    const mac = /Mac/.test(navigator.userAgent);
    copy.textContent = copyFrom(code) ? 'Copied' : `Press ${mac ? '⌘' : 'Ctrl+'}C`;
    window.clearTimeout(back);
    back = window.setTimeout(() => (copy.textContent = 'Copy'), 2000);
  });
  box.append(code, copy);
  return box;
}

/** Puts a message into an element. One line is plain text, as before. */
export function showWords(el: HTMLElement, text: string): void {
  const lines = linesOf(text);
  if (lines.length < 2) {
    el.textContent = text;
    return;
  }
  el.replaceChildren(
    ...lines.map((l) => {
      if (l.command) return commandBox(l.text);
      const piece = document.createElement('span');
      piece.className = 'words-line';
      piece.textContent = l.text;
      return piece;
    }),
  );
}
