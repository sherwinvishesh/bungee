//go:build linux || onmac

// The X11 half against a real X server, one that draws into memory only (Xvfb). A second connection plays
// the app, the window manager and the person. Only when asked for, with a server made for it:
//
//	BUNGEE_X_TEST=1 xvfb-run go test -run X11 .

package main

import (
	"fmt"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jezek/xgb"
	"github.com/jezek/xgb/composite"
	"github.com/jezek/xgb/xproto"
	"github.com/jezek/xgb/xtest"
)

// wrote is what the helper was told of the person.
type wrote struct {
	mu  sync.Mutex
	all []string
}

func (w *wrote) add(s string)       { w.mu.Lock(); w.all = append(w.all, s); w.mu.Unlock() }
func (w *wrote) take() []string     { w.mu.Lock(); defer w.mu.Unlock(); s := w.all; w.all = nil; return s }
func who(ours bool) string          { return map[bool]string{true: "ours", false: "theirs"}[ours] }
func (w *wrote) Front(h Handle)     { w.add(fmt.Sprint("front ", h != 0)) }
func (w *wrote) Wheel(ours bool)    { w.add("wheel " + who(ours)) }
func (w *wrote) Moved(o bool, _ Pt) { w.add("moved " + who(o)) }
func (w *wrote) Key(vk uint16, down, ours bool) {
	if down {
		w.add("key " + firstOf(keyNames[vk], map[bool]string{true: "alt", false: "?"}[isAlt(vk)]) + " " + who(ours))
	}
}
func (w *wrote) Button(down, ours bool, p Pt) {
	if down {
		w.add(fmt.Sprintf("button %.0f %.0f %s", p.X, p.Y, who(ours)))
	}
}

type xapp struct {
	c    *xgb.Conn
	root xproto.Window
	t    *testing.T
	mu   sync.Mutex
	got  []string
	text string
	copy string
	atom func(string) xproto.Atom
}

func (a *xapp) note(s string) { a.mu.Lock(); a.got = append(a.got, s); a.mu.Unlock() }
func (a *xapp) take() (string, []string) {
	time.Sleep(250 * time.Millisecond)
	a.mu.Lock()
	defer a.mu.Unlock()
	t, g := a.text, a.got
	a.text, a.got = "", nil
	return t, g
}

func (a *xapp) set(w xproto.Window, name string, kind xproto.Atom, format byte, b []byte) {
	xproto.ChangeProperty(a.c, xproto.PropModeReplace, w, a.atom(name), kind, format, uint32(len(b)/(int(format)/8)), b)
}

func words(n ...uint32) []byte {
	b := make([]byte, len(n)*4)
	for i, v := range n {
		xgb.Put32(b[i*4:], v)
	}
	return b
}

func (a *xapp) window(title, class string, x, y int16, w, h uint16, colour uint32) xproto.Window {
	id, _ := xproto.NewWindowId(a.c)
	xproto.CreateWindow(a.c, 0, id, a.root, x, y, w, h, 0, xproto.WindowClassInputOutput, 0, xproto.CwBackPixel|xproto.CwEventMask,
		[]uint32{colour, xproto.EventMaskKeyPress | xproto.EventMaskButtonPress | xproto.EventMaskExposure})
	a.set(id, "_NET_WM_NAME", a.atom("UTF8_STRING"), 8, []byte(title))
	a.set(id, "WM_CLASS", xproto.AtomString, 8, []byte(strings.ToLower(class)+"\x00"+class+"\x00"))
	a.set(id, "_NET_WM_PID", xproto.AtomCardinal, 32, words(uint32(os.Getpid())))
	xproto.MapWindow(a.c, id)
	return id
}

// hear does what an app does with a key: it looks the symbol up in the layout it was told of last.
func (a *xapp) hear() {
	var mapping *xproto.GetKeyboardMappingReply
	s := xproto.Setup(a.c)
	read := func() {
		mapping, _ = xproto.GetKeyboardMapping(a.c, s.MinKeycode, byte(s.MaxKeycode-s.MinKeycode+1)).Reply()
	}
	read()
	for {
		ev, err := a.c.WaitForEvent()
		if ev == nil && err == nil {
			return
		}
		switch e := ev.(type) {
		case xproto.MappingNotifyEvent:
			read()
		case xproto.KeyPressEvent:
			per := int(mapping.KeysymsPerKeycode)
			at := int(e.Detail-s.MinKeycode) * per
			sym := uint32(mapping.Keysyms[at])
			if up := uint32(mapping.Keysyms[at+1]); e.State&xproto.ModMaskShift != 0 && up != 0 {
				sym = up
			}
			a.mu.Lock()
			switch {
			case e.State&(xproto.ModMaskControl|xproto.ModMask1) != 0:
				a.got = append(a.got, fmt.Sprintf("chord %#x with %d", sym, e.State))
			case sym&0x01000000 != 0:
				a.text += string(rune(sym &^ 0x01000000))
			case sym < 0x100:
				a.text += string(rune(sym))
			case sym == 0xff0d:
				a.text += "\n"
			}
			a.mu.Unlock()
		case xproto.ButtonPressEvent:
			a.note(fmt.Sprintf("button %d at %d %d", e.Detail, e.RootX, e.RootY))
		case xproto.SelectionRequestEvent:
			switch e.Target {
			case a.atom("TARGETS"):
				a.set(e.Requestor, a.nameOf(e.Property), xproto.AtomAtom, 32, words(uint32(a.atom("TARGETS")), uint32(a.atom("UTF8_STRING")), uint32(a.atom("image/png"))))
			default:
				xproto.ChangeProperty(a.c, xproto.PropModeReplace, e.Requestor, e.Property, a.atom("UTF8_STRING"), 8, uint32(len(a.copy)), []byte(a.copy))
			}
			n := xproto.SelectionNotifyEvent{Time: e.Time, Requestor: e.Requestor, Selection: e.Selection, Target: e.Target, Property: e.Property}
			xproto.SendEvent(a.c, false, e.Requestor, 0, string(n.Bytes()))
		case xproto.SelectionNotifyEvent:
			if r, err := xproto.GetProperty(a.c, true, e.Requestor, e.Property, xproto.GetPropertyTypeAny, 0, 1000).Reply(); err == nil && e.Property != 0 {
				a.note("pasted " + string(r.Value))
			}
		}
	}
}

func (a *xapp) nameOf(at xproto.Atom) string {
	r, _ := xproto.GetAtomName(a.c, at).Reply()
	return r.Name
}

// newXApp joins the server the test was given, as an app and as the window manager.
func newXApp(t *testing.T) *xapp {
	if os.Getenv("BUNGEE_X_TEST") != "1" {
		t.Skip("set BUNGEE_X_TEST=1 and DISPLAY to an X server made for this")
	}
	c, err := xgb.NewConn()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	atoms := map[string]xproto.Atom{}
	var lock sync.Mutex
	a := &xapp{c: c, t: t, root: xproto.Setup(c).DefaultScreen(c).Root}
	a.atom = func(n string) xproto.Atom {
		lock.Lock()
		defer lock.Unlock()
		if atoms[n] == 0 {
			if r, err := xproto.InternAtom(c, false, uint16(len(n)), n).Reply(); err == nil {
				atoms[n] = r.Atom
			}
		}
		return atoms[n]
	}
	if err := xtest.Init(c); err != nil {
		t.Fatal(err)
	}
	go a.hear()
	return a
}

// stack puts windows on each other, the last one on top and in front, and tells it the way window managers do.
func (a *xapp) stack(on ...xproto.Window) {
	var n []uint32
	for _, w := range on {
		n = append(n, uint32(w))
		xproto.ConfigureWindow(a.c, w, xproto.ConfigWindowStackMode, []uint32{xproto.StackModeAbove})
	}
	a.set(a.root, "_NET_CLIENT_LIST_STACKING", xproto.AtomWindow, 32, words(n...))
	a.set(a.root, "_NET_ACTIVE_WINDOW", xproto.AtomWindow, 32, words(n[len(n)-1]))
	xproto.SetInputFocus(a.c, xproto.InputFocusParent, on[len(on)-1], xproto.TimeCurrentTime)
	time.Sleep(200 * time.Millisecond)
}

func TestX11(t *testing.T) {
	a := newXApp(t)
	c, stack := a.c, a.stack
	below := a.window("Notes ✓", "Notes", 100, 80, 300, 200, 0x3366CC)
	above := a.window("Vault", "Vault", 300, 150, 300, 200, 0xCC3333)
	time.Sleep(200 * time.Millisecond)
	stack(below, above)

	told := &wrote{}
	x, err := openX(told)
	if err == nil {
		x.begin()
	}
	if err != nil {
		t.Fatal(err)
	}
	fatal := func(what string, got, want any) {
		t.Helper()
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Errorf("%s: %v, not %v", what, got, want)
		}
	}

	// What is on the screen.
	d := x.displays()
	fatal("screens", len(d), 1)
	windows, popups := x.listed()
	fatal("windows, the one on top first", windows, []xproto.Window{above, below})
	fatal("popups", len(popups), 0)
	fatal("in front", x.front(), Handle(above))
	r, _ := x.place(below)
	fatal("place", r, Rect{100, 80, 300, 200})
	fatal("title", x.title(below), "Notes ✓")
	_, class := x.class(below)
	fatal("class", class, "Notes")
	at := func(px, py float64) xproto.Window { w, _ := x.at(Pt{px, py}); return w }
	fatal("under a point", []xproto.Window{at(110, 90), at(310, 160), at(599, 349)}, []xproto.Window{below, above, above})
	if _, ok := x.at(Pt{1200, 880}); ok {
		t.Error("the bare desktop belongs to nobody")
	}

	// The listener, and typing. What Bungee sends is its own; what another program sends the same way is not.
	l := &rawListener{x: x}
	if !l.on(told) {
		t.Fatal("the listener did not start")
	}
	time.Sleep(200 * time.Millisecond)
	stack(above, below)
	time.Sleep(300 * time.Millisecond)
	if !slices.Contains(told.take(), "front true") {
		t.Error("did not hear that another window came to the front")
	}
	a.take()
	var keys []Key
	for _, g := range lettersOf("Hi, Ada! aé€ß🦊\nx") {
		keys = append(keys, g...)
	}
	if !x.keys(keys) {
		t.Error("typing failed")
	}
	text, _ := a.take()
	fatal("typed", fmt.Sprintf("%q", text), fmt.Sprintf("%q", "Hi, Ada! aé€ß🦊\nx"))
	for _, s := range told.take() {
		if strings.HasSuffix(s, "theirs") {
			t.Errorf("took its own %q for the person's", s)
		}
	}
	combo, _ := parseKeys("ctrl+shift+left")
	x.keys(chord(combo))
	_, got := a.take()
	fatal("shortcut", got, []string{"chord 0xffe1 with 4", "chord 0xff51 with 5"})
	for _, vk := range []uint16{vkControl, vkShift, vkMenu, vkLWin} {
		if x.held(vk) {
			t.Errorf("%#x is still down", vk)
		}
	}
	told.take()

	// The person, through a voice control or an on-screen keyboard: the same test device as Bungee's.
	esc, _, _ := x.keyTable().keyOf(0xff1b, 0)
	for range 2 {
		xtest.FakeInput(c, xproto.KeyPress, byte(esc), 0, a.root, 0, 0, 0)
		xtest.FakeInput(c, xproto.KeyRelease, byte(esc), 0, a.root, 0, 0, 0)
	}
	alt, _, _ := x.keyTable().keyOf(0xffe9, 0)
	xtest.FakeInput(c, xproto.KeyPress, byte(alt), 0, a.root, 0, 0, 0)
	time.Sleep(200 * time.Millisecond)
	fatal("heard", told.take(), []string{"key escape theirs", "key escape theirs", "key alt theirs"})
	if !x.held(vkMenu) || x.held(vkControl) {
		t.Error("Alt is down, and nothing else")
	}
	xtest.FakeInput(c, xproto.KeyRelease, byte(alt), 0, a.root, 0, 0, 0)

	// The pointer.
	a.take()
	x.point([]Mouse{{Kind: LeftDown, At: Pt{150, 120}}, {Kind: LeftUp, At: Pt{150, 120}}, {Kind: RightDown, At: Pt{160, 130}}, {Kind: RightUp, At: Pt{160, 130}}, {Kind: WheelV, At: Pt{160, 130}, Lines: -2}})
	_, got = a.take()
	fatal("clicks", got, []string{"button 1 at 150 120", "button 3 at 160 130", "button 5 at 160 130", "button 5 at 160 130"})
	fatal("pointer", x.pointer(), Pt{160, 130})
	for _, s := range told.take() {
		if strings.HasSuffix(s, "theirs") {
			t.Errorf("took its own %q for the person's", s)
		}
	}
	time.Sleep(300 * time.Millisecond)
	xtest.FakeInput(c, xproto.MotionNotify, 0, 0, a.root, 400, 300, 0)
	xtest.FakeInput(c, xproto.ButtonPress, 1, 0, a.root, 0, 0, 0)
	xtest.FakeInput(c, xproto.ButtonRelease, 1, 0, a.root, 0, 0, 0)
	time.Sleep(200 * time.Millisecond)
	fatal("the person's click", told.take(), []string{"moved theirs", "button 400 300 theirs"})
	l.off()

	// Pictures. Without a compositor a covered window would show the one over it, so it gets none.
	stack(below, above)
	time.Sleep(200 * time.Millisecond)
	for w, want := range map[xproto.Window]bool{below: true, above: false} {
		if over, ok := x.covered(w); !ok || over != want {
			t.Errorf("covered: %v %v, not %v", over, ok, want)
		}
	}
	// A bubble that no window manager lists covers as well.
	bubble, _ := xproto.NewWindowId(c)
	xproto.CreateWindow(c, 0, bubble, a.root, 550, 300, 40, 40, 0, xproto.WindowClassInputOutput, 0, xproto.CwBackPixel|xproto.CwOverrideRedirect, []uint32{0xFFFFFF, 1})
	xproto.MapWindow(c, bubble)
	time.Sleep(100 * time.Millisecond)
	if over, ok := x.covered(above); !ok || !over {
		t.Error("the bubble was not seen")
	}
	xproto.DestroyWindow(c, bubble)
	time.Sleep(100 * time.Millisecond)
	if _, _, err := x.picture(below, true); err == nil {
		t.Error("a covered window was pictured from the screen")
	}
	p, r, err := x.picture(above, false)
	if err != nil {
		t.Fatal("no picture: ", err)
	}
	fatal("picture", fmt.Sprintf("%v %d %v", r, p.Rect.Dx(), p.RGBAAt(5, 5)), "{300 150 300 200} 300 {204 51 51 255}")
	if composite.Init(c) == nil {
		_, _ = composite.QueryVersion(c, 0, 4).Reply()
		composite.RedirectSubwindows(c, a.root, composite.RedirectAutomatic)
		own, _ := xproto.NewWindowId(c)
		xproto.CreateWindow(c, 0, own, a.root, 0, 0, 1, 1, 0, xproto.WindowClassInputOnly, 0, 0, nil)
		xproto.SetSelectionOwner(c, own, a.atom("_NET_WM_CM_S0"), xproto.TimeCurrentTime)
		for _, w := range []xproto.Window{below, above} {
			xproto.ClearArea(c, true, w, 0, 0, 0, 0)
		}
		time.Sleep(200 * time.Millisecond)
		p, _, err := x.picture(below, true)
		if err != nil {
			t.Fatal("with a compositor, no picture: ", err)
		}
		// The corner that the other window lies over is this window's own colour.
		fatal("covered corner", fmt.Sprint(p.RGBAAt(290, 190), p.RGBAAt(5, 5)), "{51 102 204 255} {51 102 204 255}")
	}

	// The clipboard, both ways.
	a.take()
	if err := x.setClipboard("from Bungee ✓"); err != nil {
		t.Fatal(err)
	}
	mine, _ := x.clipboard()
	fatal("own clipboard", *mine.Text, "from Bungee ✓")
	xproto.ConvertSelection(c, below, a.atom("CLIPBOARD"), a.atom("UTF8_STRING"), a.atom("PASTE"), xproto.TimeCurrentTime)
	_, got = a.take()
	fatal("pasted", got, []string{"pasted from Bungee ✓"})
	a.copy = "from the app ✓"
	xproto.SetSelectionOwner(c, below, a.atom("CLIPBOARD"), xproto.TimeCurrentTime)
	time.Sleep(200 * time.Millisecond)
	theirs, _ := x.clipboard()
	if theirs.Text == nil {
		t.Fatal("the app's clipboard was not read")
	}
	fatal("the app's clipboard", fmt.Sprintf("%s %v %v", *theirs.Text, theirs.Other, theirs.Stamp != mine.Stamp), "from the app ✓ [image/png] true")
}
