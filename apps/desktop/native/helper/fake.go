//go:build fake || (!windows && !linux)

// A make-believe desktop, for the tests. It is not in the programs that are shipped: there,
// desktop_windows.go or desktop_linux.go takes its place. It writes down everything it is asked to do, and it holds a password whose value
// no test may ever find asked for.

package main

import (
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"os"
	"slices"
	"strings"
	"sync"
)

type fakeNode struct {
	desk   *fakeDesktop
	info   Info
	text   string
	kids   []*fakeNode
	up     *fakeNode
	lo, hi float64
	at     float64
	caret  [2]int
	scroll Scroll
	// native edit boxes take text at the caret.
	native bool
	// mum fields don't say whether they hide their text, and hides ones do hide it.
	mum, hides bool
	// deaf fields accept a value and ignore it: they only listen to keys.
	deaf bool
	gone bool
	// answer is what pressing gives back, when it is not simply done.
	answer error
	// late is the answer of an app that did it first.
	late error
	did  func()
	// opens is what Expand brings up, as a window of its own.
	opens *fakeWindow
	held  int
}

func (n *fakeNode) name() string { return firstOf(n.info.Name, typeNames[n.info.Type]) }

func (n *fakeNode) add(kids ...*fakeNode) *fakeNode {
	n.kids = append(n.kids, kids...)
	return n
}

func (n *fakeNode) Info() Info {
	i := n.info
	i.Focused = n.desk.focusNow() == n
	if n.mum {
		i.Password, i.MayHide = n.hides && n.text != "", n.text == ""
	}
	return i
}
func (n *fakeNode) Fresh() (Info, bool) { return n.Info(), !n.gone }
func (n *fakeNode) Children() []Node {
	var out []Node
	for _, k := range n.kids {
		if !k.gone {
			k.held++
			out = append(out, k)
		}
	}
	return out
}
func (n *fakeNode) Parent() Node {
	if n.up == nil {
		return nil
	}
	n.up.held++
	return n.up
}
func (n *fakeNode) Value() (string, bool) {
	if n.info.Password {
		n.desk.note("READ A PASSWORD")
	}
	return n.text, n.info.Can.Has(CanValue) || n.info.Can.Has(CanText)
}
func (n *fakeNode) Range() (now, lo, hi float64, ok bool) {
	return n.at, n.lo, n.hi, n.info.Can.Has(CanRange)
}
func (n *fakeNode) Caret() (int, int, bool) {
	return n.caret[0], n.caret[1], n.info.Can.Has(CanText)
}
func (n *fakeNode) Scroll() (Scroll, bool) { return n.scroll, n.info.Can.Has(CanScroll) }

func (n *fakeNode) do(what string, can Can, f func()) error {
	switch {
	case n.gone:
		return errGone
	case !n.info.Enabled:
		return errGreyed
	case !n.info.Can.Has(can):
		return errNo
	}
	n.desk.note(what + " " + n.name())
	if n.answer != nil {
		return n.answer
	}
	f()
	if n.did != nil {
		n.did()
	}
	return n.late
}
func (n *fakeNode) Invoke() error { return n.do("invoke", CanInvoke, func() {}) }
func (n *fakeNode) Toggle() error {
	return n.do("toggle", CanToggle, func() { n.info.Toggle = (n.info.Toggle + 1) % 2 })
}
func (n *fakeNode) Select() error {
	return n.do("select", CanSelect, func() {
		if n.up != nil {
			for _, k := range n.up.kids {
				k.info.Selected = 0
			}
		}
		n.info.Selected = 1
	})
}
func (n *fakeNode) Expand() error {
	return n.do("expand", CanExpand, func() {
		n.info.Expand = Expanded
		if n.opens != nil {
			n.desk.windows = append([]*fakeWindow{n.opens}, n.desk.windows...)
		}
	})
}
func (n *fakeNode) Collapse() error {
	return n.do("collapse", CanExpand, func() {
		n.info.Expand = Collapsed
		n.desk.windows = slices.DeleteFunc(n.desk.windows, func(w *fakeWindow) bool { return w == n.opens })
	})
}
func (n *fakeNode) SetValue(s string) error {
	return n.do("set", CanValue, func() {
		if !n.deaf {
			n.text = s
		}
	})
}
func (n *fakeNode) SetRange(v float64) error { return n.do("range", CanRange, func() { n.at = v }) }
func (n *fakeNode) ScrollTo(h, v float64) error {
	return n.do(fmt.Sprintf("scroll %.0f %.0f", h, v), CanScroll, func() {
		if h >= 0 {
			n.scroll.H = h
		}
		if v >= 0 {
			n.scroll.V = v
		}
	})
}
func (n *fakeNode) Focus() error {
	if n.gone {
		return errGone
	}
	n.desk.note("focus " + n.name())
	n.desk.setFocus(n)
	return nil
}
func (n *fakeNode) ReplaceSelection(s string) error {
	if !n.native || strings.Contains(s, "\n") {
		return errNo
	}
	n.desk.note("replace selection in " + n.name())
	n.text = splice(n.text, n.caret[0], n.caret[1], s)
	n.caret = [2]int{n.caret[0] + unitLen(s), n.caret[0] + unitLen(s)}
	return nil
}
func (n *fakeNode) Release() { n.held-- }

type fakeWindow struct {
	Window
	root *fakeNode
	fill color.RGBA
}

type fakeDesktop struct {
	mu       sync.Mutex
	log      []string
	windows  []*fakeWindow
	front    Handle
	focus    *fakeNode
	taken    bool
	locked   bool
	stubborn bool
	kind     string
	limits   Limits
	// hands are the keys the person holds.
	hands    map[uint16]bool
	elevated map[int]bool
	screens  []Display
	pointer  Pt
	clip     string
	apps     []App
	webs     []Browser
	folders  map[string]error
	hooks    bool
	events   Events
	// onKeys runs after every batch of keys.
	onKeys  func()
	changes int
}

func (d *fakeDesktop) note(s string) {
	d.mu.Lock()
	d.log = append(d.log, s)
	d.changes++
	d.mu.Unlock()
}

func (d *fakeDesktop) notes() []string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return slices.Clone(d.log)
}

func (d *fakeDesktop) setFocus(n *fakeNode) {
	d.mu.Lock()
	d.focus = n
	d.mu.Unlock()
}

func (d *fakeDesktop) focusNow() *fakeNode {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.focus
}

func (d *fakeDesktop) node(t int, name string, r Rect, can Can) *fakeNode {
	return &fakeNode{desk: d, info: Info{Type: t, Name: name, Rect: r, Can: can, Enabled: true, Toggle: Unknown, Expand: Unknown, Selected: Unknown}}
}

// put adds a window on top of the others and tells its controls which window and process they are in.
func (d *fakeDesktop) put(w Window, kids ...*fakeNode) *fakeWindow {
	root := d.node(ctWindow, w.Title, w.Rect, 0)
	root.add(kids...)
	var set func(n *fakeNode)
	set = func(n *fakeNode) {
		n.info.PID, n.info.Window = w.PID, w.ID
		for _, k := range n.kids {
			k.up = n
			set(k)
		}
	}
	set(root)
	f := &fakeWindow{w, root, color.RGBA{uint8(w.PID), 100, 200, 255}}
	d.windows = append([]*fakeWindow{f}, d.windows...)
	return f
}

func (d *fakeDesktop) find(h Handle) *fakeWindow {
	for _, w := range d.windows {
		if w.ID == h {
			return w
		}
	}
	return nil
}

func (d *fakeDesktop) Start(e Events) error { d.events = e; return nil }
func (d *fakeDesktop) Stop()                {}
func (d *fakeDesktop) Kind() string {
	if d.kind == "" {
		return "windows"
	}
	return d.kind
}
func (d *fakeDesktop) Limits() Limits { return d.limits }
func (d *fakeDesktop) SetFullScreen(h Handle, on bool) bool {
	if d.kind != "linux" {
		return false
	}
	d.find(h).FullScreen = on
	return true
}
func (d *fakeDesktop) Enter()              {}
func (d *fakeDesktop) System() string      { return "Make-believe 1.0" }
func (d *fakeDesktop) Displays() []Display { return d.screens }
func (d *fakeDesktop) Locked() bool        { return d.locked }
func (d *fakeDesktop) Windows() []Window {
	var out []Window
	for _, w := range d.windows {
		out = append(out, w.Window)
	}
	return out
}
func (d *fakeDesktop) Foreground() Handle { return d.front }
func (d *fakeDesktop) ProcessOf(h Handle) int {
	if w := d.find(h); w != nil {
		return w.PID
	}
	return 0
}
func (d *fakeDesktop) AppOf(pid int) (App, bool) {
	for _, w := range d.windows {
		if w.PID == pid {
			return App{PID: pid, Exe: w.Exe, Name: w.App}, true
		}
	}
	return App{}, false
}
func (d *fakeDesktop) OwnerAt(p Pt) (int, bool) {
	for _, w := range d.windows {
		if !w.Minimized && w.Rect.Has(p) {
			return w.PID, true
		}
	}
	return 0, false
}
func (d *fakeDesktop) Elevated(pid int) bool { return d.elevated[pid] }
func (d *fakeDesktop) Root(h Handle) Node {
	if w := d.find(h); w != nil {
		w.root.held++
		return w.root
	}
	return nil
}
func (d *fakeDesktop) Focused() Node {
	n := d.focusNow()
	if n == nil {
		return nil
	}
	n.held++
	return n
}
func (d *fakeDesktop) NodeAt(p Pt) Node {
	for _, w := range d.windows {
		if !w.Rect.Has(p) {
			continue
		}
		at := w.root
		for again := true; again; {
			again = false
			for _, k := range at.kids {
				if k.info.Rect.Has(p) {
					at, again = k, true
					break
				}
			}
		}
		at.held++
		return at
	}
	return nil
}
func (d *fakeDesktop) Activate(h Handle) bool {
	w := d.find(h)
	if w == nil || d.stubborn {
		return false
	}
	d.note("activate " + w.Exe)
	d.front = h
	d.windows = append([]*fakeWindow{w}, slices.DeleteFunc(d.windows, func(x *fakeWindow) bool { return x == w })...)
	return true
}
func (d *fakeDesktop) Close(h Handle) bool {
	d.note("close " + d.find(h).Exe)
	d.windows = slices.DeleteFunc(d.windows, func(x *fakeWindow) bool { return x.ID == h })
	return true
}
func (d *fakeDesktop) Move(h Handle, r Rect) bool {
	d.find(h).Rect = r
	d.note(fmt.Sprintf("move %.0f %.0f %.0f %.0f", r.X, r.Y, r.W, r.H))
	return true
}
func (d *fakeDesktop) Minimize(h Handle, on bool) bool {
	d.find(h).Minimized = on
	d.note(fmt.Sprintf("minimize %v", on))
	return true
}

// Keys goes where a real keyboard goes: to whatever has the focus in the window in front.
func (d *fakeDesktop) Keys(ks []Key) bool {
	var said []string
	to := d.focusNow()
	for _, k := range ks {
		if k.Up {
			continue
		}
		if k.Char != 0 {
			said = append(said, string(rune(k.Char)))
			if to != nil {
				to.text += string(rune(k.Char))
			}
		} else if n := keyNames[k.VK]; n != "" {
			said = append(said, "<"+n+">")
			if n == "a" && to != nil {
				to.text = ""
			}
			if n == "v" && to != nil && to.mum {
				to.text += d.clip
			}
			if n == "backspace" && to != nil && to.text != "" {
				r := []rune(to.text)
				to.text = string(r[:len(r)-1])
			}
		} else {
			said = append(said, fmt.Sprintf("<%#x>", k.VK))
		}
	}
	d.note("keys " + strings.Join(said, ""))
	if d.onKeys != nil {
		d.onKeys()
	}
	return true
}
func (d *fakeDesktop) Point(ms []Mouse) bool {
	names := map[MouseKind]string{LeftDown: "left down", LeftUp: "left up", RightDown: "right down", RightUp: "right up", WheelV: "wheel", WheelH: "sideways wheel"}
	for _, m := range ms {
		d.mu.Lock()
		d.pointer = m.At
		d.mu.Unlock()
		if m.Kind != MouseMove {
			d.note(strings.TrimSpace(fmt.Sprintf("%s %.0f %.0f %s", names[m.Kind], m.At.X, m.At.Y, map[bool]string{true: fmt.Sprint(m.Lines)}[m.Lines != 0])))
		}
	}
	return true
}
func (d *fakeDesktop) Pointer() Pt {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.pointer
}
func (d *fakeDesktop) LetGo()      {}
func (d *fakeDesktop) Taken() bool { return d.taken }
func (d *fakeDesktop) Picture(h Handle) (*image.RGBA, Rect, error) {
	w := d.find(h)
	d.note("picture of " + w.Exe)
	p := image.NewRGBA(image.Rect(0, 0, int(w.Rect.W), int(w.Rect.H)))
	draw.Draw(p, p.Rect, image.NewUniform(w.fill), image.Point{}, draw.Src)
	return p, w.Rect, nil
}
func (d *fakeDesktop) Clipboard() (Clipboard, error) {
	return Clipboard{Text: &d.clip, Other: []string{}, Stamp: "1"}, nil
}
func (d *fakeDesktop) SetClipboard(s string) error { d.clip = s; return nil }
func (d *fakeDesktop) Installed() []App            { return d.apps }
func (d *fakeDesktop) Open(a App) error {
	d.note("open " + a.Launch)
	w := d.put(Window{ID: Handle(900 + len(d.windows)), PID: 900 + len(d.windows), Exe: a.Exe, App: a.Name, Title: a.Name, Rect: Rect{50, 50, 400, 300}, Enabled: true})
	d.front = w.ID
	return nil
}
func (d *fakeDesktop) Browsers() []Browser { return d.webs }
func (d *fakeDesktop) OpenURL(exe, url string) error {
	d.note("open " + url + " in " + exe)
	w := d.put(Window{ID: 800, PID: 800, Exe: exe, App: exe, Title: url, Rect: Rect{0, 0, 800, 600}, Enabled: true})
	d.front = w.ID
	return nil
}
func (d *fakeDesktop) OpenFolder(p string) error {
	if err, ok := d.folders[p]; ok {
		return err
	}
	return errGone
}
func (d *fakeDesktop) OpenSettings(string) bool { return false }

type fakeWatch struct {
	d     *fakeDesktop
	start int
	begun float64
}

func (w fakeWatch) Seen() (int, float64) {
	w.d.mu.Lock()
	defer w.d.mu.Unlock()
	return w.d.changes - w.start, w.begun
}
func (fakeWatch) Stop() {}

func (d *fakeDesktop) Watch(int) Watch {
	d.mu.Lock()
	defer d.mu.Unlock()
	return fakeWatch{d, d.changes, nowMs()}
}
func (d *fakeDesktop) Listen(on bool) bool { d.hooks = on; return true }
func (d *fakeDesktop) Held(vk uint16) bool { d.mu.Lock(); defer d.mu.Unlock(); return d.hands[vk] }

const secret = "correct horse battery staple"

// scene is a small form app in front of a password manager, with a system prompt and Bungee's own
// window about, on a 1.5 times scaled screen.
func scene() (d *fakeDesktop, at map[string]*fakeNode) {
	d = &fakeDesktop{
		elevated: map[int]bool{}, folders: map[string]error{},
		screens: []Display{{ID: "1", Pixels: Rect{0, 0, 3000, 1500}, Scale: 1.5, Primary: true}},
		apps:    []App{{Name: "Paint Box", Exe: "paintbox.exe", Launch: "Paint.Box!App"}},
		webs:    []Browser{{Exe: "one.exe", Name: "Browser One"}, {Exe: "two.exe", Name: "Browser Two", Default: true}},
	}
	at = map[string]*fakeNode{}
	mk := func(key string, t int, name string, r Rect, can Can) *fakeNode {
		n := d.node(t, name, r, can)
		at[key] = n
		return n
	}
	d.put(Window{ID: 5, PID: 50, Exe: "consent.exe", App: "User Account Control", Title: "Do you want to allow this?", Rect: Rect{2000, 1000, 600, 300}, Enabled: true},
		mk("allow", ctButton, "Yes", Rect{2050, 1200, 100, 40}, CanInvoke))
	d.put(Window{ID: 2, PID: 20, Exe: "vault.exe", App: "Vault", Title: "Vault", Rect: Rect{600, 0, 900, 900}, Enabled: true},
		mk("reveal", ctButton, "Reveal", Rect{700, 700, 100, 40}, CanInvoke))

	name := mk("name", ctEdit, "Name", Rect{150, 150, 300, 30}, CanValue|CanText)
	name.text, name.caret = "Ada", [2]int{3, 3}
	pass := mk("password", ctEdit, "Password", Rect{150, 210, 300, 30}, CanValue|CanText)
	pass.info.Password, pass.text = true, secret
	tick := mk("agree", ctCheckBox, "I agree", Rect{150, 270, 200, 30}, CanToggle)
	tick.info.Toggle = 0
	send := mk("send", ctButton, "Send", Rect{150, 330, 150, 45}, CanInvoke)
	send.info.Return = true
	grey := mk("grey", ctButton, "Later", Rect{330, 330, 150, 45}, CanInvoke)
	grey.info.Enabled = false
	draw := mk("canvas", ctButton, "Draw", Rect{480, 330, 90, 45}, 0)
	size := mk("size", ctSlider, "Size", Rect{150, 400, 300, 30}, CanRange)
	size.at, size.lo, size.hi = 2, 0, 10
	drop := mk("color", ctComboBox, "Colour", Rect{150, 450, 300, 30}, CanExpand|CanValue)
	drop.info.ReadOnly, drop.info.Expand, drop.text = true, Collapsed, "Red"
	list := mk("list", ctList, "Files", Rect{150, 500, 300, 200}, CanScroll)
	list.info.ScrollsV, list.scroll = true, Scroll{V: 0, ViewV: 50, CanV: true}
	one := mk("one", ctListItem, "One", Rect{150, 500, 300, 40}, CanSelect|CanInvoke)
	two := mk("two", ctListItem, "Two", Rect{150, 540, 300, 40}, CanSelect|CanInvoke)
	one.info.Selected, two.info.Selected = 1, 0
	below := mk("below", ctListItem, "Ninety", Rect{150, 900, 300, 40}, CanSelect)
	below.info.Offscreen = true
	list.add(one, two, below)
	bar := d.node(ctTitleBar, "", Rect{90, 60, 600, 40}, 0)
	shut := mk("close", ctButton, "Close", Rect{640, 60, 50, 40}, CanInvoke)
	shut.info.ID = "Close"
	bar.add(shut)
	d.put(Window{ID: 1, PID: 10, Exe: "form.exe", App: "Form", Title: "Sign up", Rect: Rect{90, 60, 600, 700}, Enabled: true},
		bar, name, pass, tick, send, grey, draw, size, drop, list)
	popup := &fakeWindow{Window: Window{ID: 9, PID: 10, Exe: "form.exe", App: "Form", Rect: Rect{150, 480, 300, 120}, Enabled: true, Popup: true}, root: d.node(ctList, "", Rect{150, 480, 300, 120}, 0)}
	for i, c := range []string{"Red", "Green", "Blue"} {
		o := mk(strings.ToLower(c), ctListItem, c, Rect{150, 480 + float64(i)*40, 300, 40}, CanSelect)
		o.info.PID, o.info.Window, o.up = 10, 9, popup.root
		o.did = func() { drop.text = c }
		popup.root.add(o)
	}
	drop.opens = popup
	d.put(Window{ID: 7, PID: os.Getpid(), Exe: "bungee.exe", App: "Bungee", Title: "Bungee", Rect: Rect{1200, 0, 300, 90}, Enabled: true},
		mk("stop", ctButton, "Stop", Rect{1210, 10, 60, 30}, CanInvoke))
	d.front, d.focus = 1, name
	return d, at
}
