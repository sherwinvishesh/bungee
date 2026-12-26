# Bungee on Windows

**Status: Builds only.** The Windows app is written and packaged, and its logic is tested on a Mac. It has never been run on a Windows computer, by anyone. If you are the first, expect things to break, keep an eye on what it does, and please report what happens.

## Install it

```sh
npx bungee-irci
```

It is for 64-bit Windows 10 (version 1803 or later) and Windows 11. It asks first, checks what it downloads, and installs into `%LOCALAPPDATA%\Programs\Bungee` for you only, with an entry in the Start menu and no admin rights. A computer with an ARM processor gets the same build, which Windows 11 translates. `npx bungee-irci uninstall` takes it away again. The app is not signed, so SmartScreen or a virus scanner may ask about it.

## Build it yourself

On Windows, or on a Mac, you need Node.js 22.12 or later, git and [Go](https://go.dev/dl) 1.24 or later.

```sh
npm ci
npm run setup
node scripts/package.mjs --windows
```

This writes `release/windows/Bungee-<version>-win-x64.zip` with its own release list. It is for 64-bit Windows 10 (version 1803 or later) and Windows 11, and it is not signed.

Then, on the Windows computer:

```sh
node packages/cli/dist/bungee.cjs install --release ./release/windows
```

It asks first, checks the zip against the list, and installs into `%LOCALAPPDATA%\Programs\Bungee` for you only, with no admin rights. `bungee uninstall` removes exactly what it put there. Because the app is not signed, Windows SmartScreen or your virus scanner may stop it.

## What is different from the Mac

- **Permissions:** none to switch on. Windows lets any program you run read and use the others.
- **Administrator apps:** Bungee can't use an app that runs as administrator, and says so. Esc twice is not heard while one is in front; use Bungee's tray icon or `bungee stop`.
- **Background mode:** Bungee can press buttons, fill fields and scroll in an app behind others. Shortcuts and plain typing work only when the app is in front.
- **Shortcuts with the Windows key**, and Alt+Tab, are not sent. Ask Bungee for the app by name instead. The ones that place a window (Windows key and an arrow) work.
- **Push-to-talk** is Alt, held on its own. Some apps also open their menu when you let go of Alt.
- **The Recycle Bin:** Bungee can't move files to it yet, so that file tool is off. Renaming, moving and copying are not affected.
- **Your settings** are in `%APPDATA%\Bungee`. An API key is saved there in `keys.env`, a plain file. Who else on the computer can read that folder has not been checked. The lock in Settings uses Windows' own protection (DPAPI) through Electron.

## What has never been run on Windows

Everything that calls Windows:

- reading windows and controls, and pressing, filling, choosing and scrolling through UI Automation
- typing, shortcuts, clicks and drags
- hearing Esc twice, pausing when you touch the mouse, and Alt to talk
- pictures of windows, and leaving Bungee's own out of them
- several screens with different scaling
- opening apps, folders and web addresses; the clipboard
- noticing a locked screen, a system prompt or an administrator app
- the Bungee app itself: its bar, tray icon, approval window, Settings, the speech library and the control channel
- installing, replacing and removing the app with `bungee`, and its entry in the Start menu
- an ARM processor

What was tested, on a Mac: every rule about what Bungee refuses, how a window is described, how each step is chosen, the messages between the app and the helper, and the installer's handling of files. [ADR 0009](../adr/0009-windows-helper.md) has the details.

## The first test on a Windows computer

```sh
cd apps/desktop/native/helper
go test -tags fake ./...
```

Then, with your hands off the keyboard for a few seconds (in PowerShell):

```powershell
$env:BUNGEE_LIVE = "1"; go test -run Live -v .
```

It opens a small window of its own, fills it in, checks that the password in it was left alone, and closes it.
