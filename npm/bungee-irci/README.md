<!-- live -->
<p align="center">
  <img src="https://raw.githubusercontent.com/sherwinvishesh/bungee/main/docs/assets/banner.svg" width="100%" alt="Bungee: the desktop agent you can rewind">
</p>

<!-- /live -->
<div align="center">

# bungee-irci

**Intelligent Real-time Computer-use Interface**

One command that installs [Bungee](#what-bungee-is), opens it and talks to it.

[![npm](https://img.shields.io/npm/v/bungee-irci?style=flat-square&label=npm&color=c8f53c&labelColor=121821)](https://www.npmjs.com/package/bungee-irci)
![Dependencies: none](https://img.shields.io/badge/dependencies-0-4fdc9a?style=flat-square&labelColor=121821)
![Install scripts: none](https://img.shields.io/badge/install%20scripts-none-4fdc9a?style=flat-square&labelColor=121821)
![Node 22 or later](https://img.shields.io/badge/node-22%2B-e6ebf0?style=flat-square&labelColor=121821)
![Licence: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-c8f53c?style=flat-square&labelColor=121821)

<!-- live -->
**[Website](https://sherwinvishesh.github.io/bungee/)** ·
**[Docs](https://sherwinvishesh.github.io/bungee/docs/index.html)** ·
**[Every command](https://sherwinvishesh.github.io/bungee/docs/commands.html)** ·
**[Source](https://github.com/sherwinvishesh/bungee)** ·
**[Report a problem](https://github.com/sherwinvishesh/bungee/issues)**

<!-- /live -->
</div>

```sh
npx bungee-irci
```

<!-- early -->
> **This is an early version, ahead of Bungee's first release.** The command is the real one, but there is
> no app to download yet: `npx bungee-irci` says so and changes nothing. Version 0.1.0 brings the app.

<!-- /early -->
## What the name means

**Bungee** is the agent: it does a job in your apps, and snaps it back when you ask. **IRCI** is what
this package gives you.

| | |
|---|---|
| **I**ntelligent | A model you choose works out the steps from one plain sentence |
| **R**eal-time | It acts while you watch, and you can stop it at any moment |
| **C**omputer-use | It reads the controls on your screen, then clicks and types in the apps you already have |
| **I**nterface | One command for you, your scripts and your coding agent |

Plain `bungee` on npm is another project's package. This one installs a single program under two names,
`bungee` and `bungee-irci`, and they do the same thing.

## Use it

Once, without installing anything:

```sh
npx bungee-irci
```

Or keep the command:

```sh
npm install -g bungee-irci
bungee
```

| Command | What it does |
|---|---|
| `bungee` | Opens Bungee. If it isn't here, offers to install it |
| `bungee run "rename these files by date"` | Gives it a job and waits for the result. `--preview` only shows what it would do |
| `bungee steps` | The last job's steps, and whether each can be put back |
| `bungee snap-back` | Puts back everything the last job changed. `snap-back step` undoes only the last step |
| `bungee stop` | Stops it now |
| `bungee doctor` | Checks this computer, the permissions and the model, and says how to fix what is missing |
| `bungee model`, `bungee mode` | Which model it uses, and whether it works in the background or with your pointer |
| `bungee connect <agent>` | Lets a coding agent use your apps |
| `bungee uninstall` | Removes the app. `--data` removes its settings, journal and speech model too |

`bungee --help` lists the rest.

## Give your coding agent your apps

```sh
npx bungee-irci connect claude-code
npx bungee-irci connect codex
npx bungee-irci connect antigravity
```

The agent thinks with its own model, so Bungee needs no key for it. `--preview` shows what would change
first, and `bungee disconnect <agent>` undoes it. Any other agent that speaks MCP can start the server
itself:

```json
{
  "mcpServers": {
    "bungee": { "command": "npx", "args": ["-y", "bungee-irci", "mcp"] }
  }
}
```

## Use it in a script

Add `--json` for output a program can read, or `--quiet` for the result alone. The exit code says how it
went:

| Code | Meaning |
|---|---|
| `0` | Done |
| `1` | Could not finish |
| `2` | Wrong usage |
| `3` | Bungee is not running |
| `4` | Stopped or refused |
| `5` | Needs you: a question, a limit, or a result it could not confirm |

```sh
bungee run "export this month's report" --quiet || bungee snap-back
```

A script can start a job, stop it and snap it back. It can't approve one: sending, paying, publishing and
deleting for good wait for your own key press or click in Bungee's window.

## What the installer does, and doesn't

- **Installing this package runs nothing.** There are no install scripts and no dependencies: one file of
  Bungee's own code.
- **It asks before it downloads.** It shows the app's size and where it comes from, and waits for your yes.
<!-- live -->
- **It accepts one release only.** This version knows the fingerprint of the release it was published
  with. The app must match that list's size and SHA-256, or it is refused and nothing is installed.
<!-- /live -->
- **It installs for you alone**, in `~/Applications`, without admin rights. Bungee then opens as a normal
  app, so the system's permissions belong to Bungee and not to your terminal.
- **It sends nothing about you.** No telemetry and no account.

`bungee install --release <address or folder>` installs a build of your own, and
`bungee install --from-source` shows how to make one.

## What you need

Node.js 22 or later, and for the app macOS 14 or later on Apple silicon. The Windows and Linux apps are
built and have not been run on such a computer, so there is no download for them yet.

## What Bungee is

Bungee is an open-source desktop agent you can rewind. Hold a key and say what you want, or type it. It
reads the window you are working in, clicks and types for you, and writes down every step first, so
"snap back" can put things back. It works with a model on your own computer or a cloud model and your
own key.
<!-- live -->
The whole story, with how well it works and where it fails, is in
[the project's README](https://github.com/sherwinvishesh/bungee#readme).
<!-- /live -->

Bungee is an independent project and is not affiliated with OpenAI, Anthropic or Google.

## Licence

Apache-2.0. Copyright 2026 Sherwin Vishesh Jathanna.
