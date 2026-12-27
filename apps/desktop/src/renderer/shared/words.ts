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

/** Puts a message into an element. One line is plain text, as before. */
export function showWords(el: HTMLElement, text: string): void {
  const lines = linesOf(text);
  if (lines.length < 2) {
    el.textContent = text;
    return;
  }
  el.replaceChildren(
    ...lines.map((l) => {
      const piece = document.createElement(l.command ? 'code' : 'span');
      piece.className = l.command ? 'words-command' : 'words-line';
      piece.textContent = l.text;
      return piece;
    }),
  );
}
