# Bungee on macOS: setup and first launch

Bungee needs macOS 14 or later. It was built and tested on an Apple silicon Mac (M2 Pro, macOS 26.3); the packaged build is for the Mac it is built on (arm64 here), and an Intel build has not been made or tested.

## 1. Install

**With npm** (Node.js 22.12 or later):

```sh
npx bungee-irci
```

It looks for Bungee in `~/Applications` and `/Applications`. If it is not there, it says what it will download, how big it is and from where, and asks first. Then it downloads the zip, checks its SHA-256 against the release list, and installs `~/Applications/Bungee.app` for you only, with no admin password. A file whose checksum does not match is refused and nothing is installed. There is no public release yet, so for now point it at a release you built (`--release ./release`) or build from source.

**From source** (Node.js 22.12 or later, git and the Xcode command line tools):

```sh
git clone https://github.com/sherwinvishesh/bungee.git bungee && cd bungee
npm ci
npm run setup
node scripts/package.mjs
node packages/cli/dist/bungee.cjs install --release ./release
```

`npm run setup` builds the `bungee` command at `packages/cli/dist/bungee.cjs`. `node scripts/package.mjs` writes the app's zip and its release list to `release/`. The last line checks the zip against that list and installs `~/Applications/Bungee.app` for you only.

## 2. The first launch

The app is signed ad hoc, not by a registered developer, so macOS may say it "cannot be opened" or "cannot verify the developer" when you open a copy you downloaded through a browser. To open it anyway:

1. Open **System Settings › Privacy & Security**, scroll to the message about Bungee, and click **Open Anyway**. On macOS 15 and later this is the way that works.
2. On macOS 14 you can also Control-click `Bungee.app` in Finder and choose **Open**, then **Open** again.

You only need to do this once. A copy installed by `npx bungee-irci` is downloaded by Node, which does not mark files as downloaded, so this question may not appear; the checksum was the check.

The first launch after an install can take about 30 seconds before anything appears: macOS checks a new app bundle before it starts it. Later launches take under half a second here.

## 3. Permissions

Onboarding walks you through these and shows each one's state live. You turn the switches on yourself; Bungee only opens the right pane.

| Permission | Why | Without it |
|---|---|---|
| **Accessibility** | To read the names of controls and to click and type | Bungee cannot act at all |
| **Screen Recording** | To take a picture of a window when its controls cannot be read | Bungee works from the list of controls only, which is enough for most apps |
| **Microphone** | Push-to-talk, only while you hold the talk key | Typing still works |

From a terminal: `bungee permissions` shows them, and `bungee permissions open accessibility` (or `screen-recording`) opens the pane. Grants are tied to the app's signature, so a new build signed differently needs them again.

## 4. Choose a brain

Onboarding asks where the model runs:

- **On this computer.** Install [Ollama](https://ollama.com) or LM Studio, then pull a small vision model, for example `ollama pull qwen3-vl:2b-instruct` (about 2 GB). Bungee finds the server on 127.0.0.1, and nothing leaves your computer.
- **My API key.** Paste a key for OpenAI, Anthropic or Gemini. An API key is saved in `keys.env`, a plain file in Bungee's own data folder that only your account can read (mode 600). A lock in Settings keeps it in the macOS Keychain instead.
- **My own server.** Any OpenAI-compatible address.

## 5. A first task

Open the Playground from onboarding or the tray (`bungee playground --scene form`), press ⌘⇧Space, and type:

> fill in the sign-up form in the Playground

Then type `snap back` to put everything back. Creating the account asks you first, as does anything that sends, pays, publishes or deletes.

## Check it

```sh
bungee doctor
```

It checks the system, the data folder, disk space, the app, the helper, permissions, the model, key storage, the local model server and push-to-talk, and says how to fix each problem.

## Remove it

```sh
bungee uninstall          # removes the app, keeps your settings
bungee uninstall --data   # also removes settings, the journal and the speech model
```
