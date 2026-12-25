# ADR 0005: Build tooling and packaging

- Status: Accepted
- Date: 18 December 2026
- Scope: how the code is laid out, checked, bundled and packaged

## Context

Bungee is one Electron app plus a command-line tool, an npm launcher and some engine packages that must also run in plain Node. The engine must not depend on Electron, so the safety rules and the loop can be tested quickly with no screen. Everything should install with install scripts turned off.

## Decision

| Part | Choice | Version |
|---|---|---|
| Runtime | Node | 22.17.1 here; `engines` asks for ≥ 22.12 (Electron's own floor) |
| Workspaces | npm workspaces: `packages/*`, `apps/*` | npm 11.5.2 |
| Language | TypeScript, strict, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `noEmit` | 6.0.3 |
| Bundler | esbuild. Packages export TypeScript source; only the app and CLI are bundled | 0.28.2 |
| Tests | vitest. Unit tests run on `FakeDesktop`; real-desktop tests are separate | 5.1.2 |
| Lint | eslint with typescript-eslint. A rule forbids importing `electron` in `core`, `driver` and `providers` | 10.17.0 / 8.76.0 |
| App shell | Electron | 45.8.2 |
| Packaging | electron-builder, `dir` target, zipped with `ditto` on macOS | 26.18.0 |
| Fuses | @electron/fuses (applied by electron-builder; read back to check) | 2.1.3 |
| Native helper (macOS) | `swiftc` from the command line tools, target `macos14.0` | Swift 6.2.4 |

### Bundles

`scripts/build.mjs` writes `apps/desktop/dist/`:

- `main.cjs`: the main process. It also starts the Playground when given `--playground`.
- `engine.cjs`: the engine. It runs in an Electron utility process.
- `preload-<window>.cjs` and `renderer/<window>/`: one set per window.
- `packages/cli/dist/bungee.cjs`: the `bungee` command.

With `--release` the bundles are minified and have no source maps. Every library is inlined, so release bundles need only `electron` and Node's built-in modules. electron-builder therefore has nothing to collect or rebuild.

### Pages

Windows load their pages from a custom `bungee://app/` scheme. It serves only files under `dist/renderer` that have known extensions, with a fixed Content-Security-Policy. All other requests are refused, including `file://`.

Two things led here. With the `GrantFileProtocolExtraPrivileges` fuse off, `file://` pages inside the asar did not load (`ERR_FILE_NOT_FOUND`). Electron's security guidance also recommends a custom protocol over `file://`.

### Release fuses (checked after every package)

- `RunAsNode` off.
- `EnableNodeOptionsEnvironmentVariable` off.
- `EnableNodeCliInspectArguments` off.
- `EnableCookieEncryption` on.
- `EnableEmbeddedAsarIntegrityValidation` on.
- `OnlyLoadAppFromAsar` on.
- `GrantFileProtocolExtraPrivileges` off.

The app is signed ad hoc (`identity: '-'`), because the project has no Developer ID certificate yet. Hardened runtime is off because an ad hoc signature cannot use it for distribution anyway. An `afterPack` hook removes the camera and Bluetooth usage strings from `Info.plist`, since Bungee uses neither.

### Dependency installs

- `.npmrc` sets `ignore-scripts=true`.
- Electron's binary is fetched by running its `install.js` on purpose. `npm ci` deletes that binary, so `scripts/setup.mjs` runs it again.
- When a dependency is added, the lockfile is regenerated with `npm install --ignore-scripts`. A small merge script then keeps the previous entry order, so the diff shows only real changes. The result is checked with a semantic diff before `npm ci` is run from it.

## Measurements (the maintainer's M2 Pro Mac, 18 December 2026)

| Measure | Value |
|---|---|
| `node scripts/package.mjs` | 19.0–20.3 s (5 runs) |
| `Bungee.app` | 256 MB |
| `Bungee-0.1.0-mac-arm64.zip` | 114 MB |
| Packaged app, start to bar loaded (2nd and 3rd launch) | 395 ms, 404 ms |
| Packaged app, **first** launch after each new package | 33.7–34.0 s (3 runs: 33 969, 33 913, 33 685 ms) |

On the first launch, the main thread stayed in `_dyld_start`, with a 96 KB footprint, for 33.4–33.6 s before any Bungee code ran. During that time macOS's `syspolicyd` used ~80% CPU and `trustd` ~21%. This is the system's first-launch assessment of a newly signed 256 MB bundle, not Bungee's start-up. It happens once per new build. Release notes should say so, and a smaller bundle is the only lever on Bungee's side.

## Consequences

- Engine packages are tested in plain Node in about 1.5 s; no Electron is needed.
- One bundler for everything keeps the build to one script.
- Windows packaging goes through the same script (`--windows`, ADR 0009), and so does Linux (`--linux`, ADR 0010).
- Packages are not published separately. `bungee-irci` is its own bundle.
