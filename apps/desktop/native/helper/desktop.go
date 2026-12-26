// The line between what Bungee decides and what the system does.
//
// Everything that decides (what to list, what to refuse, how to press) is written against the two
// interfaces here and runs on any system, so it is tested where Bungee is developed. The calls
// behind them are in the *_windows.go and *_linux.go files. fake.go stands in for them in the tests.
//
// Every length and place on this side of the line is in the screen's own pixels. Points, which is
// what the engine speaks, exist only in space.go and in the messages.

package main

import (
	"errors"
	"image"
)

type Pt struct{ X, Y float64 }

type Rect struct{ X, Y, W, H float64 }

func (r Rect) Empty() bool     { return r.W <= 0 || r.H <= 0 }
func (r Rect) Right() float64  { return r.X + r.W }
func (r Rect) Bottom() float64 { return r.Y + r.H }
func (r Rect) Middle() Pt      { return Pt{r.X + r.W/2, r.Y + r.H/2} }
func (r Rect) Has(p Pt) bool {
	return p.X >= r.X && p.Y >= r.Y && p.X < r.Right() && p.Y < r.Bottom()
}

// Cut is the part of r that lies in o. Empty when they do not meet.
func (r Rect) Cut(o Rect) Rect {
	x, y := max(r.X, o.X), max(r.Y, o.Y)
	w, h := min(r.Right(), o.Right())-x, min(r.Bottom(), o.Bottom())-y
	if w <= 0 || h <= 0 {
		return Rect{}
	}
	return Rect{x, y, w, h}
}

// Join is the smallest rect around both. An empty one adds nothing.
func (r Rect) Join(o Rect) Rect {
	if r.Empty() {
		return o
	}
	if o.Empty() {
		return r
	}
	x, y := min(r.X, o.X), min(r.Y, o.Y)
	return Rect{x, y, max(r.Right(), o.Right()) - x, max(r.Bottom(), o.Bottom()) - y}
}
func (r Rect) Meets(o Rect) bool { return !r.Cut(o).Empty() }
func (r Rect) Covers(o Rect) bool {
	return r.X <= o.X && r.Y <= o.Y && r.Right() >= o.Right() && r.Bottom() >= o.Bottom()
}

type Display struct {
	ID      string
	Pixels  Rect
	Scale   float64
	Primary bool
}

// Handle names a top-level window.
type Handle uintptr

type Window struct {
	ID    Handle
	Owner Handle
	// PID is the process of the app itself. A Store app's window belongs to a frame process; this is the app inside it.
	PID int
	// Exe is the program's file name in lower case: "notepad.exe". The engine's safety lists know apps by it.
	Exe string
	// Also is every other name the system has for the app. The safety lists look at all of them: a menu entry
	// with a name of its own must not hide a password manager behind it.
	Also  []string
	App   string
	Title string
	Class string
	// Rect is the window as it is seen, without the invisible border Windows keeps around it.
	Rect       Rect
	Minimized  bool
	FullScreen bool
	// Enabled is false while a dialog of the window has to be answered first.
	Enabled bool
	// Popup is a menu, a list or a bubble: a window with no frame of its own.
	Popup bool
	// Dialog is a window that asks something on behalf of another.
	Dialog bool
}

// Can is what a control says can be done with it.
type Can uint16

const (
	CanInvoke Can = 1 << iota
	CanToggle
	CanValue
	CanRange
	CanExpand
	CanSelect
	CanScroll
	CanText
)

func (c Can) Has(x Can) bool { return c&x != 0 }

// Unknown stands for a state a control does not tell.
const Unknown = -1

const (
	Collapsed     = 0
	Expanded      = 1
	PartlyOpen    = 2
	NothingToOpen = 3
)

// Info is what is read of every control. It has no field for a value on purpose: a value is asked
// for on its own (Node.Value), and only once it is known that the control is not a password field.
type Info struct {
	Type      int
	Name      string
	Help      string
	Class     string
	Framework string
	ID        string
	Aria      string
	Rect      Rect
	Enabled   bool
	Focused   bool
	Password  bool
	// MayHide: an empty field of an app that does not say whether it hides what is typed.
	MayHide bool
	// Offscreen is what the app itself says: scrolled out, folded away or covered by its own box.
	Offscreen bool
	Dialog    bool
	ReadOnly  bool
	// Bare is a piece of text that never has anything in it.
	Bare bool
	// Return is set for a dialog's default button.
	Return   bool
	Can      Can
	Toggle   int
	Expand   int
	Selected int
	ScrollsV bool
	ScrollsH bool
	Window   Handle
	PID      int
}

// Why an app did not do what it was asked.
var (
	// errGone: the control is no longer there.
	errGone = errors.New("gone")
	// errSlow: no answer in time. The app may well have done it.
	errSlow = errors.New("slow")
	// errSecret: it turned out to be a password field. Nothing was left in it.
	errSecret = errors.New("password field")
	// errGreyed: the control is switched off.
	errGreyed = errors.New("greyed out")
	// errNo: the control does not do that. Nothing happened.
	errNo = errors.New("not done")
	// errUnsure: an error that does not say whether it happened.
	errUnsure = errors.New("unsure")
)

type Scroll struct {
	// How far down and across, in percent of what can be scrolled. Negative when it can't be.
	V, H float64
	// How much shows at once, in percent of the whole.
	ViewV, ViewH float64
	CanV, CanH   bool
}

// Node is one control in another app.
type Node interface {
	// Info is what was read when the node was found.
	Info() Info
	// Fresh reads it again. False when it is gone.
	Fresh() (Info, bool)
	Children() []Node
	Parent() Node
	// Value is never called for a password field.
	Value() (string, bool)
	Range() (now, lo, hi float64, ok bool)
	// Caret is the selection in a text, counted in UTF-16 units with every line break as one.
	Caret() (start, end int, ok bool)
	Scroll() (Scroll, bool)

	Invoke() error
	Toggle() error
	Select() error
	Expand() error
	Collapse() error
	SetValue(string) error
	SetRange(float64) error
	// ScrollTo takes percentages; a negative one is left as it is.
	ScrollTo(h, v float64) error
	Focus() error
	// ReplaceSelection puts text where the caret is, the way typing would. Only native edit boxes know how,
	// and one with a single line refuses a line break.
	ReplaceSelection(string) error
	Release()
}

type Key struct {
	VK   uint16
	Char uint16
	Up   bool
	// Extended is set for the keys Windows wants marked: arrows, Home, End, Delete and their like.
	Extended bool
}

type MouseKind int

const (
	MouseMove MouseKind = iota
	LeftDown
	LeftUp
	RightDown
	RightUp
	WheelV
	WheelH
)

type Mouse struct {
	Kind MouseKind
	At   Pt
	// Lines is for the wheel: positive is up, or right.
	Lines int
}

type App struct {
	PID  int
	Exe  string
	Name string
	Also []string
	// Launch is how Windows starts it, for an installed app.
	Launch string
}

type Browser struct {
	Exe     string
	Name    string
	Default bool
}

type Clipboard struct {
	Text  *string
	Other []string
	Stamp string
}

// Desktop is one signed-in person's screen, keyboard, pointer and apps.
type Desktop interface {
	Start(events Events) error
	// Enter is called once on each thread that will use the desktop.
	Enter()
	// Stop puts back what Start changed on the computer.
	Stop()
	System() string
	// Kind is "windows" or "linux": which rules hold here (rules.go).
	Kind() string
	// Limits is what this desktop does not allow at all.
	Limits() Limits
	Displays() []Display
	// Locked: the screen is locked, or a system prompt has taken it over.
	Locked() bool
	// Windows lists what the person can see or bring back, the one on top first.
	Windows() []Window
	Foreground() Handle
	// ProcessOf is the app behind any window, listed or not. 0 when there is none.
	ProcessOf(Handle) int
	AppOf(pid int) (App, bool)
	// OwnerAt is the app whose window would take a click at a point.
	OwnerAt(Pt) (pid int, ok bool)
	// Elevated: the app runs as administrator and Bungee does not, so Windows drops what Bungee sends it.
	Elevated(pid int) bool

	Root(Handle) Node
	Focused() Node
	NodeAt(Pt) Node

	Activate(Handle) bool
	Close(Handle) bool
	Move(Handle, Rect) bool
	Minimize(Handle, bool) bool
	SetFullScreen(Handle, bool) bool

	// Keys and Point carry Bungee's tag, so the listener can tell them from the person's.
	Keys([]Key) bool
	Point([]Mouse) bool
	Pointer() Pt
	// LetGo sends a key-up for every modifier Bungee pressed and Windows still has as down.
	LetGo()

	// Picture is one window, by itself, whatever lies over it.
	Picture(Handle) (*image.RGBA, Rect, error)

	Clipboard() (Clipboard, error)
	SetClipboard(string) error

	Installed() []App
	Open(App) error
	Browsers() []Browser
	OpenURL(exe, url string) error
	OpenFolder(path string) error
	OpenSettings(pane string) bool

	// Watch counts what changes in an app until it is stopped.
	Watch(pid int) Watch
	// Taken: something else has the whole keyboard, such as a menu, a dialog of the desktop itself or a lock
	// screen. What is typed now goes there, whichever app is in front.
	Taken() bool
	// Held is whether a key is down right now, whoever pressed it.
	Held(vk uint16) bool
	// Listen switches the hooks for the person's keyboard and pointer on or off. Asked again while they are
	// on, it renews them.
	Listen(on bool) bool
}

type Watch interface {
	// Seen is how many changes there were, and when the last one was.
	Seen() (events int, last float64)
	Stop()
}

// Events is where the desktop reports what the person does. Each call has to return at once.
type Events interface {
	Key(vk uint16, down, ours bool)
	Button(down, ours bool, at Pt)
	Moved(ours bool, at Pt)
	Wheel(ours bool)
	Front(Handle)
}
