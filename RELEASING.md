# Releasing Bungee

This is the owner's checklist for the first release and for those after it. Nothing here has been done yet: there is no repository, no release and no npm package. Each step that reaches outside this computer is the owner's to take.

## 1. Before anything leaves this computer

- [ ] `git status` is clean, and `git log` shows no secrets, models, build output or `references/`. Check with:
  ```sh
  git log --all --name-only --format= | sort -u | grep -Ei '\.env|\.onnx|\.gguf|release/|build/|dist/|references/' || echo clean
  ```
- [ ] `.env` is not tracked (`git ls-files .env` prints nothing).
- [ ] `npm ci && npm run setup && npm run check` is green from a fresh clone. To make one: `git clone . /tmp/bungee-fresh` (or any empty folder).
- [ ] `npm run clean-room` passes, and `docs/clean-room-report.md` is current.
- [ ] `node scripts/notices.mjs` leaves `THIRD_PARTY_NOTICES.md` unchanged.
- [ ] `STATUS.md` and the README's status table say the same thing.

## 2. The private repository (checkpoint D)

1. Create a **private** repository on GitHub. Do not make it public until step 6.
2. Turn on private vulnerability reporting (Settings › Security). `SECURITY.md` points people there.
3. Add the remote and push `main`:
   ```sh
   git remote add origin git@github.com:<you>/bungee.git
   git push -u origin main
   ```
4. Watch the CI workflow (`.github/workflows/ci.yml`). It runs typecheck, lint, the fast suite and the build on Ubuntu 24.04, macOS 15 and Windows Server 2025, then packages the Mac app. Its actions are pinned to commits.
5. When it is green, update `STATUS.md`: CI moves from "Not run" to "Verified in CI" for what it ran. **Windows stays at "Builds only"** until a Windows driver exists and has been tested on a Windows machine.

## 3. The first app release

1. Set the version in `apps/desktop/package.json` (the app and its file names take it from there) and the same version in the root and `packages/*` `package.json` files. Add the release to `CHANGELOG.md`.
2. Package the Mac app:
   ```sh
   node scripts/package.mjs
   ```
   This writes `release/Bungee-<version>-mac-arm64.zip`, `release/bungee-release.json` and `release/SHA256SUMS`. The app is ad hoc signed, not notarised (see step 5).
3. Check the install path end to end:
   ```sh
   node scripts/pack-npm.mjs
   node scripts/check-release.mjs
   ```
   It installs the packed launcher in a clean folder, installs the app from a local server, checks the signature and bundle id, and checks that a tampered zip is refused.
4. Create a GitHub release for the tag `v<version>` and upload the zip, `bungee-release.json` and `SHA256SUMS`. Other platforms' files are added only when they are built and tested.
5. The release location the launcher uses is the folder those three files are in, for example `https://github.com/<you>/bungee/releases/download/v<version>/`. Test it:
   ```sh
   npx ./release/bungee-irci-<version>.tgz install --release https://github.com/<you>/bungee/releases/download/v<version>/
   ```

The release list and the file come from the same place, so the checksum proves the download arrived intact, not who made it. Signing (step 5 below) is what proves the maker.

## 4. Publishing `bungee-irci` to npm (checkpoint F)

1. Decide the default release location. Set `DEFAULT_RELEASE` in `packages/cli/src/launcher.ts` to the location from step 3.5, or to a stable address that always points at the latest release. Until it is set, `npx bungee-irci` explains that there is no release and offers `--from-source`.
2. Rebuild and check: `node scripts/pack-npm.mjs` refuses to pack if the launcher bundles anything from `node_modules` or is larger than 1 MB. Today it is 38 KB packed, 4 files.
3. Look inside the tarball: `tar -tzf release/bungee-irci-<version>.tgz` should list only `package.json`, `bungee.cjs`, `README.md` and `LICENSE`.
4. Log in to npm with two-factor authentication on, then publish the tarball:
   ```sh
   npm publish release/bungee-irci-<version>.tgz --access public
   ```
5. Check from a clean folder: `npx bungee-irci --version`, `npx bungee-irci doctor`.

## 5. Signing, later

The Mac app is ad hoc signed. macOS will warn the first time it opens a downloaded copy. Apps installed by `npx bungee-irci` are downloaded by Node, which does not mark them as downloaded, so this warning may not appear for them; the checksum is the check in that case.

To remove the warning for everyone:

1. Join the Apple Developer Program and create a Developer ID Application certificate.
2. In `scripts/package.mjs`, replace the ad hoc identity (`identity: '-'`) with the certificate's name, and stop switching off identity discovery (the line after "Never let electron-builder look through the keychain").
3. Add notarisation (`notarytool`) with an App Store Connect API key kept in CI secrets, then staple the ticket.
4. Grants from Accessibility and Screen Recording are tied to the signature. People who installed an ad hoc build will need to grant them again once.

Windows builds should be signed with an Authenticode certificate before they are offered; until then, Windows SmartScreen will warn.

## 6. Going public

- [ ] The README's status table matches `STATUS.md` on the day.
- [ ] `CREDITS.md` covers every adopted idea; `docs/clean-room-report.md` is from this commit.
- [ ] Make the repository public. Announce only what is verified.

## After each release

- Move "Unreleased" in `CHANGELOG.md` under the new version.
- Run the benchmark (`npm run bench`) and commit `docs/bench/RESULTS.md` with the new numbers.
