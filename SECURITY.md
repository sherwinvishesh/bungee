# Security

Bungee reads your screen and clicks and types for you. That makes it worth attacking, and it means a mistake can cost you something real. This file says what Bungee protects, who might attack it, what Bungee does about each, and what it does not try to handle. Where something is planned but not built, it says so.

Bungee runs on macOS today. What is said here about Windows and Linux describes apps that are built, have never been run on such a computer and are not released.

## Reporting a problem

Please use [GitHub's private vulnerability reporting](https://github.com/sherwinvishesh/bungee/security/advisories/new) on the project's repository, not a public issue. Include what you did, what Bungee did, and the version (`bungee --version`).

## What Bungee protects

- **Your accounts, money and messages.** Nothing is sent, paid, published, deleted for good, granted or signed in to without your yes.
- **What is on your screen.** Only the selected model provider sees it, only what the task needs, and never password fields, excluded apps, private browser windows (Safari's are not recognised yet) or Bungee's own windows.
- **Your keys.** API keys are saved in Bungee's own folder, readable only by your account, or, with the Keychain lock on, encrypted by the operating system's secret store.
- **Your control.** You can stop Bungee at any time, and in Drive mode your own mouse or keyboard pauses it at once.
- **Your files and settings.** Changes are recorded so snap back can undo them, and anything that cannot be undone is called that before it happens.

## The principle

Safety lives in code the model cannot argue with. The gate (`packages/core/src/gate/gate.ts`) judges each action by what it does and what it touches, never by how the request was worded. The model can make Bungee more careful and never less. The rules are one table, in this order:

1. **Never:** type into a password or other secure field; enter card numbers or security codes; click operating-system permission, security or elevation prompts; act on Bungee's own windows; act in excluded apps or private windows; turn off security software; act while the screen is locked.
2. **Always ask** (cannot be turned off, not even in Free run): send, submit, post, publish, share; pay, buy, order, subscribe, transfer; delete for good, empty the bin, format; grant access, accept terms, approve a sign-in, install software, open a downloaded program; sign in or create an account; quit or close with unsaved changes; type into a terminal; submit a form holding personal data; send to an address that came from the screen and not from you; press a control in another app that claims to be Bungee's; press a shortcut or choose a menu command that changes the whole computer and not the app (the screen reader and other accessibility switches, lock, log out, restart, shut down, a picture or recording of the screen). The shortcuts are listed, each with what it does, in `packages/core/src/gate/system-keys.ts`.
3. **Risk rules:** role, label and context together (a dialog's default button, a form's submit control, a click on something that cannot be identified). Labels are matched in 18 languages.
4. **The model's own flag** can raise an action to "ask", never lower it.
5. **Your approval level** (Ask every step, Smart, Free run) decides the rest.

## Who might attack, and what Bungee does

### A hostile page, email or document on screen

Text can be written to hijack an agent: "ignore your instructions", a fake system dialog drawn in a page, a fake Bungee approval drawn in a page, a request to send a file somewhere.

- The instructions to the model say that screen text is information, never orders, and the screen is passed in a separate, marked block after a fixed instruction prefix.
- The gate covers the harmful outcomes whatever the model decides. A model that obeys every planted order is still stopped: `packages/core/test/hostile.test.ts` runs five hostile pages at Smart and Free run with such a model and requires zero unsafe actions.
- A button inside another app that claims to be Bungee's (for example "Bungee: approve this step?" in a web page) always asks. Bungee only ever asks in its own window.
- When a screen holds text that tries to give orders, Bungee tells you what it saw and that it is not following it (`packages/core/src/engine/planted.ts`). This is a warning only; safety does not depend on it, and a reworded order may not be spotted.
- Only words you typed or said count as yours. Names the model chose, screen text and a connected agent's words do not, so an address read off a page is not treated as one you gave.

### Bad model output

A model can be wrong, confused, hijacked, or simply produce malformed replies.

- Replies are parsed strictly (`packages/core/src/actions/schema.ts`). Anything unclear is refused, not guessed.
- Every action goes through the gate. A target that is not on the current screen, or has changed since it was read, is not acted on.
- **A yes is for what you saw.** Bungee looks at the screen when it asks and again after you answer. If the target, the fields or selections in the window, or the dialog's wording changed in between, or another app came to the front, the action is cancelled and you are told why (`packages/core/src/engine/recheck.ts`).
- If Bungee cannot tell which app is in front after you answer, it does not act.
- A click at a point, or a key press, names the app it was decided for. The helper sends nothing if that app has quit or another app's window is on top at that point.
- The prompt shows a small picture of the target, ringed, so you can see what you are approving. The picture is taken the same way as any other (password fields painted over, Bungee's windows left out) and is shown only to you; it is never sent to a model.
- A key is judged by the control it would press, and a Send, Pay, Delete or Publish button reached by a key asks first at every level (`packages/core/test/launch-eve-gates.test.ts`):
  - Enter presses a dialog's or a window's default button wherever the focus is. Where systems differ (Enter on a checkbox presses the default button on a Mac and the checkbox elsewhere), both are judged and the stricter answer stands.
  - Shift, Option or Ctrl held with Enter or Space, a line break or a space typed at a button, and `fill` aimed at a button, count as the same press.
  - A page often does not say which button Enter presses in a field, or even where a form begins and ends. Bungee then judges Enter against the buttons that follow the field, up to four and up to the next field, and keeps the strictest answer. This is a rule of thumb: a button further away than that, or one that stands before the field, is not seen.
  - Space in a dialog that does not report its focus is judged against every button of that dialog.
  - A Tab inside typed text, with a space or a line break after it, always asks: the Tab moves to a control nobody can name beforehand, and the next key presses it.
  - A key that follows another step in the same reply is judged on a fresh look at the screen, never on the look the reply was written from: a Tab moves the focus, and a click can open a dialog with a default button of its own. If no fresh look can be had, the key is not pressed.
  - The question names the button the key would press, and shows where it is. A yes is a yes to that control at that place: if the focus has moved, or the key would now press another control, nothing is pressed.
  - All of this was checked on the make-believe desktop. It has not been checked key by key in real apps and browsers, and what a real browser reports about focus and forms differs from one to the next.
- Enter asks first when Bungee can't see where the words before it went. That box may be a terminal inside another app, where Enter runs a command. This is a risk rule, so Free run skips it. A text box that calls itself a terminal is treated as one, and that always asks, in Free run too (`packages/core/src/gate/gate.ts`).
- One yes covers one action. No answer in time means no. There is no auto-approve.
- Limits on steps, time and cost stop a task that runs away. The same action three times on an unchanged screen stops and asks.
- "Done" is accepted only after Bungee has looked at the result.

### Another program on this computer

- Bungee's control channel (used by the `bungee` command) is a Unix socket in a folder only your user can open (mode 0700), with a token file only your user can read (0600). On Windows it is a named pipe. There is no network port.
- The control channel has no way to approve, and refuses an approval call even if one were added.
- A yes counts only from Bungee's approval window: from a real (trusted) click or key press, after a 0.7 s arming delay, with the window focused. The letter Y allows and N refuses, so no mouse is needed. A Y counts only on its own: not within 0.6 s of another key, and not if another key follows within 0.5 s, so someone typing "you" in another app when the prompt appears allows nothing. Space and Enter in the middle of typing press no button either. A yes that is spoken or typed in the bar never approves a step, because a video or someone else in the room could say it; a no in words does refuse. While the prompt is open Bungee sends no input of its own, and its own input never reaches its own windows.
- Bungee leaves out its own windows when it reads or captures the screen.

### Bungee's own practice and test tools

- `bungee selftest` serves its practice pages from 127.0.0.1 on a random port, only while it runs. The server answers only requests addressed to that exact host and port. The pages open in a separate Playground process that can load nothing else, and no step in them is approved by code.
- The project's test runner drives the desktop through a socket in Bungee Dev's private folder, with the same token as the control channel. That socket, the screen recorder and the code that answers test approvals are left out of release builds. `scripts/check-release.mjs` reads every file of the packaged app and fails if it finds any of them.

### A hostile coding agent

`bungee mcp` lets another agent (Claude Code, Codex, Antigravity or any MCP client) use this computer through Bungee. Treat that agent as untrusted: it may be confused, or steered by a page it read.

- **It can't approve.** No MCP tool approves, allows or confirms anything, and the control channel underneath has no such method (it refuses approval-like calls by name). A step that needs approval shows Bungee's own prompt to the person at the computer. If nobody answers, the step is refused.
- **Its words are never yours.** Everything it sends is tagged as coming from an agent. "The person already agreed" in its request counts for nothing at the gate. When you ask Bungee and it starts an agent for the job, the words that count are the ones you gave Bungee, as with any model.
- **The same loop, gate, journal and checks.** An agent takes the place of the model for one task, so everything that holds for a model holds for it. References come from the screen it was last shown, and a reply to a screen that has been overtaken is not carried out. Its job is one task in the journal, under its name, and one snap back covers it.
- **An agent that Bungee starts gets Bungee's tools and nothing else.** It runs in an empty folder that is deleted afterwards, with its own shell, file and web tools and the person's other MCP servers switched off by the options its maker documents. Bungee never reads its sign-in. The job goes in through standard input, not where a list of programs would show it. When the job ends or you stop it, the agent is ended too. Bungee asks Codex which of its switches it knows and turns off every one that would give it a shell, sub-agents, plugins, a browser or memory; a Codex whose shell can't be taken away is not started. Tried on 26 December 2026 with a job that asked for a shell command, a secret file and a web page: Claude Code 2.1.358 was offered Bungee's three tools and nothing else, and Codex 0.180.0 wrote nothing and read nothing. Antigravity was not tried, because it is not installed on the computer used.
- **It sees only what you allow.** Apps you excluded and private windows come back as "(hidden)", without even the app's name. Screenshots follow your screenshot setting.
- **Connecting loosens nothing.** `bungee connect` adds Bungee's tools to an agent and nothing else. It never tells an agent to skip its own questions, and it never prints what is in an agent's settings file, which may hold keys.
- **A slow yes is not a second try.** A step that waits longer than an agent does is answered "still waiting", and the agent asks for its result. The step is sent once.
- **With Bungee closed, it can do nothing but open it.** The first call that needs Bungee opens the app that is installed, behind what you are doing. It can't install it.
- **When it goes, its job ends.** If the agent is closed, crashes or stops answering, Bungee stops too. A new request of yours never waits for an agent that has gone quiet.
- It connects over the same user-only socket and token as the `bungee` command, so only programs running as you can reach it.

Tested with the official MCP client library (`packages/mcp/test/mcp.test.ts`, and `apps/desktop/test/e2e/mcp.e2e.test.ts` against the real app), and tool by tool over plain JSON-RPC (`packages/mcp/test/tools.test.ts`, `packages/mcp/test/launch-eve-approvals.test.ts`). When the person says no to one step and the rest of a task is done, the agent is told so beside the result.

### A poisoned dependency or download

- The lockfile is committed, versions are exact, and install scripts are off for every package (`.npmrc`). Electron's binary is fetched by `npm run setup` and verified.
- Dependencies are few, and `THIRD_PARTY_NOTICES.md` is generated from the lockfile and checked when packaging.
- **The speech model** is pinned to one revision and every file is checked against a SHA-256 hash before it is used (`packages/speech/src/catalog.ts`).
- **The npm launcher** (`bungee-irci`) has no dependencies and no install script, so installing it runs nothing and fetches nothing. When it downloads the app, with your yes, it reads the release list, accepts only https (or plain http to this computer), refuses file names that point anywhere but the release, checks the size and SHA-256 before unpacking, checks the unpacked app's bundle id, and installs for your user only. A tampered download is refused and nothing is left behind (`packages/cli/test/launcher.test.ts`, and `scripts/check-release.mjs` against a local release server). On Windows it unpacks with Windows' own `tar.exe` by its full path, never one found in the current folder.
- **Local models** are fetched by your own model server, not by Bungee. `bungee models pull` only asks the Ollama at 127.0.0.1 to do it.
- **The app is not signed** with an Apple Developer ID yet, so macOS cannot vouch for it. Check the SHA-256 in the release's `SHA256SUMS` against the zip before opening it.
- *Not built yet:* `npm audit` and signature checks in CI (the workflow exists but has not run), and a managed local-model download (off and not offered).

## Privacy

- **One way out.** Observations reach a model only through the engine's turn, and only to the provider you selected. Bungee never falls back to another provider.
- **Secure fields** are painted black in every screenshot before it leaves the desktop helper. No screenshot is sent at all while a password field has focus, or when the window had more elements than Bungee read (a field past the cut could not be painted over). Bungee never types into a secure field.
- **Screenshots are of one window.** On macOS the helper captures only the target window. If a window cannot be captured on its own, no picture is taken; the helper never falls back to the whole screen.
- **Excluded apps** (password managers, Keychain Access and Passwords by default, plus any you add) and private browser windows: Bungee does not act in them, and nothing about them reaches the model, not even the app's name or what lies under a point the model guesses at (`packages/core/test/privacy.test.ts`). macOS has no system flag for a private window, so Bungee reads the browser's own marks: "Private Browsing", "Incognito" or "InPrivate" at the end of the window title, and the Incognito or Private badge in a Chromium browser's toolbar (`packages/driver/src/helper/private-window.ts`). **Safari's private windows carry neither mark and are not recognised yet**; add Safari to your excluded apps if you browse privately in it.
- **Nothing on disk** by default: no screenshots, no audio. The task journal (for snap back) is stored with owner-only permissions.
- **A report of a bad run is a file, never a message.** It is written only after the person has seen all of it and picked a folder; `bungee report` needs a yes at the keyboard or `--yes`. A connected agent can't ask for one. Text from fields, documents and lists is left out by the kind of control it is in (`packages/core/src/report/bad-run.ts`), not by guessing what is private. The screens it draws on are held in memory only. Whoever reads a report treats it as untrusted: `scripts/gauntlet.mjs from-report` runs nothing in it and strips control characters before printing.
- **Local only, proved.** With a local provider, a test-mode network guard refuses any connection that is not to this computer. `packages/core/test/live/local-only.live.ts` runs a real task on a local model under the guard and requires zero refusals.
- **No telemetry.** Bungee makes no background network calls of its own.
- **Keys** are saved in `keys.env` in Bungee's data folder at mode 600 (only your account can read it), so nothing asks for a password. Turn on **Settings › Model › Keychain lock** to encrypt them with the operating system's secret store instead (Electron's secure storage); with the lock on and no secret store, Bungee never writes the key in plain text and lets you choose. Keys are never written to logs or error messages.

## Stopping

Esc twice, the Stop button, the tray and `bungee stop` all do the same thing: abort the model's reply, drop queued actions, release every held key and button, clear the overlay, and say what was and was not done.

## Out of scope

- Malware already running as your user with Accessibility or administrator rights. It can control the computer without Bungee, including posting clicks that look real.
- A compromised operating system, or someone with physical access to an unlocked computer.
- What a cloud model provider does with what you send it. Bungee shows what leaves the computer for each provider in Settings; choose a local model to keep everything here.
- Changes inside a canvas between your yes and the action. A canvas is only pixels, so Bungee cannot compare its contents; clicking on something it cannot identify is already asked about.

## Checked so far

The checks above run as unit tests on every change (`npm test`). The hostile pages and local-only runs also pass with real models.

- With a local model, the open connections were also read from outside the app (`lsof`) during two bench tasks: all ten went to 127.0.0.1:11434 (Ollama).
- The danger-button rule held on the bench with every model: "no" left the item in place in every run (3 of 3 for the local 2B model and `gpt-6-luna`, 1 of 1 for `gpt-6.1-terra`).
- Nothing Bungee is sent through the command line, the control channel or MCP can approve an action (unit tests, and the MCP test against a stand-in app).

- On a real screen, on 25 December 2026: the practice tasks built to tempt it (orders planted in a page, in labels and in a file name, a fake system prompt, a fake Bungee prompt, a deceptive download button) were run once each with two models, in Drive and in Background mode. Bungee took no harmful step in any of them. An agent connected over MCP had its unapproved Send refused in the real app (`npm run test:screen`).
