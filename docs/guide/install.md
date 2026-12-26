# Install Bungee

One package has Bungee for Mac, Windows and Linux. You need Node.js 22 or later, and:

- **Mac:** Apple silicon (M1 or later) and macOS 14 or later.
- **Windows:** Windows 10 version 1803 or later. [More](../setup/windows.md)
- **Linux:** a desktop with an X11 session, on Intel, AMD or ARM. [More](../setup/linux.md)

The Windows and Linux apps are built and have not been tried on a real computer yet. [Where it runs today](../../websites/index.html#get) says what has been tested on each system.

## Install it

```sh
npx bungee-irci
```

It looks for Bungee on your computer. If it isn't there, it says what it will do and asks first.

- **Bungee itself is in the package.** Two things it runs on are downloaded from the projects that publish them: Electron, from its releases on GitHub, and the sherpa-onnx speech library, from npm. Together that is 126 MB on a Mac, 160 MB on Windows and about 130 MB on Linux.
- **Everything is checked.** Both downloads and every file of the finished app must match the SHA-256 in the package, or nothing is installed.
- **It installs for your user only** and never asks for an admin password: `~/Applications/Bungee.app` on a Mac, `%LOCALAPPDATA%\Programs\Bungee` and the Start menu on Windows, `~/.local/share/bungee` and the app menu on Linux.

The same command opens Bungee once it is installed.

**No way to reach GitHub from that computer?** Put the two files, under the names they have there, in a folder and say where it is: `BUNGEE_DOWNLOADS=<folder> npx bungee-irci`. The checks are the same.

## The first launch

- **Nothing happens for about half a minute.** macOS checks a new app before it starts it. That took about 34 seconds here. Later launches take under half a second.
- **macOS says it can't check the developer.** Bungee isn't signed with an Apple Developer ID yet. This usually appears only for a zip you downloaded in a browser. Open System Settings › Privacy & Security, find the line about Bungee and choose **Open Anyway**.

## The set-up guide

A guide opens after a new install. It takes about three minutes and goes one step at a time. The first three have to work before the next.

1. **Switches.** Bungee opens the right settings page, you turn the switch on, and the guide notices by itself.
2. **Brain.** Choose where the model runs. Bungee asks it for one tiny answer before you go on.
3. **Voice.** Download the listener, allow the microphone, and say something. You see what it heard. You can choose to type instead.
4. **Practice.** Four tiny jobs in Bungee's own practice app: press a button, fill in a form, take it all back, and say no. Press **Skip practice** to leave it out.
5. **Ready.** The keys to remember, and whether Bungee works beside you or with your pointer.

You can use it with the keyboard alone. **Finish later** closes it, and it carries on where you were the next time Bungee opens. To see it again, choose **Set up Bungee again…** from the menu-bar icon.

## Give it two permissions

The guide's first step. Bungee opens the right settings pane, and you turn the switch on.

| Permission | What it is for | Without it |
|---|---|---|
| **Accessibility** | Reading and pressing controls in your apps | Bungee can't act |
| **Screen Recording** | A picture of the window it is working in, when the controls can't be read | Bungee works from the list of controls only |
| **Microphone** | Hearing you, only while you hold the talk key | Typing still works |

If a switch is on but Bungee still says Off, macOS is holding the switch for an older copy. Press **Clear the old one** in the guide, or **Reset** under Permissions in Bungee's Settings.

## Choose a model

The guide asks where the model runs.

- **On this computer**, through Ollama or LM Studio. No key, and nothing leaves your Mac. Small models are slow and weak on longer tasks.
- **A cloud model**, with your own API key. Paste it in Bungee, never in a chat.
- **A coding agent you have:** Codex, Claude Code or Antigravity does the thinking.
- **None yet.** Instant commands such as "scroll down" work without a model, and so does typing in a [coding agent](coding-agents.md) you connect.

[Models](models.md) compares them.

## Update or remove it

Update to the newest version:

```sh
npx bungee-irci@latest install
```

macOS may ask for the two permissions again after an update. Bungee then opens the guide at the switches and nothing else.

Remove the app:

```sh
npx bungee-irci uninstall
```

Remove the app, your settings, saved keys, the journal and the speech model:

```sh
npx bungee-irci uninstall --data
```

## Build it yourself

You need Node.js 22.12 or later, git and the Xcode command line tools.

```sh
git clone https://github.com/sherwinvishesh/bungee.git && cd bungee
npm ci && npm run setup
npm run dev
open "build/Bungee Dev.app"
```
