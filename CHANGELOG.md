# Changelog

All notable changes are listed here, newest first. Versions follow semantic versioning.

## 0.1.0 (25 December 2026)

The first version. What works, and how well it was checked, is in the README's status table; the short form is below.

### The app (macOS)

- A small pill at the bottom centre of the screen. Hold ⌥ (Option) on its own from any app to talk: three bars while it listens, then what it heard, then what it is doing. Click it, or press the global shortcut (⌘⇧Space by default, changeable in Settings), to type. The pill opens into the step timeline and Stop. It never takes the keyboard from the app you are using. Also a tray menu, and an overlay that shows what Bungee is about to do.
- Background mode, which works in an app without bringing it to the front or moving your pointer, and Drive mode, which uses the real pointer and keyboard and pauses as soon as you touch them. Moving the mouse only delays the next action; it does not start the thinking again.
- More than 30 instant commands that run with no model: scrolling, pages, tabs, zoom, back and forward, find, windows, opening and switching apps, "click <name>", "stop" and "snap back".
- Menus are read and used by name, a slow button is never pressed twice, and a spoken word that sounds like an open app ("crown" for Chrome) is taken as that app.
- A misheard word is also compared with the words on the screen, but never to decide who something is sent to. The model thinks a little before each step, a greyed-out button is given a moment to wake up, and a wait ends as soon as the screen is ready.
- One model per task, chosen in Settings or the set-up guide. Supported: Ollama and LM Studio on this computer, any OpenAI-compatible server, OpenAI, Anthropic and Gemini with your own key. Keys are kept in `keys.env` in Bungee's app-data folder, readable only by you, so there is no password prompt; the Keychain lock is an option in Settings.
- Screenshots go to a model only when the window's controls cannot be read and the model can see. Password fields are painted black.
- Safety rules in code: never, always ask (send, pay, publish, delete for good, grant, accept terms, create an account, and more, in 18 languages), risk rules, and three approval levels. An approval is checked again just before acting. Press Y to allow or N to refuse, so no mouse is needed; a Y in the middle of typing doesn't count, and with spoken replies on, Bungee reads the question aloud. Enter also asks first when it follows typing in a box Bungee can't read, because that box may be a terminal.
- While it types, Bungee looks before each key at where it would land. It stops if a password field takes the keyboard, another app comes to the front, or you stop it. A button that disappears when pressed is never looked for and pressed again.
- Snap back: the last task, the last step, or back to step N. It reverses text, checkboxes, switches, radios, list picks, the clipboard, apps and windows Bungee opened, minimised and full-screen windows, and file renames, moves, copies and moves to the bin. Anything that cannot be undone is said to be so before it happens.
- When a task can't be finished, a card says what was done, what was tried and what is left, with three choices: Try another way, Snap back, or I'll take it from here.
- The model picker shows what the chosen model achieved in Bungee's own tests, once those numbers are published, and Bungee says so when a task runs longer than that model usually manages. It never switches model by itself.
- "Report a bad run" saves a file you can read first, without the text you wrote, pictures or anything sent.
- File tools, only inside folders you approve, with replaced files kept in a vault.
- Push-to-talk with speech turned into text on this computer (Parakeet TDT 0.6B v2 through sherpa-onnx), downloaded from Settings.
- A set-up guide opens after every new install: two switches, a model, your voice, four practice jobs you can skip, and what to remember. The switches, the model and the voice have to work before the next step, it picks up where you left it, and "Set up Bungee again…" in the menu bar opens it any time. After an update it shows only the switches macOS turned off.
- Only one Bungee runs at a time. A development build makes way for the installed app, so one spoken request is never done twice.
- A press on a place in a map, a game or a drawing goes to that very place. Before, it went to the middle of whatever carried the name. Bungee then looks at where it landed before it presses the button that submits it, and after a few corrections it goes on.
- Two pictures in one window are told apart by where they are, so a street photo called "Map" is not taken for the map beside it. Adverts that load late no longer make Bungee think the page is well described, and one picture that can't be taken no longer ends pictures for the task.
- Y and N answer everything Bungee waits for: a yes-or-no question, an offer to try another way or use the real pointer, and a pause. The first letter of a word you type is still a word.
- A picture for what has no list: maps, games and drawings are looked at, and the model can ask to look. After the same few steps go round without getting anywhere, Bungee says so to the model and shows it the screen.
- After a click on a link, Bungee waits for the page and says which one opened, so it doesn't search for something it has just clicked.
- A button whose name fills in while it is being pressed (a price that loads) is recognised as the same button.
- A task that takes longer than eleven minutes reports how it ended. Before, the app stopped listening after eleven, while a task may take thirty.
- Settings with "what leaves this computer", Diagnostics, and Bungee's own Playground for safe practice.
- After a key is saved, setup and Settings send one tiny request to the provider, so a wrong key or an account with no credit shows at once. If the provider can't be reached, they say the key couldn't be checked, not that it works.

### Command line and other agents

- `bungee`: open, run, stop, status, steps, snap back, doctor, models (list, pull, probe), key, install and uninstall. `bungee models pull` asks the Ollama on this computer to download a model, after asking you.
- `bungee selftest`: ten practice tasks on Bungee's own pages with your model, and what to expect from it.
- `bungee report`: the same report of a bad run from the command line.
- `npx bungee-irci`: finds the installed app, or installs it for you only, without admin rights. One package has the app for Mac, Windows and Linux: Bungee's own files are in it, and Electron and the speech library are downloaded from where they are published. The app is put together on your computer and every file is checked, so it is byte for byte the one that was built. On Windows and Linux it gets an entry in the Start menu or the app menu.
- A Mac build can be signed with an Apple Developer ID and notarised by setting environment variables (`RELEASING.md`, section 5). Updates signed by the same maker keep the person's permission switches. Not yet tried with a real certificate.
- `bungee connect claude-code`, `codex` or `antigravity`, or **Connect** in Settings: type in that agent, and Bungee does it. The agent leads the job in the place of Bungee's model: it is shown the same screen, with a picture when the controls are too thin, sends several steps at once, and is held to the same checks. The whole job is one task with one snap back. Bungee opens by itself when the agent needs it, Escape in the agent stops it, and new words you say to Bungee reach the agent before its next step. The agent runs a copy of the command in Bungee's own folder, so it needs neither npx nor a Node it can find by itself.
- `bungee model codex`, `claude-code` or `antigravity`, or the same choice in Settings and the set-up guide: ask Bungee, and the agent you have does the thinking, with its own sign-in, Bungee's tools and nothing else. Claude Code runs this way on an API key or a company cloud account only, because Anthropic doesn't let other apps run on a Claude plan.
- `bungee mcp`: nine tools for any other agent, over MCP: `begin`, `act`, `do_task`, `look`, `list_apps`, `result`, `stop`, `snap_back` and `status`. They replace nineteen single-step ones, each of which was a task of its own; in Codex those showed the model a status and not the screen. Nothing an agent sends can approve an action. What takes longer than an agent waits is answered in time and finished with `result`.

### Install and release

- `node scripts/release.mjs` publishes in one go: the apps for all three systems, a check that what an install downloads is there, the GitHub release, then `bungee-irci` on npm. `--homebrew` also writes a tap. It is a dry run unless you pass `--go`, and it packages again when the zip is older than the code that goes into it.
- A Homebrew cask written from the release zip (`packaging/homebrew/`).
- A chosen Ollama model that is not downloaded is now shown as a problem (in the bar, Settings and `bungee doctor`) instead of as ready.
- Settings › Permissions has a **Reset** button. An unsigned build is a new app to macOS after every rebuild or upgrade, so an old Accessibility switch can be on while the new copy is denied; Reset clears Bungee's old entries so macOS asks again.
- macOS's own permission request is shown once per build; after that the button only opens the right System Settings pane, so the two no longer pile up.
- `bungee uninstall` takes Bungee off the lists in Privacy & Security before it removes the app, and forgets that the app already asked, so a reinstall starts clean. `bungee install` does the same when a different build replaces the one installed. Neither touches the lists for a chosen install folder (`BUNGEE_INSTALL_DIR`).
- Packaging removes the unpacked `Bungee.app` once the zip is made, so Spotlight no longer lists a second Bungee from inside the project.

### Checks

- `npm run bench` and `bungee bench`: 44 tasks on the test desktop, some of them in a stand-in browser, with results written on your machine to `docs/bench/RESULTS.md`, along with the places where Bungee fails. Requests take the bar's route, so a short command runs without the model only when its target is on screen.
- `npm run clean-room`: compares Bungee's code, names, comments, wording and file hashes with the reference projects studied during design.
- `npm run test:screen`: every test that drives the real screen, after one hands-off notice, with a summary at the end. It includes a snap-back test with a whole model task when a cloud key is set.
- The engine checks a sum the request asks for is on the screen before it says done, and says which buttons it pressed when the result is wrong.
- The model states the task's goal on its first turn, and Bungee shows it that goal on every turn after.
- When the model fills a field and presses Enter in one reply, the key goes to that field and the safety check judges that field, not whatever had focus before. Filling a field also gives it keyboard focus, as a click would.
- Enter in a browser's own address or find bar runs without asking. Enter in a one-line field on a web page or in another app still asks in Smart.
- Opening an app matches the words of its name against installed and running apps ("chrome" finds Google Chrome), with no list of nicknames. A request that is not an app name ("open new chrome tab") goes to the model.
- The bar and its overlay no longer get a system shadow or rounded frame around their transparent windows, and the idle top line is gone, so the panel has one border.
- A task acts in the app and window you were using. When Bungee's bar is in front, the model is told which app and window that was and is shown it, instead of the window highest on screen (which sent "go to 2:30 of the video" to a different browser).
- A private browser window is recognised by its title or by Chrome's, Brave's and Edge's toolbar badge, and is not described or pictured. Safari's private windows are not recognised yet.
- `set` puts a slider, stepper or video seek bar at an exact value in one step. The screen shows the model a slider's range and its own wording ("0:38 of 6:45"); the helper sets the value, steps it with the slider's own increment, or in Drive mode clicks along the bar, and reads it back each time. Snap back puts it close to where it was.
- In Drive mode a resting hand's jitter no longer pauses a task: the pointer has to travel 12 points. Clicks on Bungee's own windows, and typing in its bar, do not pause it either. Esc still counts everywhere.
- A time in a request ("2:30 in this video") is no longer read as a number of things to count.
- Two requests sent at once (a double Enter, or the bar and a connected agent together) are decided one at a time: the first starts the task and the second steers it, instead of failing or starting a second task. "stop" is never held back. "Switch to Drive and try again" runs the words that started the task.
- The ⌥ talk key ignores ⌥ held with a mouse button down (an ⌥-click or drag) and while a password field has the keyboard. When talking can't start (no speech model, microphone denied), Bungee says why only when ⌥ is let go on its own, so ⌥E and the like stay silent. If the engine stops mid-hold, the microphone closes.
- `go` opens a web address in one step, in the browser you are using, instead of typing it into the address bar and pressing Enter. If it was the wrong page, say so. An address that carries your data out (an email address, a code from the screen, a lot of text) asks first, however it is split up.
- While a task runs, the newest words win: they correct the task or replace it, and the pill shows them. Words said while a short command finishes wait for it instead of being lost.
- When you use the mouse or keyboard in Drive mode the pill says "Paused: while you use the Mac" and carries on by itself when you stop, or at once from its Continue button. It no longer shows the step it was on ("Press enter"), which read like an order.
- The pill says what Bungee is doing ("Going to youtube.com", "Pressing enter").
- Closing a browser window always asks first, also when its close button has no name, and the model is told never to close a window to get to another one or to another profile.
- A slider or video that lands next to the asked value counts as done. Bungee no longer asks to be shown what to do: when a step changes nothing it tries another way, and after three such tries it says plainly that it could not.
- Spoken requests are marked as heard, so the model allows for misheard names ("fandingo" for Fandango).
- The computer's audio is made ready when Bungee starts, without opening the microphone, so the first words after a launch are not lost.
- On screen Bungee draws one small dark arrow with its name, which glides to where it clicks or types and fades. The coloured frame and label are gone, and a key press draws nothing.
- While you hold ⌥ to talk, what the computer is playing is muted, so a video's words are not taken for yours. The sound comes back when you let go, if Bungee stops, and after 30 seconds whatever happens.

### Review before the launch (27 December 2026)

Six reviewers each took one part of Bungee and tried to break it. What they found is fixed, and their tests stay in the suite (2,481 tests, from 1,530).

- **Enter and the button it presses.** Enter presses a window's default button wherever the focus is, and Bungee now judges it that way. Before, Enter was let through unasked when a Send, Pay, Delete or Publish button was the default and the focus was not reported, sat on a checkbox, or the window was not a dialog. The same goes for Enter in a web form whose only button is one of those, for Enter or Space with Shift or Option held, and for a line break or a space typed at a button.
- **A yes is for the control it was asked about.** If the focus moves from Send to Pay while you decide, Enter is not pressed.
- **Saying no ends `bungee run` with exit code 4**, as the help text always said. Before, it ended with 1. A short command says "You said no to clicking "Send", so it was not done." The result carries `refused`, and an agent using `do_task` is told when one step of a finished task was turned down.
- **Snap back.** A record cut short by a crash no longer swallows the start of the next task, which made snap back rewind the task before it. A step the app was too slow to confirm is kept as "not known" and checked, not written off as failed. Snap back no longer says everything is back as it was when nothing could be put back.
- **Stop.** A stop that arrives while Bungee is finding the app for a step keeps that step from being sent. The stop summary uses the timeline's words ("Filled in "Traveller""), not the model's ("fill e1").
- **Honest endings.** A step that was turned down every time is no longer said to have "done nothing".
- **Command line.** `--preview` on a command that has no preview (`snap-back`, `uninstall`) is refused as wrong usage; before, the word was ignored and the real thing done. Escape sequences in a button's name or a model's words are taken out before they reach the terminal. `bungee model test` honours `--timeout`, a very large `--timeout` no longer ends after a millisecond, and `show`, `hide`, and a declined `install` or `uninstall` answer in JSON when asked to.
- **Models.** A key check that runs out of time says the key could not be checked, not that it works. A server error that mentions a "context" is no longer taken for a request that was too long. The key in use is taken out of any message a server sends back, whatever it looks like. A reply that can't be read is reported as the server's problem, not as "Stopped". A gateway's error page or raw JSON is never pasted into a message. An expired Gemini key is a key problem. The model test reads a refused tool as "no tools".
- **Voice.** A speech model that would not load can be removed and downloaded again; before, push-to-talk stayed off until Bungee was restarted. The message is one sentence, not the library's settings.
- **Doctor** says a permission "could not be read" when the helper is not running, not "Off".
- **Codex as the brain.** Bungee asks the installed Codex which switches it knows before starting it, and refuses to start one whose shell it can't take away.
- **Release check.** 20 checks, up from 16: a changed speech library is refused, and removing Bungee leaves its neighbours and your settings alone.
- **A second review, of the fixes themselves.** Two more reviewers read the changes above and found what they had missed:
  - *Keys.* A key that follows another step in the same reply is judged on a fresh look (Tab then Space no longer presses a button the first look did not have in focus). Enter in a page's field is judged against the buttons that follow it, since most pages do not say which one it presses. A Tab inside typed text with a space or line break after it always asks. `fill` aimed at a button, Ctrl held with Enter or Space, and Space in a dialog that does not say where its focus is are judged as presses too. A page's own default button is no longer taken for the window's.
  - *The question.* It names the button a key would press, and a yes holds for that button at that place only.
  - *Refusals.* A step you said no to and later allowed is not reported as refused. A step the rules forbid is reported when the rest of the task was done. An agent is told who said no.
  - *Snap back.* A step the app never confirmed is taken back only when the screen reads exactly as that step would have left it; otherwise what is there is left alone, since it may be yours. An app that was slow to open is no longer said to be "put back". The timeline lists such a step as one that "may have" happened.
  - *Models.* A refusal's reason is read from the answer itself, so servers that list what is wrong with each field are understood, and a refused option is still left out on the next try. A sentence with brackets or quotes in it is shown whole.
  - *Command line.* A carriage return or a direction-changing character in a page's words can't rewrite a printed line. `--timeout` on `bungee model test` reaches the test itself.
- **A slow look at the screen.** When reading the screen takes too long or comes back unreadable, Bungee waits a third of a second and looks once more before it gives up and offers to try again. It never looks again after a stop, and never more than twice.
- **A wrong server address is not a missing model.** A 404 that does not name the model now says there is no model server at that address and where to change it, with what a right address looks like for servers whose address you type. It is not tried again, and the model test stops at once instead of finding the model to have no eyes.
- **`--json` answers every time.** Wrong usage is `{"error":"usage","message":"…"}` on standard output, still with exit code 2, and `--version` and `--help` answer in JSON when asked to.

### After the first test of the published package (27 December 2026)

- **A press on a map in a full-screen browser landed somewhere else.** macOS added the browser's toolbar, which is a window of its own in full screen, to the picture Bungee takes of the page. Everything in that picture was then about an eighth smaller than Bungee took it to be, so a place the model read off it was pressed up to 179 points away on a 1512-point screen. On a map, every press missed, and the model went on correcting a pin that never landed where it aimed. The same happened to any window with a menu or a second window hanging outside it. The picture is now of the window alone. Measured on a real screen with a window of coloured squares at known places: within one point, with and without a second window attached. In the npm package from 0.0.6.
- **No picture at all of a full-screen window, when the app had two.** Bungee told an app's windows apart by their frame. Two full-screen windows have the same frame, each on a desktop of its own, and Bungee could take the one on the other desktop, of which no picture can be taken. The model then worked without seeing the page and pressed the middle of the map. Bungee now asks the system which window it is, and where the system does not say, it takes the window that is on the screen. In the npm package from 0.0.6.
- **A long task forgot how it began.** Only the request and the newest ten turns reach the model, so that a long task does not cost more with every step. Nothing said what had been done before those turns. A model asked to open a tab, go to a page and work on from there got three pages along, then opened a new tab and began again, every ten to sixteen steps. Bungee now keeps its own record of every step and of the window each one led to, and gives it to the model once turns have dropped out, with the words to carry on from where it ends and not to begin again. Checked on the make-believe desktop; not yet measured with a real model. In the npm package from 0.0.6.
- **Claude refused every request.** Bungee's requests to Anthropic had never met its servers: no key was at hand when they were written, so their tests replayed made-up answers. The first real task found three faults at once, and each alone ends a task in its first second. Bungee set a temperature, which Claude's current models refuse. It asked for thinking to be switched off, which Claude Sonnet 5.6 cannot do. And the format it gave for the reply held a limit Claude's API does not know (`maxItems`) and, for Claude Haiku 5.5, more optional fields than that model allows (26 against 24). The check of a newly saved key was refused in the same way, and a refusal there is not counted against the key, so nothing warned of it. Bungee now sets no temperature and gives the format in the form Anthropic's own helper makes of it. When a model refuses a part of a request that Bungee can do without, the request goes again without that part and the refusal is remembered for that model, so no list of what each model takes has to be kept right: Haiku works without the format, Sonnet with it and with a little thinking. Checked against Anthropic itself on 27 December 2026 with both models: the live tests pass (5 of 5 each), and on the bench's make-believe desktop Haiku finished 44 of 44 tasks and Sonnet 8 of 8, one run each. Not yet tried on a real screen. In the npm package from 0.0.6.
- **Gemini has the same net.** Its requests have not met Google's servers either: there is still no key here. A Gemini model that refuses the reply's format, the thinking setting or the temperature now gets the request again without that part. Checked against a stand-in server only.

### Not in this version

- Windows and Linux. Both apps are written and build, and have never been run on a Windows or Linux computer, so no release has them (`docs/setup/windows.md`, `docs/setup/linux.md`).
- Signing in with a ChatGPT plan, and the Claude Agent option. Both are off and say "not in this version".
- A managed local model download. Bungee finds Ollama or LM Studio if they are installed.
