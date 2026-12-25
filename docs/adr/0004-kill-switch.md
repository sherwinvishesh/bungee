# ADR 0004: The kill switch and telling the person's input from Bungee's

- Status: Accepted. Measured in unit tests and on FakeDesktop; the real Esc timing has not been measured, because it needs a person's own key presses.
- Date: 20 December 2026
- Scope: how Bungee hears Esc pressed twice from any app, how it knows which input is the person's, and what a stop does

## Context

Bungee needs one stop that works from any app: Esc twice, the Stop button, the tray and `bungee stop` must all abort the model, drop queued actions, release held keys and buttons, clear the overlay, and say what was done. The listener must not swallow Esc in other apps. In Drive mode, Bungee shares the real pointer and keyboard, so the person's own input must pause it at once. Bungee also posts input itself, so it has to tell its own events from the person's. The budget is under 100 ms from the second Esc to all input stopped.

## Options considered

1. **A global shortcut for Esc** (Electron `globalShortcut`). Rejected: it takes Esc away from every other app while registered, which breaks dialogs and editors.
2. **An active event tap** that can change or drop events. Rejected: Bungee never needs to change the person's input, and a tap that can drop events can freeze the keyboard if it stalls.
3. **A listen-only event tap in the desktop helper**, with Bungee's own events tagged. Chosen.

## Decision

- The macOS helper creates a `CGEvent` tap at the session level, appended at the tail, with the **listen-only** option (`Listen.swift`). It sees key downs, mouse buttons, pointer moves and scrolls, and passes every event on unchanged. It runs on its own thread, and re-enables itself if macOS turns it off for a timeout.
- Every event Bungee posts carries a fixed tag in `eventSourceUserData` (`Input.swift`). The tap ignores tagged events, so only the person's input is reported.
- Only key names Bungee reacts to are reported (Esc, Enter, arrows and a few others); every other key is reported as "other". Letters never leave the helper. Pointer moves and scrolls are thinned to one report per 100 ms.
- The tap is on only while something is listening (a task is running). At idle it costs nothing, which was measured as 0.0 % CPU across all of Bungee's processes.
- The engine (`Engine.onUserInput`) stops when two Esc presses arrive within 400 ms (`DOUBLE_ESCAPE_MS`). In Drive mode, any other input from the person pauses the task at once, unless Bungee is waiting for the person's answer. Background mode does not pause, because it never uses the shared pointer.
- Every way of stopping ends in `Engine.stop`. It bumps the task's generation, so late model replies are dropped. It aborts the model stream, drops queued actions, releases every key and button the driver may hold, and reports what was and was not done.
- Bungee's own windows are not a way around this. The bar has its own Stop, and Esc twice in Bungee's window works even when the helper is not listening.

## Measurements

| Check | Result |
|---|---|
| Stop while the model is thinking (unit test, scripted model that never answers) | Stopped well inside 250 ms, model aborted, input released (`engine.test.ts`) |
| Two Esc presses 500 ms apart do not stop; the third, 200 ms later, does | Passed (`engine.test.ts`) |
| Drive mode pauses on a pointer move with no step taken; Background mode does not | Passed (`engine.test.ts`) |
| Stop part-way through a streamed batch: nothing runs after the stop | Passed (`engine.test.ts`) |
| Model stream ended after the abort, live | OpenAI 9.0 ms; Ollama 1.0, 1.8 and 3.9 ms (ADR 0006) |
| Bungee's own input is not taken for the person's, on this Mac | Drive-mode instant commands (click, select all, type, undo, redo) ran to the end without pausing in the end-to-end run on the real desktop |
| Idle cost of the listener | 0.0 % CPU over a 10 s window, all 7 processes |
| **Second real Esc to all input stopped, on this Mac** | **Not yet measured.** It needs a person's own key presses |

## Consequences

- The listener needs Accessibility (or Input Monitoring) permission. Without it, Esc twice works only while Bungee's own window has focus, and `bungee doctor` and the engine's capability notes say so.
- Another program that posts untagged input would look like the person to Bungee. That can only pause or stop Bungee, never approve anything, because approvals come only from a trusted click or key press in the approval window, which has to be in front.
- Windows (a low-level keyboard hook that only listens, with a tag in `dwExtraInfo`) and X11 (XInput2 raw events) follow the same design. Both are built. The Windows one has never been run (ADR 0009); the X11 one has been run on an X server in memory, where it told a person's Esc from Bungee's own keys (ADR 0010). Wayland has no general way to listen to global input, so there the tray and `bungee stop` are the ways to stop.
