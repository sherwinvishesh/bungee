# Changelog

All notable changes are listed here, newest first. Versions follow semantic versioning once the first release is out.

## 0.1.0 (not yet released)

The first version. What works, and how well it was checked, is in `STATUS.md`; the short form is below.

### The app (macOS)

- A command bar on a global shortcut (⌘⇧Space by default, changeable in Settings), a tray menu, and an overlay that shows what Bungee is about to do.
- Background mode, which works in an app without bringing it to the front or moving your pointer, and Drive mode, which uses the real pointer and keyboard and pauses as soon as you touch them.
- More than 30 instant commands that run with no model: scrolling, pages, tabs, zoom, back and forward, find, windows, opening and switching apps, "click <name>", "stop" and "snap back".
- One model per task, chosen in Settings or onboarding. Supported: Ollama and LM Studio on this computer, any OpenAI-compatible server, OpenAI, Anthropic and Gemini with your own key. Keys go in the system's secret store.
- Screenshots go to a model only when the window's controls cannot be read and the model can see. Password fields are painted black.
- Safety rules in code: never, always ask (send, pay, publish, delete for good, grant, accept terms, create an account, and more, in 18 languages), risk rules, and three approval levels. An approval is checked again just before acting.
- Snap back: the last task, the last step, or back to step N. It reverses text, checkboxes, switches, radios, list picks, the clipboard, apps and windows Bungee opened, minimised and full-screen windows, and file renames, moves, copies and moves to the bin. Anything that cannot be undone is said to be so before it happens.
- File tools, only inside folders you approve, with replaced files kept in a vault.
- Push-to-talk with speech turned into text on this computer (Parakeet TDT 0.6B v2 through sherpa-onnx), downloaded from Settings.
- Onboarding, Settings with "what leaves this computer", Diagnostics, and Bungee's own Playground for safe practice.

### Command line and other agents

- `bungee`: open, run, stop, status, steps, snap back, doctor, models (list, pull, probe), key, install and uninstall. `bungee models pull` asks the Ollama on this computer to download a model, after asking you.
- `npx bungee-irci`: finds the installed app, or downloads, checks and installs it for you only, without admin rights.
- `bungee mcp`: Bungee's tools for another agent (for example Claude Code or Codex) over MCP. Nothing it sends can approve an action.

### Not in this version

- Windows and Linux desktop drivers.
- Signing in with a ChatGPT plan, and the Claude Agent option. Both are off and say "not in this version".
- A managed local model download. Bungee finds Ollama or LM Studio if they are installed.
