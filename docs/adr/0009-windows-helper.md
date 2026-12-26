# ADR 0009: The Windows helper

- Status: Accepted. Built and unit-tested on a Mac. It has never been run on Windows.
- Date: 25 December 2026
- Scope: `apps/desktop/native/helper`, how it is built and packaged, and what it does differently from the Mac helper (ADR 0001)

The Linux helper came after this and shares everything here but the Windows calls (ADR 0010).

## Context

The engine sees a desktop only through `DesktopDriver`, and `HelperDriver` speaks to a native program over JSON lines. Windows needs its own such program, with the same messages. The project has no Windows computer yet, so the helper has to be written, built and tested as far as possible without one.

## Options considered

| Language | Builds from a Mac with nothing added | Its logic can be tested on a Mac | What ships |
|---|---|---|---|
| **Go** | Yes, with the ordinary compiler | Yes, the same code | One program, no runtime |
| Rust | Needs a Windows target and a linker | Partly | One program |
| C++ | Needs MinGW or the Windows SDK | No | One program |
| C# | Needs the .NET SDK | Partly | A runtime, or a much larger program |

## Decision

- **Go, with its standard library only.** There are no other packages to trust or credit. `node scripts/build-helper.mjs --windows` builds it on any system.
- **Two halves with an interface between them** (`desktop.go`). Everything that decides (what to list, what to refuse, how to press, what counts as the person's input) is plain code and runs in the tests. The Windows calls behind the interface are in the `*_windows.go` files. On any other system the program is built with a make-believe desktop instead, so the tests put the real `HelperDriver` and the real helper on two ends of a real pipe.
- **Windows UI Automation** for reading and pressing. Its interfaces are called by their place in a method table, and a wrong place calls the wrong method. So those numbers are not typed by hand: a script took them from the bindings Microsoft generates from its own metadata and compared them with the MinGW-w64 header. Automatic focus is switched off, because left on it brings an app to the front with every press.
- **`SendInput`** for keys and the pointer, each event marked with Bungee's tag. A shortcut goes out in one piece, so no modifier can stay down.
- **Low-level hooks that always pass the event on** for Esc twice, for pausing in Drive mode and for push-to-talk (Alt on its own), as ADR 0004 planned.
- **`PrintWindow`** for pictures, not Windows Graphics Capture. It gives one window by itself, which is the rule here, with no yellow frame around it. A window that comes back all black does not allow it, and counts as no picture. An app that does not know about a screen's scale draws smaller than its window is; its picture is made to fit first, so that the black boxes over password fields lie where the fields are. If the sizes don't fit together, there is no picture. WebRTC's window capturer finds the size out in the same way.
- **x64 only.** Numbers with a fraction are handed to UI Automation in a way that works on x64 and not on ARM, so sliders and scrolling would not work in an ARM build.

## Different from the Mac

- **Keys reach only the app in front.** Windows has no way to send a key to one app in the background. The helper looks that the app is in front before every few keys, and otherwise says it needs Drive mode.
- **Only the focused control can say it is a password field.** So it is asked before every batch of text, and when it can't be asked, nothing is typed. While a password field has the focus, only keys that leave it are sent.
- **A stop counts from the moment it arrives.** It covers steps still waiting their turn, and what is on its way ends at the next look. Nothing goes on after the time the engine gave it.
- **A press is never repeated.** Only the looking-up of a control is tried again. An app that answers with an error after a press may have done it, and the helper says that.
- **Every click is looked at as it lands.** Which app is under the pointer is checked before each button-down and before each drop.
- **Consoles are told by their window, not their program.** A classic console belongs to whatever runs in it, so the helper reports its text as a terminal, and the gate asks before anything is typed there. The Settings app reports which page is open, because the gate leaves privacy pages to the person.
- **Shortcuts that Windows takes for itself** (nearly all with the Windows key, Alt+Tab, Ctrl+Esc) are refused: what is typed after them would go somewhere else.
- **The person's held keys come first.** Windows adds a held Alt or Ctrl to what Bungee sends, so the helper waits until they are let go.
- **The hooks are renewed** at the start of each task, and whenever Windows has had input they did not hear. Windows can take a slow hook away without a word, and with it the Esc that stops Bungee.
- **Administrator apps are out of reach.** Windows drops input from ordinary programs to them without a word. The helper checks first and says so. Esc is not heard while such an app is in front either: use the tray or `bungee stop`.
- **No Recycle Bin.** Windows can delete for good where the bin is off or a drive has none, so file tools say there is no bin. This is not something to ship before it has been tried.
- A closed menu's commands can't be listed without opening it. Unsaved changes are not reported, which the engine takes for "maybe". Sound is not muted while talking. Native date pickers are not set as dates.

## What was checked

| Check | Result |
|---|---|
| The helper's own tests, on a Mac, with the race detector | Pass |
| The real driver and the real helper over pipes, with the make-believe desktop | Pass |
| `go vet` for Windows on x64 and ARM | Clean |
| Two independent reviews, one of the Windows calls and one of the refusals | 30 points, many proved with a test. What was wrong was fixed, with a test wherever one can run on a Mac; what only a real machine can settle is listed below |
| Fourteen of the safety rules taken out, one at a time | A test failed each time |
| 82 method positions, 248 ids and 8 pattern ids against a second source | No difference |
| Everything behind the interface: UI Automation, input, hooks, pictures, clipboard, opening apps | **Never run** |

## Consequences

- The first run on a Windows computer will find mistakes. `live_windows_test.go` is written for that moment: it makes a small window and reads, presses, types and pictures it. The CI job tries it on GitHub's own Windows machine.
- To look at first on a real machine, because documents and reasoning do not settle it: whether a press on an old-style button lands while its app is behind others, and leaves it there; whether Esc is heard after sleep and under load; pictures with a black box over a password field on a screen scaled to 150 %; and moving a window between screens of different scale.
- The Windows app is packaged into `release/windows`, away from the Mac release, until someone has tested it.
