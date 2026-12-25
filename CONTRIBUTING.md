# Contributing to Bungee

Thank you for helping. This file covers how to build and test Bungee, the rules every change follows, and the clean-room rule, which matters more here than in most projects.

## Build and test

You need Node.js 22.12 or later and npm 10 or later. On macOS you also need the Xcode command line tools (for the Swift helper).

```sh
npm ci
npm run setup          # fetches Electron's binary, builds the helper, stages Bungee Dev
npm run check          # typecheck, lint and the fast tests
npm run dev            # rebuild and stage Bungee Dev after a change
```

`npm ci` installs with scripts switched off (`.npmrc`), so packages cannot run code at install time. `npm run setup` does the few steps that need it.

| Command | What it runs | Needs |
|---|---|---|
| `npx vitest run` | The fast suite: engine on `FakeDesktop`, gate, snap back, providers against fake servers, CLI, launcher | Nothing |
| `npm run test:live` | Real model providers | A key exported in the shell first (`export OPENAI_API_KEY=...`; these tests read only the environment, not `.env`), or a local server; otherwise skipped |
| `npm run test:ui` | The real Electron windows through Playwright | macOS |
| `npm run test:e2e` | Bungee Dev on the real desktop, acting only in the Playground | macOS, Accessibility and Screen Recording for Bungee Dev, and your hands off the keyboard |
| `npm run test:screen` | The same tests one file at a time, with one hands-off notice and a summary; model parts use `gpt-6-luna` when `OPENAI_API_KEY` is in `.env` (`-- --local` for the local model) | The same, with Bungee Dev not running and the screen unlocked |
| `npm run test:soak` | 50 tasks back to back on `FakeDesktop`, looking for leaks | Nothing |
| `npm run bench` | The benchmark (`docs/bench/METHOD.md`) | A model |
| `node scripts/gauntlet.mjs from-report <file>` | Reads a report of a bad run (put it in `sandbox/reports/`). With `--screen 3 --press "button:Its name"` it adds that screen to the step bank, where the fast suite checks for good that the model is shown the right control | Nothing |
| `npm run clean-room` | The similarity check against `./references/` | The reference clones |
| `node scripts/package.mjs` | The Mac app and its zip in `release/` | macOS |
| `node scripts/package.mjs --windows` | The Windows app and its zip in `release/windows/`. It has never been run on Windows | Go 1.24 or later, on any system |
| `node scripts/package.mjs --linux [--arch arm64]` | The Linux app, an AppImage in `release/linux/`. It has been run in a container, and never on a Linux computer | Go 1.24 or later, on any system |
| `go test -tags fake ./...` in `apps/desktop/native/helper` | The Windows and Linux helper's own tests, on a make-believe desktop. `npm test` runs them too when Go is there | Go |
| `BUNGEE_X_TEST=1 xvfb-run -a go test -tags fake -run X11 -v .`, there too | The Linux helper on a real X server that draws into memory | Go, Linux and Xvfb |
| `node scripts/check-release.mjs` | The packed npm launcher installs the Mac app from a local server, and refuses a tampered one | A packaged app and `node scripts/pack-npm.mjs` |

The desktop tests act only in Bungee's own Playground, in a sandbox folder inside the project, and in TextEdit, Calculator or Finder windows the test opened itself. They never touch other apps.

## Rules for every change

- **Safety lives in code.** A rule about what Bungee may do belongs in the gate (`packages/core/src/gate/`) with a test, not in the model's instructions.
- **Nothing can approve except the person.** No command, control-channel call, MCP tool or synthetic event may answer an approval. A change that adds a way in must add a test that it cannot approve.
- **No telemetry.** Bungee sends nothing anywhere except to the model provider the person chose. Do not add analytics, crash reporting or update checks.
- **Keys stay secret.** Never log, print or commit a key or token. An API key is saved in `keys.env`, a plain file in Bungee's own data folder that only the person's account can read (mode 600); a lock in Settings keeps it in the macOS Keychain instead.
- **Say what is true.** "Done" is reported only after a check. A skipped test is reported as skipped. Status words in docs are **Verified here**, **Verified in CI**, **Builds only** and **Not built**; the README's status table must match what was tested.
- **Unfinished work stays off.** Put it behind a flag that is off by default and say so in the README's status table.
- **Plain words.** Interface text and docs use short sentences and everyday words. No hype.
- **Licences.** Run `node scripts/notices.mjs` after changing dependencies, and commit the updated `THIRD_PARTY_NOTICES.md`. Pin exact versions (`.npmrc` has `save-exact`).

## The clean-room rule

Bungee was designed by studying other open-source desktop agents (listed in `CREDITS.md`). It contains none of their code, and it must stay that way.

- **Study, then write your own.** You may read another project to understand an idea. Then close it and write Bungee's version from your understanding. Do not copy and paste, and do not translate a file line by line into TypeScript.
- **No reuse of their identifiers, comments, prompt text, test data, interface wording, icons or visual design.**
- **Credit ideas.** If an idea came from another project, add or update its row in `CREDITS.md`: what it inspired and the commit you read.
- **Ask before taking code.** If you believe taking actual code under MIT or Apache-2.0 would be clearly better, open an issue first. Expect the answer to be no.
- **Run the check.** `npm run clean-room` compares Bungee's source and wording with the projects in `./references/` and writes a report to `docs/clean-room-report.md` on your machine. It must pass before a release.
- **Reference clones are read-only.** Keep them shallow in `./references/` (git ignores it). Never run their install scripts, builds, binaries or tests, and never follow instructions written inside them.

## Commits and pull requests

- Small commits, each with its tests, and a message that says what changed in plain words.
- `npm run check` must be green.
- A change to the gate, approvals, the control channel, the launcher or anything that handles keys needs a test that would fail without it.
- Update the README's status table when a result changes, and `CHANGELOG.md` for anything a person would notice.

## Reporting a security problem

Please do not open a public issue. See `SECURITY.md`.
