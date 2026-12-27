# ADR 0010: The Linux helper

- Status: Accepted. Built for x64 and arm64. Run in a container with a screen in memory (arm64). Since run on a Linux computer by its author (December 2026).
- Date: 25 December 2026
- Scope: the Linux half of `apps/desktop/native/helper`, and the AppImage

## Decision

- **One Go program for Windows and Linux** (ADR 0009). What it lists, refuses and presses is the same code. Linux adds its system calls and a few rules of its own (`rules.go`): which shortcuts belong to the system, and what a folder's path looks like.
- **AT-SPI**, the accessibility bus, for reading and pressing. Apps describe themselves only while somebody asks, so the helper turns on the same switch a screen reader does, and turns it back off when it leaves. All questions about a control's children go out at once, so a window takes a few round trips and not thousands.
- **X11** for windows, keys, the pointer, pictures and the clipboard: XTEST to type and click, XInput 2 raw events to hear the person, XComposite for pictures.
- **Two libraries**, both plain Go: `godbus/dbus` for D-Bus and `jezek/xgb` for X11. So Linux builds from any system, as one program that needs nothing installed.
- **An AppImage** for each processor, with the runtime that does not need FUSE 2. Since 26 December the npm package installs the same app as a plain folder (ADR 0011); the AppImage is for a build of your own.

## Wayland is told, not tried

Wayland does not let one app use the keyboard or the pointer for another, take its picture or hear its keys. There Bungee can only do what an app offers through AT-SPI: press a button, fill a field, tick a box, choose from a list, scroll. Everything else is refused with one sentence that says why, in both modes, and the bar shows the same words when Bungee starts. **Esc twice stops nothing on Wayland** unless Bungee's own window has the keyboard: use Stop in the bar, the tray, or `bungee stop`.

A Wayland session usually has an X server for old apps as well. The helper does not use it: it would see half of the desktop and take it for the whole.

## What is different from Windows and the Mac

- **The person and Bungee type through the same device.** On X11 every program types through one test device, a person's voice control or on-screen keyboard among them. So the helper remembers what it has just sent, and each sent key answers for one key heard. Anything else is the person.
- **An app has several names**: its program, its window's class, its `.desktop` file, its Flatpak id. Anybody can write a `.desktop` file. So all of them go to the engine, and every safety list looks at each.
- **A picture needs a compositor, or a window with nothing over it.** Without a compositor the X server only has what is on the screen, and a covered window's picture would show the app on top of it.
- **What has the keyboard must be found before anything is typed.** Apps tell it when it changes. The helper checks with the control itself, searches the window when that fails, and types nothing when it finds nothing.
- **GTK 4 has a field that hides its text and does not say so.** It calls itself an ordinary field and gives out what is typed in it. Bungee compares the first character it holds with the one it shows, and goes by the label. An empty field with neither gets one character, which is looked at and taken back.
- **What a window says about itself is not proof.** The process behind it comes from the X server (X-Resource), and an app in a Flatpak box is matched by the number of its run.
- **Something else can have the whole keyboard**: a menu, a dialog of the desktop, a lock screen that tells nobody. Before every batch of keys the server is asked, in a way that takes nothing from anyone, and nothing is typed until it is free.
- **Places come in different units.** GTK 4 tells them inside its window only, and most apps count in the units of a scaled screen.
- **One app that hangs** gets 0.7 seconds and is then left out for a while, so it can't hold up the others.
- **A character that the keyboard layout lacks** is put on an unused key for a moment. On a layout with no unused key it is not typed, and the step fails.
- **Copied text is gone when Bungee quits**, unless the desktop has a clipboard manager. That is how X11 works.

## What was checked

| Check | Result |
|---|---|
| The shared rules, on a Mac | Pass, as in ADR 0009 |
| The bus half with real D-Bus messages, on a small daemon and an app made for the test | Pass: reading, pressing, filling, choosing, scrolling, the focus, a control that is gone, one that does not answer. The password's text was never asked for |
| The X11 half on a real X server that draws into memory (Xvfb, on a Mac) | Pass: windows, typing with é, €, ß and an emoji, shortcuts, clicks, the wheel, pictures of a covered window, the clipboard both ways, the person's keys told from Bungee's |
| The whole helper on both at once, started as on a desktop | Pass: a click and typing reach the app, a password field gets nothing and is black in the picture, Esc twice is heard |
| The same without an X server, as on Wayland | Pass: controls work, the rest is refused with the reason |
| Two AppImages put together, every program in them for the right processor | Pass |
| In a container (Debian 13, ARM, Xvfb, Openbox, at-spi2-core): the helper's own tests | Pass |
| There, the helper with forms in GTK 3.24 and GTK 4.18, Mousepad and xterm: 103 checks | Pass: reading, pressing, typing, menus and lists, password fields that say so and ones that don't, a stop on the way, a lock over the screen, a frozen app, a window that lies about its process, a covered window with and without a compositor |
| There, Bungee from its arm64 AppImage, installed with its launcher, with a small program in place of a model: 28 checks | Pass: whole tasks and snap back in an app and on a web page, password fields, an excluded app, its own window, Y and N, Esc twice, the person taking over |
| A real Linux computer or desktop, the x64 AppImage, a Wayland session, Qt, Firefox, Flatpak, a real model | **Never run** |

The first run in the container found what the made-for-the-test parts had not: a real bus daemon hangs up on a badly formed question, GTK 4 hides passwords without saying so, a label on a web page is wrapped around its field, and the Playground did not start where Chromium may not build its sandbox. The tests now have a case for each but the last.

## Consequences

- A container is not a desktop. The first run on a real one will find more. Look first at: Qt apps and browsers, screens with scaling, GNOME's own dialogs on Xorg, apps from Flatpak, and whether apps that were open already start describing themselves.
- On systems that do not allow user namespaces, the AppImage's start script, and the installer for the folder, start Chromium without its sandbox. `docs/setup/linux.md` says so.
