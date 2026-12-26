# ADR 0007: File tools, the bin and the vault

- Status: Accepted
- Date: 18 December 2026
- Scope: `packages/core/src/files`, the `trash`/`untrash` helper calls, and the Files section of Settings

## Context

People ask Bungee to tidy folders: rename these, move those, make a copy, get rid of the old drafts. Clicking through Finder or Explorer to do this is slow and fragile, and the result is hard to snap back, because a click in a file manager says little about what happened to the files. Bungee therefore needs file tools that are reliable and reversible, and that work only inside folders the person has approved.

## Decision

Bungee has five file tools: **list, rename, move, copy and move to the bin**. They are not general file access.

- **Only inside approved folders.** The person approves folders in Settings, through the system's own folder picker. The whole disk and the whole home folder can't be approved. Each path is resolved to its real location, and the item must sit strictly inside an approved folder. `..`, relative paths, and links that lead out are all refused. With no approved folders, the tools are off.
- **No delete for good.** Nothing Bungee does removes a file outright. "Delete" means move to the system bin: the macOS Trash through the helper (`FileManager.trashItem`), or the freedesktop.org Trash on Linux. Windows has no bin support yet, so moving to the bin is refused there (ADR 0009 says why).
- **No command line.** There is no shell tool in this version. A shell can do anything, and nothing it does can be checked or reversed step by step.
- **Replacing is rare and kept.** A move or copy that would land on an existing file is refused unless the person asked for that. When they did, the gate asks first, and the file being replaced is copied to the vault before anything changes.
- **Every change is journaled before it happens**, with a fingerprint of what Bungee expects to find afterwards (size and SHA-256 for a file; a hash of the sorted listing for a folder). Snap back compares against that fingerprint. If something is not as Bungee left it, snap back reports a conflict and leaves it alone. It never overwrites the person's later work.
- **The vault** lives in Bungee's app data. The folder is `0700` and each copy is `0600`. Copies are trimmed by age and total size, by default 7 days and 2 GB, and both limits are adjustable in Settings. One file bigger than a quarter of the total is not kept, so the step that would replace it is refused.
- **Moving to the bin always asks**, at every approval level except Free run. Replacing a file asks too.

## Consequences

- A whole tidy-up can be undone, and each step reads its result back.
- Some requests can't be done with these tools: deleting for good, changing permissions, editing file contents, running scripts. Bungee says so instead of reaching for a click path or a shell.
- If the person empties the bin, or a vault copy ages out, snap back of that step fails, and says so plainly.
- Moving to the bin from another drive is refused on Linux, because the home Trash can only take items from the home drive.
