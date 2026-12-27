<!-- live -->
<p align="center">
  <img src="https://raw.githubusercontent.com/sherwinvishesh/bungee/main/docs/assets/banner.svg" width="100%" alt="Bungee: the desktop agent you can rewind">
</p>

<!-- /live -->
<!-- npm -->
<p align="center">
  <img src="https://cdn.jsdelivr.net/npm/bungee-irci@{{version}}/assets/banner.svg" width="100%" alt="Bungee: the desktop agent you can rewind">
</p>

<!-- /npm -->
<div align="center">

# bungee-irci

**Intelligent Real-time Computer-use Interface**

One command that installs [Bungee](#what-bungee-does), opens it and talks to it.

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

One package for **Mac, Windows and Linux**. That line installs Bungee on your computer and opens it, and a
short guide sets it up with you. After that, hold **⌥ Option** (**Alt** on Windows and Linux) in any app, say
the whole job, and let go.

Already use a coding agent? **Claude Code, Codex and Antigravity** can work in your apps through Bungee, and
Bungee can let them do its thinking. [Both ways take one step.](#with-your-coding-agent)

<!-- live -->
<p align="center">
  <img src="https://raw.githubusercontent.com/sherwinvishesh/bungee/main/docs/assets/demo.svg" width="100%" alt="A spoken request fills in a form, and Snap back puts every field back">
</p>

<!-- /live -->
<!-- npm -->
<p align="center">
  <img src="https://cdn.jsdelivr.net/npm/bungee-irci@{{version}}/assets/demo.svg" width="100%" alt="A spoken request fills in a form, and Snap back puts every field back">
</p>

<!-- /npm -->
## What Bungee does

- **You say the whole job, not each click.** "Find the weather in Tokyo and write it in my note" is one request. It
  works out the steps, does them in the apps you already have, and checks each one.
- **You can take it back.** It writes down every step before it acts. "Snap back" puts back text, switches,
  windows and files, newest first, and says beforehand what can't be undone.
- **It asks before what matters.** Sending, paying, publishing and deleting for good wait for you. Press **Y**
  or **N**.
- **You choose the model.** One on your own computer through Ollama or LM Studio, or OpenAI, Anthropic or Gemini
  with your own key. Your voice becomes text on your Mac and is never sent.
- **It works with your coding agent, both ways.** Type in Claude Code, Codex or Antigravity and Bungee does it on
  your screen, or ask Bungee and let your agent do the thinking.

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

## With your coding agent

### Type in your agent, and Bungee does it

```sh
npx bungee-irci connect claude-code
npx bungee-irci connect codex
npx bungee-irci connect antigravity
```

Run the line for yours once, start a new session, and ask for something in an app:

> Use Bungee to open Calculator and work out 12 × 7.

The agent thinks with its own model, so Bungee needs no key. Bungee opens by itself when it is needed, checks
every step, and asks you, not the agent, before anything is sent, paid for or deleted for good. The whole job
is one job in Bungee: Escape stops it, and one snap back undoes it.

The agent gets nine tools. The two it uses most are `begin` and `act`, to lead a job step by step, and `do_task`
hands Bungee a whole job to do with its own model. `--preview` shows what a command would change, and
`bungee disconnect <agent>` takes it out again. Any other agent that speaks MCP can start the server itself:

```json
{
  "mcpServers": {
    "bungee": { "command": "npx", "args": ["-y", "bungee-irci", "mcp"] }
  }
}
```

### Ask Bungee, and your agent does the thinking

Choose the agent in the set-up guide or in **Settings › Model**, or:

```sh
bungee model codex
```

For each job Bungee starts the agent you have, with its own sign-in, and gives it Bungee's tools and nothing
else: it can't read your files or run commands. Codex and Antigravity use the sign-in they have. Claude Code
needs an Anthropic API key or a company cloud account, because Anthropic doesn't let other apps run on a Claude
plan. (Typing in Claude Code, the first way, works on any plan.)

## Use it in a script

Add `--json` for output a program can read, or `--quiet` for the result alone. With `--json` every
answer is one line of JSON on standard output, and an error is `{"error": "...", "message": "..."}`
there too, wrong usage included. The exit code says how it went:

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

- **Installing this package runs nothing.** There are no install scripts and no dependencies.
- **The app is in the package**, for every system: its code, its helpers and its icons, about 10 MB in all.
- **It asks before it downloads.** Bungee runs on two things other projects publish: Electron, from its own
  releases on GitHub, and the sherpa-onnx speech library, from npm. It shows both with their sizes, 126 to 160 MB
  together, and waits for your yes.
- **It accepts nothing else.** The package knows the SHA-256 of both downloads and of every single file of the
  finished app. If one is different, nothing is installed.
- **It installs for you alone**, without admin rights: in `~/Applications` on a Mac, in your own app folder and
  the Start menu on Windows, and in `~/.local/share` and the app menu on Linux. Bungee then opens as a normal
  app, so the system's permissions belong to Bungee and not to your terminal.
- **It sends nothing about you.** No telemetry and no account.

Can't reach GitHub or npm from that computer? Put the two files in a folder and set `BUNGEE_DOWNLOADS` to it:
the checks are the same. `bungee install --release <address or folder>` installs a build of your own, and
`bungee install --from-source` shows how to make one.

## What you need

Node.js 22 or later, and:

| System | What it needs | How far it is |
|---|---|---|
| **Mac** | macOS 14 or later, Apple silicon | Built, tested and used on one Mac |
| **Windows** | Windows 10 version 1803 or later | Built. Not tried on a real Windows computer yet |
| **Linux** | An X11 desktop, Intel, AMD or ARM | Built, and run in a test container. Not tried on a real Linux computer yet |

If you are the first to try it on Windows or Linux, `bungee doctor` says what is missing and
`bungee report` writes up what went wrong.

## What is in this package

Open the **Code** tab to read all of it.

| Folder | What it holds |
|---|---|
| `bungee.cjs` | The `bungee` command, as one readable file |
| `app` | The Bungee app itself for Mac, Windows and Linux: its own files, small patches that turn Electron's files into Bungee's, and a recipe with the SHA-256 of every file |
| `source/packages/core` | The engine: how it looks, decides, checks, asks and snaps back |
| `source/packages/driver` | What it can do on a desktop, and the make-believe desktop the tests use |
| `source/packages/providers` | OpenAI, Anthropic, Gemini, Ollama and any compatible server |
| `source/packages/speech` | Speech turned into text on your computer |
| `source/packages/agents`, `source/packages/mcp` | Working with coding agents, both ways |
| `source/packages/cli` | This command |
| `source/apps/desktop` | The app: the pill, the set-up guide, settings, and the helpers written in Swift and Go |
| `docs` | The guides, the architecture, security, privacy and the changelog |

## What Bungee is

Bungee is an open-source desktop agent you can rewind, built and tested on macOS. It reads the window you
are working in, clicks and types for you, and can put things back. It is young: it finishes most short
jobs, and long ones still go wrong sometimes. Watch it the first few times.
<!-- live -->
The whole story, with how well it works and where it fails, is in
[the project's README](https://github.com/sherwinvishesh/bungee#readme).
<!-- /live -->

Bungee is an independent project and is not affiliated with OpenAI, Anthropic or Google.

## Licence

Apache-2.0. Copyright 2026 Sherwin Vishesh Jathanna.
