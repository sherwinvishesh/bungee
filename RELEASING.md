# Releasing Bungee

This is the maintainer's checklist for the first release and for those after it. Each step that reaches outside the maintainer's computer is the maintainer's to take.

## 1. Before anything leaves this computer

- [ ] `git status` is clean, and `git log` shows no secrets, models, build output or `references/`. Check with:
  ```sh
  git log --all --name-only --format= | sort -u | grep -Ei '\.env|\.onnx|\.gguf|release/|build/|dist/|references/' || echo clean
  ```
- [ ] `.env` is not tracked (`git ls-files .env` prints nothing).
- [ ] `npm ci && npm run setup && npm run check` is green from a fresh clone. To make one: `git clone . /tmp/bungee-fresh` (or any empty folder).
- [ ] `npm run clean-room` passes, and `docs/clean-room-report.md` is current.
- [ ] `node scripts/notices.mjs` leaves `THIRD_PARTY_NOTICES.md` unchanged.
- [ ] The README's status table says what was really tested.

## 2. The repository

1. The repository starts **private**. It has to be public before section 4: strangers download the app from its release, and `scripts/release.mjs` stops while it is private.
2. Turn on private vulnerability reporting (Settings › Security) once it is public. `SECURITY.md` points people there.
3. The branch that is released follows the repository's `main`, whatever it is called on your computer. Push with `git push origin HEAD:main`, and never force it.
4. Start the CI workflow by hand (`gh workflow run CI`, or Actions › CI › Run workflow) and watch it (`.github/workflows/ci.yml`). It starts only by hand until one run of it has passed on GitHub. It runs typecheck, lint, the fast suite and the build on macOS 15, then packages the Mac app. The same checks run on Ubuntu 24.04 and Windows Server 2025, which are not supported systems yet: they show what still breaks there and don't hold anything back. A job each builds and tests the Windows and the Linux app, on the same terms. Its actions are pinned to commits.
5. When it is green, update the README's status table: CI moves from "Not run" to "Verified in CI" for what it ran. **Windows and Linux stay at "Builds only"** until each has been tested on such a machine.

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
   It installs the packed launcher in a clean folder, installs the app from a local server, checks the signature and bundle id, and checks that a tampered zip is refused. A launcher packed this way knows no download address, so never publish that tarball: section 4 packs the one that is published.
4. Make sure `README.md`, `docs/setup/macos.md` and `CHANGELOG.md` describe the version that is about to be out, and commit. The release is made from this commit.

The release itself is section 4. To try a release from its address without touching the Bungee you use, give it a folder of its own:

```sh
BUNGEE_INSTALL_DIR="$(mktemp -d)" npx ./release/bungee-irci-<version>.tgz install --release https://github.com/<you>/bungee/releases/download/v<version>/
```

Without `BUNGEE_INSTALL_DIR` it replaces the Bungee in `~/Applications`, asks it to quit first if it is running, and clears its switches in Privacy & Security.

The published launcher carries the SHA-256 of its release's list, and the list carries the SHA-256 of the zip. So changing the files of a release changes nothing for people who install with that launcher: it refuses them. What ties the launcher to its maker is the npm account; signing (section 5) ties the app to them as well.

## 4. Publishing `bungee-irci` to npm

The package holds the app for every system, so an install needs nothing from GitHub. The GitHub release holds the source and the Mac app as a zip, for people who want those. It goes up first and npm last, and one command does both, in that order.

You need `gh` logged in (`gh auth login`), npm logged in with two-factor authentication on (`npm login`), a public repository, everything committed, and a branch that contains everything on the repository's `main`.

```sh
node scripts/release.mjs        # dry run: prints every command and runs none
node scripts/release.mjs --go   # runs them and stops at the first failure
```

It takes the repository's owner from `gh api user` (`--owner <login>` for an organisation, `--name <repo>` if the repository is not called `bungee`). In order, it:

1. checks `gh auth status` and `npm whoami`, and that the npm name is free or already yours;
2. packages the app again if the zip is missing or older than the last change to the app;
3. does the same for the Windows and Linux apps, and writes the release list again (`scripts/release-manifest.mjs`);
4. packs the npm package with links to the repository (`scripts/pack-npm.mjs --repo <owner>/bungee`), and checks that Electron and the speech library are still where the package says;
5. creates `<owner>/bungee` as a public repository if it does not exist, stops if it is not public, and pushes this commit to its `main`;
6. tags `v<version>`, pushes the tag, and creates the release with the zip, `bungee-release.json`, `SHA256SUMS` and the npm tarball;
7. with `--homebrew`, the tap as in section 7;
8. runs `npm publish` on the tarball, by its full path (npm asks for your one-time code);
9. prints `npx bungee-irci`.

It stops before doing anything public if the working tree has changes, the app and the launcher have different versions, `origin` is another repository, the repository's `main` is not part of this commit's history, the tag is on another commit, or the npm name belongs to someone else. Steps whose result is already there are skipped, so it can be run again after a failure. **Not tested** as of 25 December 2026: `--go` against GitHub and npm. Only the dry run had been run.

### One package for every system

`bungee-irci` is the only package. It holds the command as one readable file (`bungee.cjs`), the app for Mac, Windows and Linux (`app`), Bungee's source as it is in git (`source`), the guides (`docs`) and two pictures: about 10 MB. The tests and the exams stay out.

An app is 300 to 400 MB, but nearly all of that is Electron and the speech library, which are published already. So `scripts/package.mjs` also takes each finished app apart (`scripts/make-parts.mjs`) into `release/parts/<system>/`: Bungee's own files, patches of a few hundred bytes to 400 KB for the files of Electron that were signed or renamed, and `recipe.json`, with the SHA-256 of both downloads and of every file. It puts the app together again with the launcher's own code and compares every file before it is content. On the person's computer `bungee install` does the same, so what they run is byte for byte the app that was built and signed here.

`scripts/pack-npm.mjs` refuses to pack if a system is missing, if the apps were not built from the same code, if the command bundles anything from `node_modules` or is larger than 1 MB, or if a file did not make it into the package.

`node scripts/check-release.mjs` installs the package offline and checks, among other things, that the Mac app comes out file for file as it was built, that a changed download and a changed package are refused, that nothing private is inside, and that a coding agent gets its tools. `--package <file>` checks another package than the one for the release.

### Before the repository is public

Build all four apps, pack with a number below the real one, check it, and publish it:

```sh
node scripts/package.mjs
node scripts/package.mjs --windows
node scripts/package.mjs --linux
node scripts/package.mjs --linux --arch arm64
node scripts/pack-npm.mjs --version 0.0.6
node scripts/check-release.mjs --package release/bungee-irci-0.0.6.tgz
npm publish ./release/bungee-irci-0.0.6.tgz --access public
```

- Publishing makes the source in the package readable by everyone, whatever GitHub shows.
- npm never lets a version number be used twice, not even after `npm unpublish`. Each new build needs the next number, and `0.1.0` stays free for `scripts/release.mjs --go`.
- npm may hold a new package until you approve it: look under **Staged Packages** on npmjs.com.
- **0.0.2 can't install Bungee any more.** Its app was a package of its own, `bungee-irci-darwin-arm64`, which is gone from npm. `npm deprecate bungee-irci@0.0.2 "Use bungee-irci@latest"` tells whoever still has it.

The parts of `npm/bungee-irci/README.md` that only one kind of package should carry stand between `<!-- npm -->` or `<!-- live -->` marks: `--repo` keeps the live ones. Links to GitHub are refused in the other kind, because they lead nowhere until the repository is public.

### Afterwards

Check from a clean folder on a Mac without Bungee: `npx bungee-irci --version`, `npx bungee-irci`, `npx bungee-irci doctor`.

## 5. Signing, later

The Mac app is ad hoc signed unless you set the names below. For people who download it, that means two things:

- macOS blocks the first launch. They open **System Settings › Privacy & Security**, scroll down and press **Open Anyway** ([Apple's steps](https://support.apple.com/en-us/102445)). Apps installed by `npx bungee-irci` are downloaded by Node, which does not mark them as downloaded, so they may not see this; the checksum is the check in that case.
- Every update looks like a new app to macOS, so Accessibility and Screen Recording have to be switched on again each time.

A Developer ID certificate with notarising removes both. The build is ready for it, so nothing in the code changes:

1. Join the [Apple Developer Program](https://developer.apple.com/programs/) ($99 a year when this was checked on 22 December 2026; an individual can join). Create a **Developer ID Application** certificate and install it in your keychain.
2. In App Store Connect, create a **team** API key and download its `.p8` file. Keep it outside this folder.
3. Package with these set:
   ```sh
   export CSC_NAME="Your Name (TEAMID)"            # as Keychain Access shows it
   export APPLE_API_KEY="$HOME/keys/AuthKey_XXXX.p8"  # the path, not the text
   export APPLE_API_KEY_ID="XXXXXXXXXX"
   export APPLE_API_ISSUER="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
   node scripts/package.mjs
   ```
   It turns on the hardened runtime with `apps/desktop/native/macos/entitlements.plist`, signs, sends the app to Apple's notary service, attaches the ticket, and then checks all of that. It stops with a reason if anything is missing. The last line it prints must say "signed with Developer ID and notarised".
4. Run `node scripts/check-release.mjs`, then open the installed app and hold ⌥ to talk once, before you upload anything.
5. People who installed an ad hoc build grant the permissions once more. After that, updates keep them.
6. Change "not notarised" in `README.md` and in the release notes text in `scripts/release.mjs`.

In CI, also set `CSC_LINK` (the certificate as a base64 `.p12`) and `CSC_KEY_PASSWORD`, and keep all of them as secrets. The workflow in this repository sets none, so its builds are ad hoc.

**Not tested:** signing with a real certificate and notarising, because the project has no Developer ID certificate yet. Tested: the settings and the checks on the result, and that Electron runs under the hardened runtime with these permissions (with the library check off, which ad hoc signing needs). The first signed build is also the first time macOS checks that the speech library carries the same signature as the app, so step 4 matters.

The Windows and Linux apps are in the npm package, and the installer says before it asks that they have not been tried on a real computer. The GitHub release has the Mac zip only. Windows builds should be signed with an Authenticode certificate once there is one; until then SmartScreen may warn, though not for files that Node downloaded.

## 6. Going public

- [ ] The README's status table is right on the day.
- [ ] `CREDITS.md` covers every adopted idea; `docs/clean-room-report.md` is from this commit.
- [ ] Make the repository public. Announce only what is verified.

## 7. Homebrew (optional)

Releases go out on npm. Skip this section unless you also want a Homebrew cask; nothing else depends on it, and the README doesn't mention that route until there is one.

Homebrew installs the Mac app with `brew install --cask <owner>/bungee/bungee`. That needs two public repositories: `<owner>/bungee` with a release holding the zip, and a tap, `<owner>/homebrew-bungee`, holding `Casks/bungee.rb`. Homebrew downloads without logging in, so do this after section 6.

`scripts/homebrew-cask.mjs` writes the cask. It reads the version from `apps/desktop/package.json` and works out the SHA-256 of `release/Bungee-<version>-mac-arm64.zip` each time it runs, so run it again after every package. `packaging/homebrew/` is laid out as a tap. The copy kept in this repository uses the placeholder `OWNER/bungee` (`node scripts/homebrew-cask.mjs --repo OWNER/bungee`). `node scripts/homebrew-cask.mjs --check` fails if the cask's version or sha256 do not match the zip.

The cask needs macOS 14 and Apple silicon, and installs `Bungee.app`. `brew uninstall --cask --zap bungee` also removes `~/Library/Application Support/Bungee`, `Bungee Playground` beside it, and the app's preferences and caches. It has no step that removes the quarantine flag: macOS asks the first time, as the cask's caveats explain.

### The one-command path

`node scripts/release.mjs --homebrew` (section 4) does everything in section 4, and before publishing to npm it also creates `<owner>/homebrew-bungee` if it does not exist, writes the cask into a temporary clone, checks it against the zip, and pushes it. It stops if a repository it needs is private. As of 25 December 2026 only the dry run had been run.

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

Done by the maintainer with Homebrew 7.0.21 on macOS 26.3. `brew audit --cask --strict` and `brew style` passed, both for the cask with the GitHub address and for the `file://` one. The install put `Bungee.app` in the given folder with its ad hoc signature intact, bundle id `app.bungee.desktop`, and the quarantine flag set. It printed the caveats. Uninstall and untap left nothing in `brew list --cask`, the Caskroom or the trust list. The app was not opened. Two side effects: the first `brew audit` installed Homebrew's own Ruby gems, and with `HOMEBREW_NO_INSTALL_FROM_API=1` it cloned `homebrew/core` (1.5 GB). If that tap was not there before, remove it with `brew untap homebrew/core`. Not tested: a download from a real GitHub release, `livecheck`, `brew upgrade`, `--zap`, and the first open and permission steps on a copy from Homebrew.

## After each release

- Move "Unreleased" in `CHANGELOG.md` under the new version.
- Update the Homebrew tap (section 7). Until then, `brew install` would fetch the old version.
- Run the benchmark (`npm run bench`) and put the new numbers in the README.
