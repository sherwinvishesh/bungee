# Bungee on Linux

**Status: Tested by its author.** The Linux app is written and packaged for x64 and arm64, and its author has run it on a Linux computer, on an X11 desktop. Before that, the arm64 one ran in a container on a Mac, with a screen in memory. Bungee's measurements were all made on a Mac, so on Linux expect rough edges, and tell us what breaks: `bungee doctor` says what is missing on your computer.

## Install it

```sh
npx bungee-irci
```

It asks first, checks what it downloads, and installs into `~/.local/share/bungee` for you only, with an entry in the app menu. `bungee doctor` says what is still missing, and `npx bungee-irci uninstall` takes it away again.

## Build it yourself

On Linux, or on a Mac, you need Node.js 22.12 or later, git and [Go](https://go.dev/dl) 1.24 or later.

```sh
npm ci
npm run setup
node scripts/package.mjs --linux
```

This writes `release/linux/Bungee-<version>-linux-x64.AppImage` with its own release list (add `--arch arm64` for ARM). Then, on the Linux computer:

```sh
node packages/cli/dist/bungee.cjs install --release ./release/linux
```

It asks first, checks the AppImage against the list, and installs it into `~/.local/share/bungee` for you only.

## What it needs

- **An X11 (Xorg) session** for everything Bungee can do. On the sign-in screen, choose "on Xorg" or "X11". Newer desktops may no longer offer one.
- **The accessibility service** (`at-spi2-core`). GNOME, KDE, Cinnamon, MATE and Xfce usually have it.
- For keys kept under lock: GNOME Keyring or KWallet. `bungee doctor` says when none is there.

## On Wayland

Wayland does not let Bungee use the keyboard or the pointer, take pictures or hear your keys. It can only press, fill, tick, choose and scroll what an app offers by itself, and it says so when a step needs more. **Esc twice does not stop Bungee there** unless its own window has the keyboard. Use Stop in the bar, the tray icon or `bungee stop`. Holding Alt to talk works only in Bungee's own window.

## Good to know

- **Apps that were open before Bungee** may not describe themselves until you open them again.
- **Shortcuts with the Super key**, Alt+Tab and Alt+F2 are not sent. Ask Bungee for the app by name instead.
- **Apps that run as root** are left alone. So are the desktop's own questions, such as "may this app see your screen?".
- **Old apps that describe nothing**, xterm among them, get no typing: Bungee can't tell whether they are asking for a password.
- **In Background mode** some controls offer nothing to press, such as a checkbox in GTK 4. Bungee says so. Drive mode clicks them.
- **Password fields:** some GTK 4 apps don't tell anyone that a field hides its text. Bungee goes by what the field shows and by its label. In an empty field without a label it types one character, sees that it is hidden, takes it back and stops.
- **The sandbox:** some systems do not allow ordinary programs to make a sandbox of their own (Ubuntu 24.04 is one). There Bungee's windows start without Chromium's sandbox. They only ever load Bungee's own pages.
- **Copied text** is gone when Bungee quits, unless your desktop has a clipboard manager.
- **Your settings** are in `~/.config/Bungee`, readable only by you. Files that Bungee puts in the bin go to `~/.local/share/Trash`.

## What was run in the container

On 25 December 2026: Debian 13 for ARM, a screen in memory (Xvfb), the Openbox window manager, the accessibility service, two forms made for the test in GTK 3.24 and GTK 4.18, the text editor Mousepad, xterm, and Bungee from its AppImage, installed with `bungee install`. No network, and a small program in place of a model. The person's keys and clicks were sent to the X server by a tool.

- **The app:** its bar and shortcut, a task in another app, a task typed into the bar, practice pages in its Playground, snap back, and uninstalling.
- **What it must not do:** it typed into no password field and told the model nothing that was in one, did nothing in an app on the excluded list and told the model nothing about it, and did nothing in its own window.
- **What a person does:** N and Y in the approval prompt, Enter alone counts as no, Esc twice stops a task while another app is in front, and Bungee waits when the person types.

On 26 December, in the same kind of container with a network: `npx bungee-irci`'s package installed the app for an ordinary user, with its real downloads, in 18 seconds. A coding agent's first call opened Bungee, wrote a line in Mousepad and put it back. Uninstalling left nothing but the settings.

## What has never been run

- anything on a real Linux computer, and any real desktop: GNOME, KDE, Cinnamon, MATE, Xfce
- the x64 app
- the entry in the app menu
- a Wayland session
- Qt apps, Firefox, Chrome, LibreOffice, and apps from Flatpak or Snap
- several screens, and scaling other than one test app at twice its size
- the tray icon, Settings under lock (GNOME Keyring, KWallet), the microphone and the speech library
- a real lock screen, a password prompt of the system, an app that runs as root
- opening folders and web addresses
- a real model

[ADR 0010](../adr/0010-linux-helper.md) says how each part was checked.
