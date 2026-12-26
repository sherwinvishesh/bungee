# Architecture

This file explains how Bungee is put together: which processes there are, what each owns, and how a request becomes clicks and key presses. The decisions behind it are in `docs/adr/`.

## The processes

```
 You ─ shortcut, bar, voice ─┐
                             ▼
 ┌──────────── Electron main process ─────────────┐        ┌───────────────┐
 │ windows: bar, overlay, approval, settings,     │◀──────▶│ bungee CLI    │
 │ onboarding, Playground                         │ control│ bungee mcp    │
 │ tray, shortcut, settings, API keys             │ channel│ (no approving)│
 │ the only place a "yes" can come from           │        └───────────────┘
 └──────────────────────┬─────────────────────────┘
                        │ messages (checked on both sides)
 ┌──────────────────────▼──────── engine (utility process) ──────────────┐
 │ Engine: look → resolve target → gate → ask → journal → act → check    │
 │ model provider (one brain)   journal + vault (snap back)   speech     │
 │ network guard (tests)        file tools (approved folders only)       │
 └──────────────────────┬──────────────────────────────────┬─────────────┘
                        │ JSON lines over stdio            │ HTTPS, or 127.0.0.1 for local
 ┌──────────────────────▼─────────┐               ┌────────▼──────────────┐
 │ desktop helper (Swift on macOS,│               │ the model you chose   │
 │ Go elsewhere): controls, input,│               │ (Ollama, LM Studio,   │
 │ pictures, listen-only taps     │               │ OpenAI, Anthropic …)  │
 └────────────────────────────────┘               └───────────────────────┘
```

- **Main process** (`apps/desktop/src/main/`). It draws Bungee's windows and owns the tray, the global shortcut, settings and keys. It also hosts the control channel. Approvals are answered here and only here: the approval window checks that the click or key press was a trusted event in its own frame, after the arming delay, with the window focused (`validate.ts`), and `shared/answer.ts` decides when a Y counts.
- **Engine** (`apps/desktop/src/engine/engine-main.ts`, logic in `packages/core`). It runs in an Electron utility process, so a slow model or a hung accessibility call cannot freeze the windows. It owns the model provider, the desktop helper, the journal, the vault, the file tools and push-to-talk speech. If it dies, the person is told, the next request starts it again, and the journal on disk lets snap back carry on.
- **Desktop helper** (`apps/desktop/native/macos/`, driven by `packages/driver/src/helper/`). This is a small Swift program that speaks JSON lines over stdio. It reads the accessibility tree, presses and sets values through accessibility, posts tagged keyboard and mouse events, takes screenshots of a window with ScreenCaptureKit (never Bungee's own windows), and listens for the person's real input with a listen-only event tap. Every call has a time limit. See ADR 0001. The helper for Windows and Linux (`apps/desktop/native/helper/`) is a Go program that speaks the same messages and keeps the same rules. It is built, and has never been run on a Windows or Linux computer: see ADR 0009 and ADR 0010.
- **Command line and MCP** (`packages/cli`, `packages/mcp`). Both talk to the running app through the control channel. On macOS and Linux that is a Unix socket in the private app-data folder (`0700`); on Windows it is a named pipe. Each connection must present a random token kept in that folder. There is no TCP port. The channel has no approve call, and it refuses one even if a handler is added.
- **Coding agents** (`packages/core/src/engine/led.ts`, `apps/desktop/src/engine/jobs.ts`, `packages/agents`). An agent can take the model's place for one task: the engine's turns go to it through the MCP tools `begin` and `act`, and its replies are read as the model's. The person starts such a job from the agent, or from Bungee, which then starts the agent itself. Either way it is the same loop, gate, journal and checks. See ADR 0011.

## One task, step by step

1. **Match an instant command first** (`packages/core/src/instant/`). Phrases such as "scroll down", "new tab" or "click Save" run fixed steps with no model call. Quoted text is always literal.
2. **Look.** The engine asks the driver for the accessibility tree of the front window (or the named app in background mode). It sends a screenshot only when the element list is too thin and the model can see (`engine/sight.ts`). Password fields are painted black. Excluded apps, private windows, system prompts and Bungee's own windows are never shown.
3. **Ask the model** (`packages/providers`). There is one model per task and no judge model. The reply streams in; complete actions are taken from the stream as they arrive (`actions/stream-parser.ts`). A cut-off last line is never run.
4. **Resolve the target** (`engine/targeting.ts`). The model names a control by its reference and label. A guessed point is snapped to the element with that label. Two controls with the same name mean Bungee asks which one.
5. **Gate** (`gate/gate.ts`). The safety rules live here, in code: never, always ask, risk rules (labels in 18 languages), the model's own flag (it can only raise caution), then the approval level. See `SECURITY.md`.
6. **Ask the person** when the gate says so. The approval window shows the action, the target, the app and a small picture of the target. When the person says yes, Bungee looks again and cancels if anything they were judging has changed (`engine/recheck.ts`).
7. **Journal, then act** (`engine/journal.ts`). Every changing step is written to the journal before it runs, with the state before and how to reverse it. Then the driver acts: through accessibility first, then input aimed at the app, and the shared pointer only in Drive mode.
8. **Wait and check.** The engine waits for the screen to settle, then reads it again. A step that changed nothing is reported to the model and not blindly repeated. The same action on the same target three times stops the task with a question. "Done" counts only after a check.

## Snap back

Snap back (`engine/snapback.ts`, `engine/undo-plan.ts`) reverses a task from the journal, newest step first. It reads each reversal back. It stops at the first failure and says which steps remain. It leaves alone anything the person changed after Bungee did. Steps that cannot be reversed (send, pay, publish, a delete for good) are marked as such when they happen. File changes keep a copy of a replaced file in the vault (`files/vault.ts`) inside the app-data folder. The journal is a file (`journal/journal.jsonl` in the app-data folder) written ahead of each action, so a crash mid-task still leaves enough to snap back.

## Stopping

Esc twice within 400 ms, the Stop button, the tray and `bungee stop` all end in the same call (`Engine.stop`). It aborts the model stream, drops queued actions, releases held keys and buttons, and clears the overlay. The helper's event tap only listens; it never swallows a key. Bungee's own events carry a tag, so the tap can tell them from the person's. In Drive mode the person's own mouse or keyboard pauses Bungee at once. See ADR 0004.

## Packages

| Folder | What it holds |
|---|---|
| `packages/core` | Engine, gate, journal, snap back, instant commands, action format and parser, file tools, vault, control channel, doctor checks, network guard |
| `packages/driver` | The `DesktopDriver` contract, `FakeDesktop` and its scenes (for tests), the helper client, coordinate conversion |
| `packages/providers` | Model adapters: OpenAI (Responses), OpenAI-compatible servers, Anthropic, Gemini, Ollama; capability probe; the scripted model for tests |
| `packages/speech` | Push-to-talk: the speech model catalogue, download with checksum, the recognizer, and snapping a phrase to an instant command |
| `packages/cli` | The `bungee` command and the installer in `bungee-irci` (find, put together from parts, check, install, open, uninstall) |
| `packages/agents` | The coding agents a person has: finding them, connecting them, and giving them a job |
| `packages/mcp` | `bungee mcp`: Bungee's tools for a coding agent over stdio, through the same gate |
| `packages/bench` | The benchmark task set and runner |
| `apps/desktop` | The Electron app: main process, engine process, preload scripts, windows, the Playground, the Swift helper, and the Go helper for Windows and Linux |
| `npm/bungee-irci` | The published package's template and README |
| `scripts/` | Build, packaging, release list, checks, notices, clean-room check |

## Data on disk

Everything lives in the app-data folder: `~/Library/Application Support/Bungee` on macOS, `%APPDATA%\Bungee` on Windows, `~/.config/Bungee` on Linux. The folder is `0700` and its files are `0600`. It holds settings, the control-channel token, the journal, the vault and the speech model. API keys are in `keys.env` in that folder, a plain file only this user can read, unless the person chooses the Keychain in Settings (Electron's `safeStorage`). `BUNGEE_HOME` points the CLI and the app at another folder, which the tests use.

## Tests

- `npx vitest run`: the fast suite. It covers the whole engine on `FakeDesktop` with a scripted model, the gate, snap back, providers against fake servers, the CLI and the launcher.
- `npm run test:live`: real model providers, skipped when there is no key or no local server.
- `npm run test:ui`: the real Electron windows through Playwright.
- `npm run test:e2e`: the packaged Bungee Dev app on the real desktop, driven through the control channel, acting only in the Playground.
- `node scripts/gauntlet.mjs`: the Gauntlet, 129 tasks on the real screen, judged by code (`packages/bench/gauntlet/`). It drives Bungee Dev's own driver through a socket that only development builds have.
- `bungee selftest`: ten of the Gauntlet's web pages, shipped in the app, run with the person's own model.
- `npm run test:soak`, `npm run bench`, `node scripts/check-release.mjs`, `npm run clean-room`: long checks, run before a release.
