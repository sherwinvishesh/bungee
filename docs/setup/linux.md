# Bungee on Linux

**Status: Builds only.** The Linux app is written and packaged for x64 and arm64. Its helper has been run on a Mac, against an X server in memory and apps played by the tests. It has never been run on a Linux computer, by anyone. There is no download: no release has a Linux build in it. If you build it yourself, expect things to break, keep an eye on what it does, and please report what happens.

## Build it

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
- **Apps that run as root** are left alone.
- **The sandbox:** some systems do not allow ordinary programs to make a sandbox of their own (Ubuntu 24.04 is one). There the AppImage starts Bungee's windows without Chromium's sandbox. They only ever load Bungee's own pages.
- **Copied text** is gone when Bungee quits, unless your desktop has a clipboard manager.
- **Your settings** are in `~/.config/Bungee`, readable only by you. Files that Bungee puts in the bin go to `~/.local/share/Trash`.

## What has never been run on a Linux computer

- the helper on a real desktop, with a real window manager and real GTK, Qt, Electron or web apps
- scaled screens and several screens; GTK 4 apps
- noticing a locked screen, a password prompt of the system or an app that runs as root
- opening apps, folders and web addresses
- the Bungee app itself: its bar, tray icon, approval window, Settings, the speech library and the control channel
- the AppImage, and installing it with `bungee`

[ADR 0010](../adr/0010-linux-helper.md) says what was run, and how.
