# Bungee on Linux

**Status: Not built.** The Linux desktop driver (the part that reads the screen and clicks and types) does not exist yet, so the Bungee app cannot do tasks on Linux. Nothing on this page has been run on a Linux machine or in a Linux container.

## What exists

- The engine, the safety gate, snap back, the model adapters and the command line are plain TypeScript and Node. The CI workflow runs typecheck, lint, the fast tests and the build on Ubuntu 24.04, but **it has not run yet**: it needs the repository on GitHub first.
- The control channel is a Unix socket in the private data folder (`~/.config/Bungee`, mode `0700`).
- The bin for snap back follows the freedesktop.org trash spec (`~/.local/share/Trash`), with unit tests on temporary folders.
- `npx bungee-irci` knows where a Linux build would go (`~/.local/share/bungee/Bungee.AppImage`, per user). There is no Linux build in any release yet.
- `bungee doctor` explains what to install when no keyring is available for keys (GNOME Keyring or KWallet).

## Why the container test did not run

The plan was to run the unit and integration tests, start the app under a virtual display (Xvfb) and run a driver smoke test in a Docker container. Docker Desktop is installed on the build Mac, but its daemon was not running. Starting it, and downloading a Linux image with Electron's system libraries, was not done in this run. See `STATUS.md` for the exact state.

## What is missing

- **X11:** AT-SPI over D-Bus for reading and acting, XTest for input, and a listen-only XInput2 or XRecord listener for Esc twice.
- **Wayland:** there is no general way to inject input or capture the screen without the desktop portals, and behaviour differs by compositor. The plan is GNOME through the portals as best effort, with the session type detected at start and stated plainly. Global shortcuts may be unavailable; the tray and `bungee stop` would do instead.
- An AppImage package.
