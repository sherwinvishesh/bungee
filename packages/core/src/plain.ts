// Text that came from the screen, or from the model, made fit to stand in Bungee's own words.
//
// Bungee's notes to the model are trusted by it, and what the screen shows is not. A name read
// from the screen may be put into a note ("e4 is button "Save", not "Send""), but it must not be
// able to start a line of its own there, or to close the block that marks screen text as such.
// An app's name, a window's title and a button's label are all written by whoever made the app
// or the page.

/** One line, no tag that opens or closes a block of Bungee's, and no longer than `max`. */
export function plain(text: string, max = 80): string {
  const one = text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/<\s*(\/?)\s*(screen|context)\s*>/gi, '<$1 $2>');
  return one.length > max ? `${one.slice(0, max)}…` : one;
}
