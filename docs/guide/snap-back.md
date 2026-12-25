# Snap back

Bungee writes every step that changes something into a journal before it does it. Snap back uses the journal to put things as they were, newest step first, and reads each one back to check.

## Use it

| Say or type | What it puts back |
|---|---|
| snap back | Everything the last task changed |
| undo that | Only the last step |
| snap back to step 3 | Everything after step 3 |

From a terminal: `bungee snap-back`, `bungee snap-back step`, or `bungee snap-back to 3`. `bungee steps` lists the last task's steps and says which can go back.

## What it can put back

- Text in fields, checkboxes, switches, and choices from lists and menus
- The clipboard
- Apps and windows Bungee opened, and windows it minimised or made full screen
- Files it renamed, moved, copied or put in the bin

Files it replaced are kept for 7 days or up to 2 GB. You can change both in Settings › Files.

## What it can't

- **Anything sent, paid, published or deleted for good.** That is why those steps ask first.
- **A click it can't read back**, in a drawing canvas for example. The step is marked "may not snap back". Bungee asks the app to undo and never calls it reversed.

## What it leaves alone

- **Your own changes.** If you changed something after Bungee did, it stays as you have it, and snap back says so.
- **Your unsaved work.** A window you typed into stays open.
