//go:build linux || onmac

// Windows, keys, the pointer, pictures and the clipboard on X11.

package main

import (
	"errors"
	"image"
	"math"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jezek/xgb"
	"github.com/jezek/xgb/composite"
	"github.com/jezek/xgb/randr"
	"github.com/jezek/xgb/xproto"
	"github.com/jezek/xgb/xtest"
)

type xserver struct {
	c    *xgb.Conn
	root xproto.Window
	// mine is a window nobody sees: the clipboard has to belong to one.
	mine   xproto.Window
	events Events

	mu    sync.Mutex
	atoms map[string]xproto.Atom
	names map[xproto.Atom]string

	composite bool
	randr     bool

	keyLock sync.Mutex
	first   int
	per     int
	syms    []xproto.Keysym
	spare   xproto.Keycode
	sent    Sent

	clip     sync.Mutex
	owned    string
	owning   bool
	answered chan xproto.SelectionNotifyEvent
}

func openX(events Events) (*xserver, error) {
	xgb.Logger.SetOutput(discard{})
	c, err := xgb.NewConn()
	if err != nil {
		return nil, errors.New("the X server did not let Bungee in")
	}
	setup := xproto.Setup(c)
	x := &xserver{c: c, root: setup.DefaultScreen(c).Root, events: events, atoms: map[string]xproto.Atom{}, names: map[xproto.Atom]string{}, answered: make(chan xproto.SelectionNotifyEvent, 4)}
	if xtest.Init(c) != nil {
		return nil, errors.New("this X server has no XTEST extension, which Bungee types with")
	}
	x.composite = composite.Init(c) == nil
	if x.composite {
		_, err := composite.QueryVersion(c, 0, 4).Reply()
		x.composite = err == nil
	}
	x.randr = randr.Init(c) == nil
	if x.randr {
		_, err := randr.QueryVersion(c, 1, 5).Reply()
		x.randr = err == nil
	}
	x.mine, _ = xproto.NewWindowId(c)
	xproto.CreateWindow(c, 0, x.mine, x.root, -10, -10, 1, 1, 0, xproto.WindowClassInputOnly, 0, 0, nil)
	xproto.ChangeWindowAttributes(c, x.root, xproto.CwEventMask, []uint32{xproto.EventMaskPropertyChange})
	x.readKeys()
	go x.listen()
	events.Front(x.front())
	return x, nil
}

var rightHand = map[keysym]keysym{symShift: 0xffe2, 0xffe3: 0xffe4, 0xffe9: 0xffea}

type discard struct{}

func (discard) Write(b []byte) (int, error) { return len(b), nil }

func (x *xserver) atom(name string) xproto.Atom {
	x.mu.Lock()
	defer x.mu.Unlock()
	if a, ok := x.atoms[name]; ok {
		return a
	}
	r, err := xproto.InternAtom(x.c, false, uint16(len(name)), name).Reply()
	if err != nil {
		return 0
	}
	x.atoms[name], x.names[r.Atom] = r.Atom, name
	return r.Atom
}

func (x *xserver) nameOf(a xproto.Atom) string {
	x.mu.Lock()
	n, ok := x.names[a]
	x.mu.Unlock()
	if ok {
		return n
	}
	r, err := xproto.GetAtomName(x.c, a).Reply()
	if err != nil {
		return ""
	}
	return r.Name
}

func (x *xserver) property(w xproto.Window, name string) []byte {
	r, err := xproto.GetProperty(x.c, false, w, x.atom(name), xproto.GetPropertyTypeAny, 0, 1<<16).Reply()
	if err != nil {
		return nil
	}
	return r.Value
}

func (x *xserver) numbers(w xproto.Window, name string) []uint32 {
	b := x.property(w, name)
	var out []uint32
	for ; len(b) >= 4; b = b[4:] {
		out = append(out, xgb.Get32(b))
	}
	return out
}

func (x *xserver) listen() {
	active := x.atom("_NET_ACTIVE_WINDOW")
	var mapping atomic.Bool
	for {
		ev, err := x.c.WaitForEvent()
		if ev == nil && err == nil {
			return
		}
		switch e := ev.(type) {
		case xproto.PropertyNotifyEvent:
			if e.Window == x.root && e.Atom == active {
				x.events.Front(x.front())
			}
		case xproto.MappingNotifyEvent:
			// Bungee's own changes come back here too, and are known already.
			if e.Request == xproto.MappingKeyboard && mapping.CompareAndSwap(false, true) {
				time.AfterFunc(200*time.Millisecond, func() { mapping.Store(false); x.readKeys() })
			}
		case xproto.SelectionRequestEvent:
			x.hand(e)
		case xproto.SelectionClearEvent:
			x.clip.Lock()
			x.owning = false
			x.clip.Unlock()
		case xproto.SelectionNotifyEvent:
			select {
			case x.answered <- e:
			default:
			}
		}
	}
}

func (x *xserver) front() Handle {
	if n := x.numbers(x.root, "_NET_ACTIVE_WINDOW"); len(n) > 0 {
		return Handle(n[0])
	}
	return 0
}

// place is where a window is on the screen, without the shadow that some apps draw inside it.
func (x *xserver) place(w xproto.Window) (Rect, bool) {
	g, err := xproto.GetGeometry(x.c, xproto.Drawable(w)).Reply()
	if err != nil {
		return Rect{}, false
	}
	at, err := xproto.TranslateCoordinates(x.c, w, x.root, 0, 0).Reply()
	if err != nil {
		return Rect{}, false
	}
	r := Rect{float64(at.DstX), float64(at.DstY), float64(g.Width), float64(g.Height)}
	if s := x.numbers(w, "_GTK_FRAME_EXTENTS"); len(s) == 4 {
		r.X += float64(s[0])
		r.Y += float64(s[2])
		r.W -= float64(s[0] + s[1])
		r.H -= float64(s[2] + s[3])
	}
	return r, true
}

// class is the program's own two names for a window.
func (x *xserver) class(w xproto.Window) (instance, class string) {
	p := strings.Split(string(x.property(w, "WM_CLASS")), "\x00")
	if len(p) >= 2 {
		return p[0], p[1]
	}
	return "", ""
}

func (x *xserver) title(w xproto.Window) string {
	if t := x.property(w, "_NET_WM_NAME"); len(t) > 0 {
		return string(t)
	}
	return string(x.property(w, "WM_NAME"))
}

func (x *xserver) states(w xproto.Window) []string {
	var out []string
	for _, a := range x.numbers(w, "_NET_WM_STATE") {
		out = append(out, x.nameOf(xproto.Atom(a)))
	}
	return out
}

// listed is the windows of the person's apps, the one on top first, then menus and bubbles above them.
func (x *xserver) listed() (windows []xproto.Window, popups []xproto.Window) {
	stack := x.numbers(x.root, "_NET_CLIENT_LIST_STACKING")
	if len(stack) == 0 {
		stack = x.numbers(x.root, "_NET_CLIENT_LIST")
	}
	for _, w := range slices.Backward(stack) {
		windows = append(windows, xproto.Window(w))
	}
	tree, err := xproto.QueryTree(x.c, x.root).Reply()
	if err != nil {
		return windows, nil
	}
	for _, w := range slices.Backward(tree.Children) {
		a, err := xproto.GetWindowAttributes(x.c, w).Reply()
		if err == nil && a.OverrideRedirect && a.MapState == xproto.MapStateViewable && a.Class == xproto.WindowClassInputOutput {
			popups = append(popups, w)
		}
	}
	return windows, popups
}

// at is the listed window that a click at a point reaches.
func (x *xserver) at(p Pt) (xproto.Window, bool) {
	w := x.root
	windows, popups := x.listed()
	known := append(popups, windows...)
	for range 32 {
		r, err := xproto.TranslateCoordinates(x.c, x.root, w, int16(p.X), int16(p.Y)).Reply()
		if err != nil {
			return 0, false
		}
		if slices.Contains(known, w) || r.Child == 0 {
			return w, w != x.root
		}
		w = r.Child
	}
	return 0, false
}

// tell sends a request to the window manager.
func (x *xserver) tell(w xproto.Window, name string, data ...uint32) bool {
	for len(data) < 5 {
		data = append(data, 0)
	}
	e := xproto.ClientMessageEvent{Format: 32, Window: w, Type: x.atom(name), Data: xproto.ClientMessageDataUnionData32New(data)}
	err := xproto.SendEventChecked(x.c, false, x.root, xproto.EventMaskSubstructureNotify|xproto.EventMaskSubstructureRedirect, string(e.Bytes())).Check()
	return err == nil
}

func (x *xserver) displays() []Display {
	scale := 1.0
	for _, line := range strings.Split(string(x.property(x.root, "RESOURCE_MANAGER")), "\n") {
		if v, ok := strings.CutPrefix(line, "Xft.dpi:"); ok {
			if dpi, err := strconv.ParseFloat(strings.TrimSpace(v), 64); err == nil && dpi >= 48 && dpi <= 480 {
				scale = dpi / 96
			}
		}
	}
	var out []Display
	if x.randr {
		if m, err := randr.GetMonitors(x.c, x.root, true).Reply(); err == nil {
			for _, i := range m.Monitors {
				out = append(out, Display{ID: x.nameOf(i.Name), Pixels: Rect{float64(i.X), float64(i.Y), float64(i.Width), float64(i.Height)}, Scale: scale, Primary: i.Primary})
			}
		}
	}
	if len(out) == 0 {
		if g, err := xproto.GetGeometry(x.c, xproto.Drawable(x.root)).Reply(); err == nil {
			out = append(out, Display{ID: "screen", Pixels: Rect{W: float64(g.Width), H: float64(g.Height)}, Scale: scale, Primary: true})
		}
	}
	return out
}

// ---------------------------------------------------------------------------
// Keys

func (x *xserver) readKeys() {
	s := xproto.Setup(x.c)
	r, err := xproto.GetKeyboardMapping(x.c, s.MinKeycode, byte(s.MaxKeycode-s.MinKeycode+1)).Reply()
	if err != nil {
		return
	}
	x.keyLock.Lock()
	defer x.keyLock.Unlock()
	x.first, x.per, x.syms, x.spare = int(s.MinKeycode), int(r.KeysymsPerKeycode), r.Keysyms, 0
	for k := len(x.syms)/max(1, x.per) - 1; k >= 0; k-- {
		if !slices.ContainsFunc(x.syms[k*x.per:(k+1)*x.per], func(s xproto.Keysym) bool { return s != 0 }) {
			x.spare = xproto.Keycode(k + x.first)
			break
		}
	}
}

// keyOf finds the key that gives a symbol in the layout that is in use, and whether Shift goes with it.
func (x *xserver) keyOf(sym keysym, group int) (code xproto.Keycode, shift, ok bool) {
	columns := []int{group * 2, group*2 + 1}
	if x.per <= group*2+1 {
		columns = []int{0, 1}
	}
	for level, c := range columns {
		for k := 0; x.per > c && (k+1)*x.per <= len(x.syms); k++ {
			if keysym(x.syms[k*x.per+c]) == sym {
				return xproto.Keycode(k + x.first), level == 1, true
			}
		}
	}
	return 0, false, false
}

func (x *xserver) fake(kind byte, code xproto.Keycode) bool {
	raw := uint16(rawKeyPress)
	if kind == xproto.KeyRelease {
		raw = rawKeyRelease
	}
	x.sent.expect(raw, uint32(code), nowMs())
	return xtest.FakeInputChecked(x.c, kind, byte(code), 0, x.root, 0, 0, 0).Check() == nil
}

func (x *xserver) keys(ks []Key) bool {
	x.keyLock.Lock()
	defer x.keyLock.Unlock()
	group, caps := 0, false
	if p, err := xproto.QueryPointer(x.c, x.root).Reply(); err == nil {
		group, caps = int(p.Mask>>13&3), p.Mask&xproto.ModMaskLock != 0
	}
	shiftKey, _, _ := x.keyOf(symShift, 0)
	var pressed []xproto.Keycode
	press := func(code xproto.Keycode, up bool) bool {
		kind := byte(xproto.KeyPress)
		if up {
			kind = xproto.KeyRelease
			pressed = slices.DeleteFunc(pressed, func(c xproto.Keycode) bool { return c == code })
		} else {
			pressed = append(pressed, code)
		}
		return x.fake(kind, code)
	}
	ok := true
	var text []uint16
	for _, k := range ks {
		if k.Char != 0 {
			// Up and down come as a pair; the way down says it all. Two halves make one character.
			if k.Up {
				continue
			}
			text = append(text, k.Char)
			if k.Char >= 0xD800 && k.Char < 0xDC00 {
				continue
			}
			for _, r := range utf16Decode(text) {
				ok = x.letter(r, group, caps, shiftKey, press) && ok
			}
			text = nil
			continue
		}
		sym, known := symCodes[k.VK]
		code, _, found := x.keyOf(sym, group)
		if !found {
			code, _, found = x.keyOf(sym, 0)
		}
		if !known || !found {
			ok = false
			continue
		}
		ok = press(code, k.Up) && ok
	}
	// Whatever went wrong, nothing stays down.
	for _, c := range slices.Clone(pressed) {
		press(c, true)
	}
	return ok
}

// letter types one character. One that the layout does not have is put on an unused key for a moment.
func (x *xserver) letter(r rune, group int, caps bool, shiftKey xproto.Keycode, press func(xproto.Keycode, bool) bool) bool {
	sym := symOfRune(r)
	code, shift, ok := x.keyOf(sym, group)
	if !ok {
		if x.spare == 0 || x.per == 0 {
			return false
		}
		both := make([]xproto.Keysym, x.per)
		for i := range both {
			both[i] = xproto.Keysym(sym)
		}
		if xproto.ChangeKeyboardMappingChecked(x.c, 1, x.spare, byte(x.per), both).Check() != nil {
			return false
		}
		// Apps hear of a new key in their own time. Typed too soon, it would come out as nothing or as the last one.
		sleepMs(40)
		ok = press(x.spare, false) && press(x.spare, true)
		sleepMs(40)
		xproto.ChangeKeyboardMappingChecked(x.c, 1, x.spare, byte(x.per), make([]xproto.Keysym, x.per)).Check()
		return ok
	}
	if caps && isLetter(r) {
		shift = !shift
	}
	if shift {
		ok = press(shiftKey, false)
	}
	ok = press(code, false) && press(code, true) && ok
	if shift {
		ok = press(shiftKey, true) && ok
	}
	return ok
}

// held is whether a key is down now, by the server's own list of all of them.
func (x *xserver) held(vk uint16) bool {
	sym, ok := symCodes[vk]
	if !ok {
		return false
	}
	r, err := xproto.QueryKeymap(x.c).Reply()
	if err != nil {
		return false
	}
	down := func(s keysym) bool {
		x.keyLock.Lock()
		code, _, ok := x.keyOf(s, 0)
		x.keyLock.Unlock()
		return ok && r.Keys[code/8]&(1<<(code%8)) != 0
	}
	return down(sym) || (rightHand[sym] != 0 && down(rightHand[sym]))
}

func (x *xserver) point(ms []Mouse) bool {
	ok := true
	button := func(n byte, up bool) {
		kind, raw := byte(xproto.ButtonPress), uint16(rawButtonPress)
		if up {
			kind, raw = xproto.ButtonRelease, rawButtonRelease
		}
		x.sent.expect(raw, uint32(n), nowMs())
		ok = xtest.FakeInputChecked(x.c, kind, n, 0, x.root, 0, 0, 0).Check() == nil && ok
	}
	left, right := x.buttons()
	for _, m := range ms {
		x.sent.expect(rawMotion, 0, nowMs())
		ok = xtest.FakeInputChecked(x.c, xproto.MotionNotify, 0, 0, x.root, int16(math.Round(m.At.X)), int16(math.Round(m.At.Y)), 0).Check() == nil && ok
		switch m.Kind {
		case LeftDown:
			button(left, false)
		case LeftUp:
			button(left, true)
		case RightDown:
			button(right, false)
		case RightUp:
			button(right, true)
		case WheelV, WheelH:
			// The wheel is four more buttons: up, down, left, right. One turn is a press of one.
			n := byte(4)
			if m.Lines < 0 {
				n = 5
			}
			if m.Kind == WheelH {
				n = map[bool]byte{true: 7, false: 6}[m.Lines > 0]
			}
			for range max(m.Lines, -m.Lines) {
				button(n, false)
				button(n, true)
			}
		}
	}
	return ok
}

// buttons are the ones that press and that open a menu, for a person who swapped them as well.
func (x *xserver) buttons() (left, right byte) {
	left, right = 1, 3
	if r, err := xproto.GetPointerMapping(x.c).Reply(); err == nil {
		for i, does := range r.Map {
			switch does {
			case 1:
				left = byte(i + 1)
			case 3:
				right = byte(i + 1)
			}
		}
	}
	return left, right
}

func (x *xserver) pointer() Pt {
	if p, err := xproto.QueryPointer(x.c, x.root).Reply(); err == nil {
		return Pt{float64(p.RootX), float64(p.RootY)}
	}
	return Pt{}
}

// ---------------------------------------------------------------------------
// Pictures

// picture takes one window by itself. With a compositor every window has its own picture, whatever lies over
// it. Without one, the screen holds only what is on top, so a window that something covers gets no picture:
// it would show the other app.
func (x *xserver) picture(w xproto.Window, covered bool) (*image.RGBA, Rect, error) {
	g, err := xproto.GetGeometry(x.c, xproto.Drawable(w)).Reply()
	if err != nil || g.Width == 0 || g.Height == 0 || int(g.Width)*int(g.Height) > 100_000_000 {
		return nil, Rect{}, errNo
	}
	seen, ok := x.place(w)
	at, err := xproto.TranslateCoordinates(x.c, w, x.root, 0, 0).Reply()
	if !ok || err != nil {
		return nil, Rect{}, errNo
	}
	outer := Rect{float64(at.DstX), float64(at.DstY), float64(g.Width), float64(g.Height)}
	from, dx, dy := xproto.Drawable(w), 0, 0
	if x.composite && x.composited() {
		// The compositor keeps pictures of the outermost windows, frames included. This one lies inside its frame.
		top := x.outermost(w)
		o, err := xproto.TranslateCoordinates(x.c, w, top, 0, 0).Reply()
		p, err2 := xproto.NewPixmapId(x.c)
		if err != nil || err2 != nil || composite.NameWindowPixmapChecked(x.c, top, p).Check() != nil {
			return nil, Rect{}, errNo
		}
		defer xproto.FreePixmap(x.c, p)
		border := 0
		if tg, err := xproto.GetGeometry(x.c, xproto.Drawable(top)).Reply(); err == nil {
			border = int(tg.BorderWidth)
		}
		from, dx, dy = xproto.Drawable(p), int(o.DstX)+border, int(o.DstY)+border
	} else if covered || !x.whole(outer) {
		return nil, Rect{}, errNo
	}
	in := seen.Cut(outer)
	if in.Empty() {
		return nil, Rect{}, errNo
	}
	pic, err := x.pixels(from, dx+int(in.X-outer.X), dy+int(in.Y-outer.Y), int(in.W), int(in.H))
	return pic, in, err
}

// whole is whether all of a rect is on the screen: the server has nothing to give of what is not.
func (x *xserver) whole(r Rect) bool {
	g, err := xproto.GetGeometry(x.c, xproto.Drawable(x.root)).Reply()
	return err == nil && Rect{W: float64(g.Width), H: float64(g.Height)}.Covers(r)
}

func (x *xserver) composited() bool {
	r, err := xproto.GetSelectionOwner(x.c, x.atom("_NET_WM_CM_S0")).Reply()
	return err == nil && r.Owner != 0
}

func (x *xserver) outermost(w xproto.Window) xproto.Window {
	for range 32 {
		t, err := xproto.QueryTree(x.c, w).Reply()
		if err != nil || t.Parent == 0 || t.Parent == x.root {
			return w
		}
		w = t.Parent
	}
	return w
}

// pixels fetches a part of a picture in strips, because one answer has a largest size.
func (x *xserver) pixels(from xproto.Drawable, left, top, w, h int) (*image.RGBA, error) {
	out := image.NewRGBA(image.Rect(0, 0, w, h))
	strip := max(1, 4_000_000/max(1, w*4))
	for y := 0; y < h; y += strip {
		n := min(strip, h-y)
		r, err := xproto.GetImage(x.c, xproto.ImageFormatZPixmap, from, int16(left), int16(top+y), uint16(w), uint16(n), math.MaxUint32).Reply()
		if err != nil || (r.Depth != 24 && r.Depth != 32) || len(r.Data) < w*n*4 {
			return nil, errNo
		}
		for i := 0; i < w*n*4; i += 4 {
			at := y*out.Stride + i
			out.Pix[at], out.Pix[at+1], out.Pix[at+2], out.Pix[at+3] = r.Data[i+2], r.Data[i+1], r.Data[i], 255
		}
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// The clipboard: on X11 it is not a place but a promise. Whoever copied hands the text over when asked.

func (x *xserver) ask(what string) ([]byte, xproto.Atom, error) {
	for len(x.answered) > 0 {
		<-x.answered
	}
	xproto.ConvertSelection(x.c, x.mine, x.atom("CLIPBOARD"), x.atom(what), x.atom("BUNGEE_CLIPBOARD"), xproto.TimeCurrentTime)
	select {
	case e := <-x.answered:
		if e.Property == 0 {
			return nil, 0, errNo
		}
		r, err := xproto.GetProperty(x.c, true, x.mine, e.Property, xproto.GetPropertyTypeAny, 0, 1<<22).Reply()
		if err != nil || r.BytesAfter > 0 {
			return nil, 0, errNo
		}
		return r.Value, r.Type, nil
	case <-time.After(time.Second):
		return nil, 0, errSlow
	}
}

func (x *xserver) clipboard() (Clipboard, error) {
	c := Clipboard{Other: []string{}}
	owner, err := xproto.GetSelectionOwner(x.c, x.atom("CLIPBOARD")).Reply()
	if err != nil {
		return c, err
	}
	c.Stamp = itoa(int(owner.Owner))
	x.clip.Lock()
	mine, text := x.owning && owner.Owner == x.mine, x.owned
	x.clip.Unlock()
	if mine {
		c.Text = &text
		c.Stamp += "-" + itoa(len(text))
		return c, nil
	}
	if owner.Owner == 0 {
		return c, nil
	}
	kinds, _, err := x.ask("TARGETS")
	if err != nil {
		return c, nil
	}
	hasText := false
	for ; len(kinds) >= 4; kinds = kinds[4:] {
		switch n := x.nameOf(xproto.Atom(xgb.Get32(kinds))); {
		case n == "UTF8_STRING":
			hasText = true
		case n == "x-kde-passwordManagerHint":
			// A password manager marks what it copies. That is left unread.
			c.Other = append(c.Other, n)
			return c, nil
		case n == "" || slices.Contains([]string{"TARGETS", "TIMESTAMP", "MULTIPLE", "SAVE_TARGETS", "STRING", "TEXT", "COMPOUND_TEXT", "DELETE", "INSERT_SELECTION"}, n) || strings.HasPrefix(n, "text/plain"):
		default:
			c.Other = append(c.Other, n)
		}
	}
	if hasText {
		if b, kind, err := x.ask("UTF8_STRING"); err == nil && x.nameOf(kind) != "INCR" {
			s := string(b)
			c.Text = &s
			c.Stamp += "-" + itoa(len(s))
		}
	}
	return c, nil
}

func (x *xserver) setClipboard(s string) error {
	x.clip.Lock()
	x.owned, x.owning = s, true
	x.clip.Unlock()
	sel := x.atom("CLIPBOARD")
	xproto.SetSelectionOwner(x.c, x.mine, sel, xproto.TimeCurrentTime)
	if r, err := xproto.GetSelectionOwner(x.c, sel).Reply(); err != nil || r.Owner != x.mine {
		return errNo
	}
	return nil
}

// hand gives an app the text it pastes.
func (x *xserver) hand(e xproto.SelectionRequestEvent) {
	x.clip.Lock()
	text, mine := x.owned, x.owning
	x.clip.Unlock()
	to := e.Property
	if to == 0 {
		to = e.Target
	}
	utf, targets := x.atom("UTF8_STRING"), x.atom("TARGETS")
	switch {
	case mine && e.Target == targets:
		var b [16]byte
		for i, a := range []xproto.Atom{targets, utf, x.atom("text/plain;charset=utf-8"), xproto.AtomString} {
			xgb.Put32(b[i*4:], uint32(a))
		}
		xproto.ChangeProperty(x.c, xproto.PropModeReplace, e.Requestor, to, xproto.AtomAtom, 32, 4, b[:])
	case mine && len(text) < 200_000 && (e.Target == utf || e.Target == x.atom("text/plain;charset=utf-8") || e.Target == xproto.AtomString):
		xproto.ChangeProperty(x.c, xproto.PropModeReplace, e.Requestor, to, e.Target, 8, uint32(len(text)), []byte(text))
	default:
		to = 0
	}
	n := xproto.SelectionNotifyEvent{Time: e.Time, Requestor: e.Requestor, Selection: e.Selection, Target: e.Target, Property: to}
	xproto.SendEvent(x.c, false, e.Requestor, 0, string(n.Bytes()))
}

// onX is whether apps here are drawn by an X server for the person, and not by a Wayland compositor that
// only lets old apps use one. There Bungee would see half the desktop and take it for the whole.
func onX() bool {
	if os.Getenv("DISPLAY") == "" {
		return false
	}
	return os.Getenv("WAYLAND_DISPLAY") == "" && os.Getenv("XDG_SESSION_TYPE") != "wayland"
}
