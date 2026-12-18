# Privacy

Bungee runs on your computer. It has no account, no server of its own, no analytics and no telemetry. The only thing it sends anywhere is what a task needs, and only to the model provider you chose. If you choose a model on this computer, nothing leaves at all.

## What leaves your computer

| What | With a model on this computer (Ollama, LM Studio) | With your own server | With a cloud provider (OpenAI, Anthropic, Gemini, an OpenAI-compatible service) |
|---|---|---|---|
| What you ask | Stays on this computer (127.0.0.1) | Sent to your server | Sent to that provider |
| Names and text of the controls in the window Bungee is working in | Stays on this computer | Sent to your server | Sent to that provider |
| A picture of that window | Stays on this computer | Sent to your server | Sent to that provider, **only** when the list of controls is too thin to work from and the model can see. Turn it off in Settings › What leaves |
| Your voice | Never leaves. Turned into text on this computer while you hold the talk key; the recording is not saved | Same | Same |
| Your API key | Not needed | Sent only to the server you set | Sent only to that provider, as its documentation requires |
| Files in folders you approved | Their names, when a task lists them. Never their contents | Same | Same |
| Anything about you, your machine or how you use Bungee | Never | Never | Never |

Settings shows this table for the model you have chosen, with the address it talks to.

## What is never shown to any model

The gate and the code that builds each request make sure of these, so the model cannot ask for them:

- **Password and other secure fields.** They are painted black in every picture. While one has focus no picture is taken, and Bungee refuses to type into one.
- **Apps you excluded**, and a built-in list of password managers and similar apps. Bungee does not read them, picture them or name them in a request. You can add apps in Settings › Apps Bungee never sees.
- **Private browser windows**, operating-system permission and security prompts, and Bungee's own windows.
- A window with more controls than Bungee read gets no picture, because a password field past the cut could not be painted over.

## What is kept on your computer

Everything is in the app-data folder (`~/Library/Application Support/Bungee` on macOS, `%APPDATA%\Bungee` on Windows, `~/.config/Bungee` on Linux). The folder can be read only by you.

- **Settings**, including the model you chose and the apps you excluded.
- **API keys**, in the operating system's secret store (macOS Keychain, Windows DPAPI, the Linux secret service) through Electron's `safeStorage`. Not in a plain file. A key added with `bungee key --session` is held in memory only.
- **The journal** of recent tasks (the newest 50, older ones are dropped when the engine starts), so snap back can undo them: each step's target, the value before and after, and how to reverse it. Text typed into fields is in it, because snap back needs it.
- **The vault**: copies of files a task replaced, so snap back can put them back. It is trimmed at 7 days or 2 GB by default; both can be changed in Settings.
- **The speech model**, if you downloaded it (661 MB).

`bungee uninstall --data` removes the app and this folder. `bungee uninstall` without `--data` keeps your settings.

## Downloads Bungee makes

Bungee downloads something only when you ask: the speech model, from the address shown in Settings, checked against a fixed checksum; a local model, through your own Ollama (`ollama pull`); and the app itself, when `npx bungee-irci` installs it, checked against the release list's checksum. Nothing else is fetched in the background, and there is no update check.

## Checking this yourself

- Settings › What leaves shows where each kind of data goes for the current model.
- `bungee doctor` reports the model and its address. It only talks to 127.0.0.1 itself.
- The tests start the app with a network guard (`BUNGEE_TEST_NETWORK_GUARD=1`) that refuses any connection that is not to 127.0.0.1. A task with a local model ran under it with zero refused connections.
