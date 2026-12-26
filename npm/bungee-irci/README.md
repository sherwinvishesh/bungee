# bungee-irci

The command line for [Bungee](#what-bungee-is), an open-source desktop agent
that can snap back what it did. Today there is a download for macOS 14 or later
on Apple silicon only. The Windows app builds only: it has not been run on a
Windows computer, so no release has it yet. There is no Linux build.

This package is a small launcher. It has no dependencies, runs nothing when it
is installed and never downloads anything without asking you first.

```sh
npx bungee-irci            # open Bungee, or offer to install it
npm install -g bungee-irci # then: bungee
```

## What it does

- `bungee` opens Bungee. If it is not installed, it offers to download this
  system's build, shows its size and where it comes from, and asks before
  downloading. The download is checked against the release's SHA-256 list and
  refused if it does not match. It is installed for you only, without admin
  rights: `~/Applications` on macOS, `%LOCALAPPDATA%\Programs\Bungee` on
  Windows, `~/.local/share/bungee` on Linux. Bungee then opens as a normal app,
  so the system's permissions belong to Bungee and not to your terminal.
- It downloads from the GitHub release this version of the package was
  published with. `bungee install --release <address or folder>` installs from
  another release or a build you made (`bungee install --from-source` shows how).
- `bungee uninstall [--data]` removes the app, and with `--data` its settings,
  journal and downloaded speech model.
- `bungee doctor` checks this computer, permissions, models and speech, and
  says how to fix what is missing.
- `bungee connect claude-code`, `codex` or `antigravity` lets that coding agent
  use your apps through Bungee, with its own model and no key in Bungee.
  `bungee disconnect <agent>` undoes it.
- `bungee run "<task>"`, `bungee stop`, `bungee snap-back`, `bungee mcp` and
  more talk to a running Bungee. `bungee --help` lists them all.

Approvals are never given from the command line. Bungee asks you in its own
window.

## The first time

1. Run `npx bungee-irci` and say yes to the download (about 125 MB).
2. Bungee opens and walks you through setup: a model (a cloud key, or a model
   on this computer through Ollama), then the permissions.
3. Turn on **Accessibility** for Bungee when macOS asks. Screen Recording is
   optional. If Bungee is already on in that list but still asks, the switch
   belongs to an older copy: press **Reset** under Settings › Permissions, then
   turn it on again.
4. An API key is saved in `keys.env`, a plain file in Bungee's own data folder
   that only your account can read (mode 600). A lock in Settings keeps it in
   the macOS Keychain instead; with the lock on, macOS may ask whether Bungee
   may use "Bungee Safe Storage".

## What Bungee is

Bungee reads the screen (the accessibility tree, and pictures when you allow
it), then clicks and types for you, with a local model or a cloud model you
choose. Every step is written to a journal so "snap back" can put things back.

Bungee is an independent project and is not affiliated with OpenAI, Anthropic
or Google.

Apache-2.0 licence.
