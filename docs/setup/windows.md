# Bungee on Windows

**Status: Not built.** The Windows desktop driver (the part that reads the screen and clicks and types) does not exist yet, so the Bungee app cannot do tasks on Windows. Nothing on this page has been run on a Windows machine.

## What exists

- The engine, the safety gate, snap back, the model adapters and the command line are plain TypeScript and Node, with no macOS-only code. The CI workflow (`.github/workflows/ci.yml`) runs typecheck, lint, the fast tests and the build on Windows Server 2025 to show what still breaks there. No run has finished yet, and it does not hold a change back.
- The control channel uses a named pipe on Windows (`\\.\pipe\bungee-…`), never a TCP port.
- `npx bungee-irci` knows where a Windows build would go (`%LOCALAPPDATA%\Programs\Bungee\Bungee.exe`, per user, no admin rights) and unpacks a zip with Windows' own `tar.exe`, named by its full path. There is no Windows build in any release, so today it says so and offers `--from-source`.
- Data would live in `%APPDATA%\Bungee`. As on macOS, an API key would be saved there in `keys.env`, a plain file in Bungee's own data folder. The optional lock in Settings would use Windows' DPAPI, through Electron's `safeStorage`, where macOS uses the Keychain. Who can read that file on Windows has not been checked.

## What is missing

- A Windows driver: UI Automation for reading and acting, `SendInput` with a tag for input, Windows Graphics Capture for pictures that leave out Bungee's windows, and a low-level keyboard hook that listens without swallowing for Esc twice.
- The bin for snap back of "move to the bin".
- A Windows package (electron-builder `nsis` or zip) and Authenticode signing.

## If you want to try the command line

```powershell
npm ci
npm run check
node scripts/build.mjs
node packages/cli/dist/bungee.cjs --help
```

This has not been tried on Windows. Please report what happens.
