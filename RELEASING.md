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

The launcher downloads the Mac app from a GitHub release, so the app goes up first and npm last. One command does both, in that order.

You need `gh` logged in (`gh auth login`), npm logged in with two-factor authentication on (`npm login`), and everything committed on `main`.

```sh
node scripts/release.mjs        # dry run: prints every command and runs none
node scripts/release.mjs --go   # runs them and stops at the first failure
```

It takes the owner from `gh api user` (`--owner <login>` for an organisation, `--name <repo>` if the repository is not called `bungee`). In order, it:

1. checks `gh auth status` and `npm whoami`, and that the npm name is free or already yours;
2. packages the app again if the zip is missing or older than the last change to the app;
3. packs the launcher with the release's address built in (`scripts/pack-npm.mjs --release https://github.com/<owner>/bungee/releases/download/v<version>/ --repo <owner>/bungee`), so `npx bungee-irci` needs no options;
4. writes the release list again (`scripts/release-manifest.mjs`);
5. creates `<owner>/bungee` as a public repository if it does not exist, and pushes `main`;
6. tags `v<version>` and creates the release with the zip, `bungee-release.json`, `SHA256SUMS` and the npm tarball;
7. downloads the release list from GitHub and compares it with the local one, and checks the zip's size, exactly as the launcher will; nothing goes to npm unless this passes;
8. with `--homebrew`, the tap as in section 7;
9. runs `npm publish release/bungee-irci-<version>.tgz --access public` (npm asks for your one-time code);
10. prints `npx bungee-irci`.

It stops before doing anything public if the working tree has changes, the branch is not `main`, the tag is on another commit, or the npm name belongs to someone else. Steps whose result is already there are skipped, so it can be run again after a failure. Only the dry run has been run so far. `--go` has not been tried against GitHub or npm.

The tarball is 38 KB with 4 files (`package.json`, `bungee.cjs`, `README.md`, `LICENSE`); `scripts/pack-npm.mjs` refuses to pack if the launcher bundles anything from `node_modules` or is larger than 1 MB. `node scripts/check-release.mjs` installs it offline and checks, among other things, that a launcher packed with `--release` installs from that release with no options.

Afterwards, check from a clean folder on a Mac without Bungee: `npx bungee-irci --version`, `npx bungee-irci`, `npx bungee-irci doctor`.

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

## 7. Homebrew

Homebrew installs the Mac app with `brew install --cask <owner>/bungee/bungee`. That needs two public repositories: `<owner>/bungee` with a release holding the zip, and a tap, `<owner>/homebrew-bungee`, holding `Casks/bungee.rb`. Homebrew downloads without logging in, so do this after section 6.

`scripts/homebrew-cask.mjs` writes the cask. It reads the version from `apps/desktop/package.json` and works out the SHA-256 of `release/Bungee-<version>-mac-arm64.zip` each time it runs, so run it again after every package. `packaging/homebrew/` is laid out as a tap. The copy kept in this repository uses the placeholder `OWNER/bungee` (`node scripts/homebrew-cask.mjs --repo OWNER/bungee`). `node scripts/homebrew-cask.mjs --check` fails if the cask's version or sha256 do not match the zip.

The cask needs macOS 14 and Apple silicon, and installs `Bungee.app`. `brew uninstall --cask --zap bungee` also removes `~/Library/Application Support/Bungee`, `Bungee Playground` beside it, and the app's preferences and caches. It has no step that removes the quarantine flag: macOS asks the first time, as the cask's caveats explain.

### The one-command path

`node scripts/release.mjs --homebrew` (section 4) does everything in section 4, and before publishing to npm it also creates `<owner>/homebrew-bungee` if it does not exist, writes the cask into a temporary clone, checks it against the zip, and pushes it. It stops if a repository it needs is private. Only the dry run has been run so far.

### The manual path

1. Package and check the app (section 3): `node scripts/package.mjs`, `node scripts/pack-npm.mjs`, `node scripts/check-release.mjs`.
2. Create the release in the public `<owner>/bungee` repository:
   ```sh
   gh release create v<version> --title "Bungee <version>" release/Bungee-<version>-mac-arm64.zip release/bungee-release.json release/SHA256SUMS release/bungee-irci-<version>.tgz
   ```
3. Write the cask for your repository and check it:
   ```sh
   node scripts/homebrew-cask.mjs --repo <owner>/bungee
   node scripts/homebrew-cask.mjs --check
   ```
4. Create the tap and push the cask to it, at `Casks/bungee.rb`:
   ```sh
   gh repo create <owner>/homebrew-bungee --public
   gh repo clone <owner>/homebrew-bungee /tmp/homebrew-bungee
   mkdir -p /tmp/homebrew-bungee/Casks
   cp packaging/homebrew/Casks/bungee.rb /tmp/homebrew-bungee/Casks/
   git -C /tmp/homebrew-bungee add Casks/bungee.rb
   git -C /tmp/homebrew-bungee commit -m "bungee <version>"
   git -C /tmp/homebrew-bungee push origin HEAD:main
   ```
   To keep your login out of this repository, put the placeholder back with `node scripts/homebrew-cask.mjs --repo OWNER/bungee`.
5. On a Mac without Bungee: `brew install --cask <owner>/bungee/bungee`.

For a new version, set the version (section 3), commit, and run `node scripts/release.mjs --go --homebrew` again (or steps 2 to 4).

### Testing the cask on this computer

This installs from the local zip through a throwaway tap and removes everything afterwards:

```sh
export HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_ANALYTICS=1 HOMEBREW_NO_INSTALL_FROM_API=1 HOMEBREW_NO_ENV_HINTS=1 HOMEBREW_NO_INSTALL_CLEANUP=1
export HOMEBREW_CACHE=/tmp/brew-test/cache      # keeps the 131 MB download out of ~/Library/Caches
brew tap-new --no-git bungeetest/local
node scripts/homebrew-cask.mjs --repo OWNER/bungee --url "file://$PWD/release/Bungee-<version>-mac-arm64.zip" --out "$(brew --repository bungeetest/local)/Casks/bungee.rb"
brew trust --cask bungeetest/local/bungee       # Homebrew 7 loads casks only from trusted taps
brew audit --cask --strict bungeetest/local/bungee
brew style bungeetest/local/bungee
brew install --cask --appdir=/tmp/brew-test/Applications bungeetest/local/bungee
codesign --verify --deep --strict /tmp/brew-test/Applications/Bungee.app
brew uninstall --cask bungeetest/local/bungee
brew untap bungeetest/local
```

Done here with Homebrew 7.0.21 on macOS 26.3. `brew audit --cask --strict` and `brew style` passed, both for the cask with the GitHub address and for the `file://` one. The install put `Bungee.app` in the given folder with its ad hoc signature intact, bundle id `app.bungee.desktop`, and the quarantine flag set. It printed the caveats. Uninstall and untap left nothing in `brew list --cask`, the Caskroom or the trust list. The app was not opened. Two side effects: the first `brew audit` installed Homebrew's own Ruby gems, and with `HOMEBREW_NO_INSTALL_FROM_API=1` it cloned `homebrew/core` (1.5 GB). If that tap was not there before, remove it with `brew untap homebrew/core`. Not tested: a download from a real GitHub release, `livecheck`, `brew upgrade`, `--zap`, and the first open and permission steps on a copy from Homebrew.

## After each release

- Move "Unreleased" in `CHANGELOG.md` under the new version.
- Update the Homebrew tap (section 7). Until then, `brew install` would fetch the old version.
- Run the benchmark (`npm run bench`) and commit `docs/bench/RESULTS.md` with the new numbers.
