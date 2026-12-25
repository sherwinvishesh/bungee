# ADR 0001: The macOS desktop layer

- Status: Accepted
- Date: 18 December 2026
- Scope: how Bungee reads and acts on the Mac desktop, behind the `DesktopDriver` interface

## Context

The engine sees the desktop only through `DesktopDriver` (`packages/driver/src/types.ts`). On macOS, something has to read the accessibility (AX) tree, post input, capture the screen and listen for the kill switch. Three options were compared:

1. **agent-desktop** (npm 1.4.1, Apache-2.0): a Rust CLI and library with prebuilt binaries.
2. **An own Swift helper**: a small binary started by the engine, speaking JSON lines over stdio.
3. **FFI from Node** (koffi 3.5.1) straight into the AX and CoreGraphics C APIs.

What mattered: whose name macOS puts on the permission prompts, whether grants survive rebuilds, snapshot speed, background input without undocumented calls, and how much of the code we control.

## What was checked

| Question | Finding | How |
|---|---|---|
| Permission attribution | The helper runs as a child of the signed Bungee Dev app, so macOS attributes Accessibility and Screen Recording to **Bungee Dev**, not to the terminal. Both were granted to "Bungee Dev" in System Settings | `bungee permissions` reports granted |
| Grants survive rebuilds | **Yes.** All three grants (Accessibility, Screen Recording, Input Monitoring) stayed granted after several helper rebuilds (`swiftc`) and `npm run dev` re-stages | `bungee permissions` after each rebuild |
| Snapshot time, TextEdit | 24 ms (one window, small tree) | `bungee look --app TextEdit` |
| Snapshot time, Playground (Electron) | 192 ms on the first, cold snapshot (41 elements). Chromium builds its tree on the first request | `bungee look --app "Bungee Playground"` |
| Act after snapshot | Click by name: engine median 109 ms (101–121, 20 runs). Typing a line into TextEdit through `AXSelectedText`: 106 ms | Timed runs in the Playground and in TextEdit |
| Background keys | Keys posted to an inactive app's process are dropped when it has no key window. The helper now presses the app's own menu item for that shortcut; greyed items are reported as needing Drive mode | TextEdit ⌘Z (dropped), File > New (worked in the background, 227 ms) |
| agent-desktop measured here | **Not timed.** Running its binary from the terminal would attribute Accessibility to the terminal, which Bungee's tests avoid. Its released binary was installed from npm with install scripts off and run only for `--help` and `list-displays` | A scratch folder outside the project |

## Decision

**An own Swift helper** (`apps/desktop/native/macos/Sources/`, about 1,800 lines), built with `swiftc` by `scripts/build-helper.mjs`, started by the engine and spoken to over stdio.

Why:

- **Attribution and grants are right.** Prompts name Bungee, and grants stay through rebuilds.
- **Public APIs only.** agent-desktop, Peekaboo and cua reach background clicks through undocumented calls (author-reported in their docs). Bungee does not, so a macOS update cannot silently break it. The cost is that some background actions are not possible; Bungee says so and asks for Drive mode instead of pretending.
- **Our own receipts.** Every action returns how it was delivered (`accessibility`, `event-to-app`, `event-global`, `system`, `none`) and a reason when it was not. The engine and the safety gate depend on those exact shapes.
- **Fast enough.** The numbers above are inside the snapshot budget (150 ms median) except Electron's first, cold snapshot.
- **FFI was not chosen.** koffi into AX from the engine's utility process would put a native crash in the engine's process. A separate helper can crash and be restarted without losing the task journal.

agent-desktop stays a good reference for refs tied to a snapshot and for honest delivery results (credited in `CREDITS.md`). No code from it is used.

## Consequences

- Windows and Linux need their own helpers, with the same JSON contract. They are described in ADR 0009 and ADR 0010.
- The helper must be built with Xcode's command-line tools; `scripts/build-helper.mjs` does it during setup.
- Measurement still owed: a snapshot median over many runs on Finder and a throwaway Chrome profile, and Electron's warm snapshot time.

## Versions

macOS 26.3 (Darwin 25.3.0), Apple M2 Pro. Apple Swift 6.2.4 from the installed command-line tools. agent-desktop 1.4.1 and koffi 3.5.1 were the versions on npm on 17 December 2026.
