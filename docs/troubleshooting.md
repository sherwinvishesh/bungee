# Troubleshooting

Start with `bungee doctor`. It checks the common causes below and prints a fix for each problem it finds. Add `--json` for a machine-readable answer.

## Bungee does not open, or opens after a long wait

- **"Bungee cannot be opened" / "cannot verify the developer".** The app is signed ad hoc. Control-click it in Finder and choose Open, or click Open Anyway in System Settings › Privacy & Security. See `docs/setup/macos.md`.
- **Nothing for about 30 seconds on the first launch.** macOS checks a new app bundle before starting it. This was measured at 33.7–34.0 s after each new package on the build Mac; later launches took under half a second.
- **"Bungee can’t use its data folder".** Another program made the folder, or made it readable by others. The dialog names the folder. Bungee needs it to be yours with mode `0700`: `chmod 700 "<folder>"`.

## The shortcut does nothing

- Another app may already use the same keys. macOS does not tell an app when another one holds a shortcut, so Bungee cannot detect this. Pick another shortcut in Settings › Behaviour.
- The tray menu and `bungee show` always open the bar.

## Bungee says it cannot see or act

- **"Accessibility is off."** Run `bungee permissions open accessibility`, or press Open settings in Bungee. The first press shows the system's own request; its button opens the pane. Turn on Bungee there.
- **Bungee is on in the Accessibility list, but Bungee still says Off.** Bungee isn't notarized, so macOS knows each build by a hash of its signature. After an update or a rebuild, the switch in the list still belongs to the old copy and means nothing to the new one. Turning it off and on does not help. Press Reset under Permissions in Bungee's Settings (or the same button in the set-up guide). It removes only Bungee's own old entry with the system's `tccutil reset`, then the system asks again and you turn Bungee on. By hand: select Bungee in the list, press the minus button, then press Open settings in Bungee and turn the new entry on.
- **Two windows at once when asking for a permission.** Fixed: Bungee now shows the system's request the first time and opens the pane only on later presses.
- **It works from names only and misses things drawn in a picture.** Screen Recording is off, or Settings › What leaves › Screenshots is set to Never. Small local models also cannot click from a picture alone; a larger or cloud model can.
- **"The screen is locked."** Bungee refuses every action while the screen is locked, so typed keys can never reach the lock screen. Unlock it and ask again.
- **A step "needs the real pointer".** Dragging, double-clicking, and controls that appear only under the pointer can't be used from the background. Bungee tries another way first. If it offers Drive mode, click the offer to run the same task again with the real pointer.
- **A shortcut "needs Drive mode".** An app in the background often ignores key presses, and its document commands (Undo, Select All) are greyed out until it is in front. Switch to Drive mode for that task, or bring the app forward.
- **Everything happens twice, or a click is followed by a search.** Two Bungees are running, the installed app and a development build. The installed app now closes a development build when it starts. To check, look for both "Bungee" and "Bungee Dev" in Activity Monitor.

## Presses land beside what Bungee aimed at

In a full-screen browser, or in a window with a menu open that hangs outside it, a press on a place in a map, a game or a drawing landed too far to the left and too low. That was a fault in `bungee-irci` 0.0.5 and earlier: the picture Bungee took of the window was smaller than it assumed. Update with `npx bungee-irci@latest install`, then turn Accessibility and Screen Recording on again.

The same versions could take no picture at all of a full-screen window when the app had a second full-screen window on another desktop. The task then ended with a line like "Bungee cannot provide a picture of this window". The update fixes that too.

## "The app has stopped responding to key presses"

A task ended saying that the browser, or another app, no longer took Find, Page Down or a switch to it, and that a Bungee window was in the way. The app was working. Bungee had asked a question, its bar took the keyboard for your answer, and the bar still had the keyboard when the answer started the next task, so every key Bungee pressed for you went nowhere. That was a fault in `bungee-irci` 0.0.5 and earlier. Update with `npx bungee-irci@latest install`, then turn Accessibility and Screen Recording on again. From 0.0.6 the bar gives the keyboard back the moment you send a request or an answer, and keeps it during a task only while you are typing in it.

On an older version, press Esc once after answering: that folds the bar away and gives the keyboard back to the app.

## The model

- **"No model yet."** Choose one in Settings › Model or the set-up guide.
- **Local model not found.** Bungee looks for Ollama on 127.0.0.1:11434 and LM Studio on 127.0.0.1:1234. Start the server, then run `bungee models list`. Pull a small vision model with `ollama pull qwen3-vl:2b-instruct`.
- **A small local model fills in one field per turn, or asks for help.** That is the limit of a 2-billion-parameter model. A larger local model (4B or 8B) or a cloud model does better; see the Benchmark section of the README.
- **"…answered, but there is no model server at the address Bungee was given (error 404)."** The server is there and the address is not one of its own. Check the address in Settings › Model. For LM Studio and most other OpenAI-style servers it ends in `/v1`, as in `http://127.0.0.1:1234/v1`. A model that is missing gives a different message, which names the model.
- **"Anthropic refused the request", in the first second of every task.** The words after it name `maxItems`, `temperature`, "too many optional parameters" or `thinking.type.disabled`. That was a fault in `bungee-irci` 0.0.5 and earlier: Bungee's requests held parts that Claude's current models refuse, so no Claude model could be used at all. Update with `npx bungee-irci@latest install`, then turn Accessibility and Screen Recording on again. From 0.0.6 a model that refuses a part of a request gets the request again without that part.
- **"The key was refused."** The provider rejected it. Bungee does not retry with a rejected key. Paste a new one in Settings › Model or with `bungee key <provider>`.
- **"Stopped because this task reached its cost limit".** The task hit the spending limit per task in Settings › Behaviour. Raise it or split the task.
- `bungee model test` checks that the current model can see, follows the action format, and how fast it answers.

## Approvals

- **The approval button does not respond at once.** It arms a moment after it appears, so a click meant for something else cannot approve. Clicks from before it appeared are dropped.
- **An approved action was cancelled.** Bungee looks again after your yes. If the target, the fields in the window or the dialog text changed while you decided, it cancels rather than act on something you did not see.
- **The terminal or another agent cannot approve.** This is on purpose. Only your own key press or click in Bungee's approval window counts.

- **I pressed Y and nothing was allowed.** A Y counts only on its own: wait a moment after the last key you typed, press Y once, and don't press another key for half a second. The prompt says so when it ignores one.
- **I said yes and it kept asking.** A spoken yes doesn't approve a step, because a video or someone else in the room could say it. Press Y. A spoken no works.

## Coding agents

- **The agent does not see Bungee.** Start a new session in it: agents read their list of tools at the start. `bungee connect` shows whether it is connected.
- **It says Bungee is not installed.** Run `npx bungee-irci`. An agent opens Bungee when it needs it, but can't install it.
- **It says there is no model.** That is about `do_task`, which uses Bungee's own model. Ask the agent to do the job itself with `begin` and `act`: that needs none.
- **It stopped working after Node was changed or removed.** Run `npx bungee-irci connect <agent>` again; that brings the command up to date.
- **Settings says Bungee's own command is missing.** Run `npx bungee-irci connect` once. It leaves the command in Bungee's folder, where agents find it.
- **Claude Code can't be Bungee's brain.** It is signed in with a Claude plan, and Anthropic doesn't let other apps run on one. Save an Anthropic API key in Settings › Model, or ask in Claude Code instead: that works on a plan.
- **Codex or Antigravity says you hit a limit.** That is your limit there. Wait for it, or choose another brain in Settings › Model.
- **"The settings file is not plain JSON"** (Antigravity). The file has comments or a mistake in it, so Bungee left it alone. Add the lines it shows by hand.

## Snap back

- **"This can't be undone".** Sending, paying, publishing and deleting for good cannot be reversed. Bungee says so before it happens.
- **"You changed this after Bungee did".** Snap back leaves your own later changes alone and says which steps it skipped.
- **A window Bungee opened was left open.** Snap back closes only windows with nothing typed into them. Close it yourself after saving what you need.
- **A file was not put back.** It changed after Bungee touched it, or its copy in the vault was trimmed (7 days or 2 GB by default, adjustable in Settings › Files).

## Push-to-talk

- **Nothing happens when holding the talk key.** The speech model is not downloaded (Settings › Voice), or macOS has not allowed the microphone for Bungee (System Settings › Privacy & Security › Microphone).
- **The download stopped.** It resumes where it left off; each file is checked against its checksum.

## The command line

| Exit code | Meaning |
|---|---|
| 0 | Done |
| 1 | Could not finish |
| 2 | Wrong usage |
| 3 | Bungee is not running |
| 4 | Stopped or refused |
| 5 | Needs you: a question, a limit, or a result it could not confirm |

- With `--json`, every answer is one line of JSON on standard output, errors included: `{"error":"usage","message":"…"}` for wrong usage, with exit code 2 as before. `--version` and `--help` answer in JSON too. Without `--json`, errors go to standard error in plain words.
- **"Bungee is not running" while it is.** The CLI talks to the app through a socket in the data folder. `bungee --dev` talks to Bungee Dev instead. `BUNGEE_HOME` must be the same for both, if set.
- **`npx bungee-irci` says it can't reach github.com, or that a download stopped.** Nothing was installed. Check the connection and run it again. Behind a company proxy, download the zip and `bungee-release.json` from the release page into a folder and run `npx bungee-irci install --release <that folder>`.
- **`npx bungee-irci` says the release list is not the one it was published with.** npx is using an older copy of the launcher. Run `npx bungee-irci@latest`.
- **`npx: command not found`.** npx comes with Node.js. Install Node.js 22 or later from nodejs.org.
- **It says there is no build for macOS on x64.** Bungee is built for Apple silicon (M1 and later) only.
- **"does not match its checksum … Refused".** The download was changed or damaged on the way. Nothing was installed. Try again, or check the release.

## Reporting a problem

Include the output of `bungee doctor --json` (it holds no keys and no screen content), your macOS version and what you asked Bungee to do. For security problems, see `SECURITY.md`.
