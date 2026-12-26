# Privacy

Bungee runs on your computer. It has no account, no server of its own, no analytics and no telemetry. The only thing it sends anywhere is what a task needs, and only to the model provider you chose. If you choose a model on this computer, nothing leaves at all.

Bungee runs on macOS today. What is said here about Windows and Linux describes apps that are built, have never been run on such a computer and are not released.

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

**If you connect a coding agent** (`bungee connect`, or any agent that starts `bungee mcp`), **or choose one as Bungee's brain**, what it asks Bungee to look at goes to that agent, and from there to the model it uses, under that agent's own terms. That is the names and text of a window's controls, the names of open apps, and pictures if your screenshot setting allows them. It applies even when Bungee's own model runs on this computer. The limits in the next section hold for agents too. Nothing is sent to an agent you have not connected or chosen. `bungee disconnect` ends the first, and choosing another brain the second.

## What is never shown to any model

The gate and the code that builds each request make sure of these, so the model cannot ask for them:

- **Password and other secure fields.** They are painted black in every picture. While one has focus no picture is taken, and Bungee refuses to type into one.
- **Apps you excluded**, and a built-in list of password managers and similar apps. Bungee does not read them, picture them or name them in a request. You can add apps in Settings › Apps Bungee never sees.
- **Private browser windows** (Safari's are not recognised yet, so exclude Safari if that matters to you), operating-system permission and security prompts, and Bungee's own windows.
- A window with more controls than Bungee read gets no picture, because a password field past the cut could not be painted over.

## What is kept on your computer

Everything is in the app-data folder (`~/Library/Application Support/Bungee` on macOS, `%APPDATA%\Bungee` on Windows, `~/.config/Bungee` on Linux). The folder can be read only by you.

- **Settings**, including the model you chose and the apps you excluded.
- **API keys**, in a plain file called `keys.env` in that folder, which only your account can read (mode 600). Any program running as you could read it too. Turn on **Settings › Model › Keychain lock** to encrypt them with the operating system's secret store instead (macOS Keychain, Windows DPAPI, the Linux secret service). A key added with `bungee key --session` is held in memory only.
- **The journal** of recent tasks (the newest 50, older ones are dropped when the engine starts), so snap back can undo them: each step's target, the value before and after, and how to reverse it. Text typed into fields is in it, because snap back needs it.
- **The vault**: copies of files a task replaced, so snap back can put them back. It is trimmed at 7 days or 2 GB by default; both can be changed in Settings.
- **The speech model**, if you downloaded it (661 MB).

Bungee also holds, in memory only, the controls it saw on up to 30 screens of the newest task, so that you can report a run that went wrong. They are gone when the next task starts or Bungee quits.

## Reporting a bad run

"Report…" on the card of a task that could not be finished, the menu-bar menu, Settings › Diagnostics and `bungee report` all make the same file. **Nothing is sent anywhere.** Bungee shows you the whole text first and saves it only in a folder you pick.

- **In it:** your request in your own words, your note, each step with the name of the button or field it used, the names and places of the controls on the screens, the names of the apps, the model, and the versions of Bungee and your system.
- **Not in it:** pictures, sound, and what was written in fields, documents, lists and tables, which appear only as a length ("[12 characters]").
- **Taken out where Bungee recognises them:** email addresses, phone and card numbers, keys, file names and the rest of a web address after the site. This works by pattern and can miss something, so read the text before you pass the file on.

`bungee uninstall --data` removes the app and this folder. `bungee uninstall` without `--data` keeps your settings.

## Downloads Bungee makes

Bungee downloads something only when you ask: the speech model, from the address shown in Settings, checked against a fixed checksum; a local model, through your own Ollama (`ollama pull`); and the app itself, when `npx bungee-irci` installs it, checked against the release list's checksum. Nothing else is fetched in the background, and there is no update check.

## Checking this yourself

- Settings › What leaves shows where each kind of data goes for the current model.
- `bungee doctor` reports the model and its address. It only talks to 127.0.0.1 itself.
- The tests start the app with a network guard (`BUNGEE_TEST_NETWORK_GUARD=1`) that refuses any connection that is not to 127.0.0.1. A task with a local model ran under it with zero refused connections.
