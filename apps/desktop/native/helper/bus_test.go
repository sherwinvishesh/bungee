//go:build linux || onmac

// The accessibility bus with real D-Bus messages. The daemon here is a small one made for the test, and the
// app on it is played by the test: a form as GTK would describe it, with the methods and signatures of
// at-spi2-core's own interface files. It writes down what it is asked, and no test may find it asked for
// the text of its password field.

package main

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/godbus/dbus/v5"
)

// miniBus passes messages between connections and gives them names. Nothing more.
type miniBus struct {
	mu    sync.Mutex
	next  int
	conns map[string]*miniConn
	names map[string]string
}
type miniConn struct {
	mu   sync.Mutex
	c    net.Conn
	name string
}

// A test's own daemon goes when the test does.
var left = make(chan string, 100)

func init() { leave = func(what string) { left <- what } }

func startBus(t *testing.T) string {
	// A socket's path has to be short, and a test's own folder is not.
	dir, err := os.MkdirTemp("", "bg")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	path := filepath.Join(dir, "bus")
	l, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	b := &miniBus{conns: map[string]*miniConn{}, names: map[string]string{}}
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			go b.serve(c)
		}
	}()
	return "unix:path=" + path
}

func (b *miniBus) serve(c net.Conn) {
	r := bufio.NewReader(c)
	if z, _ := r.ReadByte(); z != 0 {
		return
	}
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		switch line = strings.TrimSpace(line); {
		case line == "BEGIN":
			b.pass(c, r)
			return
		case line == "AUTH":
			fmt.Fprint(c, "REJECTED EXTERNAL\r\n")
		case strings.HasPrefix(line, "AUTH EXTERNAL"):
			fmt.Fprint(c, "OK 0123456789abcdef0123456789abcdef\r\n")
		default:
			fmt.Fprint(c, "ERROR\r\n")
		}
	}
}

func (m *miniConn) send(msg *dbus.Message) {
	var b bytes.Buffer
	if msg.EncodeTo(&b, binary.LittleEndian) == nil {
		m.mu.Lock()
		_, _ = m.c.Write(b.Bytes())
		m.mu.Unlock()
	}
}

func (b *miniBus) pass(c net.Conn, r *bufio.Reader) {
	b.mu.Lock()
	b.next++
	me := &miniConn{c: c, name: fmt.Sprintf(":1.%d", b.next)}
	b.conns[me.name] = me
	b.mu.Unlock()
	head := func(m *dbus.Message, f dbus.HeaderField) string { s, _ := m.Headers[f].Value().(string); return s }
	for {
		raw, msg, err := readFrom(r, me.name)
		if err != nil {
			return
		}
		to := head(msg, dbus.FieldDestination)
		// A real daemon hangs up on whoever sends an address that can't be one.
		if _, given := msg.Headers[dbus.FieldDestination]; given && !regexp.MustCompile(`^:?[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$`).MatchString(to) {
			c.Close()
			return
		}
		if to == "org.freedesktop.DBus" {
			b.own(me, msg, head(msg, dbus.FieldMember))
			continue
		}
		b.mu.Lock()
		if n, ok := b.names[to]; ok {
			to = n
		}
		var all []*miniConn
		for n, x := range b.conns {
			if n == to || (to == "" && x != me) {
				all = append(all, x)
			}
		}
		b.mu.Unlock()
		for _, x := range all {
			x.mu.Lock()
			_, _ = x.c.Write(raw)
			x.mu.Unlock()
		}
		if len(all) == 0 && msg.Type == dbus.TypeMethodCall {
			b.answer(me, msg, dbus.TypeError, "org.freedesktop.DBus.Error.ServiceUnknown", "gone")
		}
	}
}

// readFrom takes one message as it is and only adds who sent it, as a real daemon does.
func readFrom(r *bufio.Reader, sender string) ([]byte, *dbus.Message, error) {
	head := make([]byte, 16)
	if _, err := io.ReadFull(r, head); err != nil {
		return nil, nil, err
	}
	var o binary.ByteOrder = binary.LittleEndian
	if head[0] == 'B' {
		o = binary.BigEndian
	}
	pad := func(n int) int { return (n + 7) &^ 7 }
	size := int(o.Uint32(head[12:]))
	rest := make([]byte, pad(size)+int(o.Uint32(head[4:])))
	if _, err := io.ReadFull(r, rest); err != nil {
		return nil, nil, err
	}
	fields := append([]byte{}, rest[:pad(size)]...)
	field := []byte{byte(dbus.FieldSender), 1, 's', 0, 0, 0, 0, 0}
	o.PutUint32(field[4:], uint32(len(sender)))
	fields = append(append(append(fields, field...), sender...), 0)
	o.PutUint32(head[12:], uint32(len(fields)))
	out := append(append(head, fields...), make([]byte, pad(len(fields))-len(fields))...)
	out = append(out, rest[pad(size):]...)
	msg, err := dbus.DecodeMessage(bytes.NewReader(out))
	return out, msg, err
}

func (b *miniBus) answer(to *miniConn, msg *dbus.Message, kind dbus.Type, errName string, body ...any) {
	if msg.Flags&dbus.FlagNoReplyExpected != 0 {
		return
	}
	h := map[dbus.HeaderField]dbus.Variant{dbus.FieldReplySerial: dbus.MakeVariant(msg.Serial()), dbus.FieldSender: dbus.MakeVariant("org.freedesktop.DBus"), dbus.FieldDestination: dbus.MakeVariant(to.name)}
	if errName != "" {
		h[dbus.FieldErrorName] = dbus.MakeVariant(errName)
	}
	if len(body) > 0 {
		h[dbus.FieldSignature] = dbus.MakeVariant(dbus.SignatureOf(body...))
	}
	r := &dbus.Message{Type: kind, Flags: dbus.FlagNoReplyExpected, Headers: h, Body: body}
	to.send(r)
}

func (b *miniBus) own(me *miniConn, msg *dbus.Message, method string) {
	switch method {
	case "Hello":
		b.answer(me, msg, dbus.TypeMethodReply, "", me.name)
	case "RequestName":
		b.mu.Lock()
		b.names[msg.Body[0].(string)] = me.name
		b.mu.Unlock()
		me.send(&dbus.Message{Type: dbus.TypeSignal, Headers: map[dbus.HeaderField]dbus.Variant{
			dbus.FieldSender: dbus.MakeVariant("org.freedesktop.DBus"), dbus.FieldPath: dbus.MakeVariant(dbus.ObjectPath("/org/freedesktop/DBus")), dbus.FieldInterface: dbus.MakeVariant("org.freedesktop.DBus"),
			dbus.FieldMember: dbus.MakeVariant("NameAcquired"), dbus.FieldSignature: dbus.MakeVariant(dbus.SignatureOf("")), dbus.FieldDestination: dbus.MakeVariant(me.name),
		}, Body: []any{msg.Body[0]}})
		b.answer(me, msg, dbus.TypeMethodReply, "", uint32(1))
	case "GetConnectionUnixProcessID":
		b.answer(me, msg, dbus.TypeMethodReply, "", uint32(os.Getpid()))
	default:
		b.answer(me, msg, dbus.TypeMethodReply, "")
	}
}

// ---------------------------------------------------------------------------
// The app

type busNode struct {
	app              *busForm
	path             dbus.ObjectPath
	role             uint32
	name             string
	states           []int
	ifaces           []string
	actions          []string
	rect             [4]int32
	attrs            map[string]string
	kids             []*busNode
	up               *busNode
	text             string
	caret            int32
	sel              [2]int32
	value, low, high float64
	slow             time.Duration
	did              func(action string)
	// hides: GTK 4's field that shows dots, gives out the text, and says nothing about it.
	hides bool
	// by is the control that labels this one.
	by *busNode
}

type busForm struct {
	conn *dbus.Conn
	mu   sync.Mutex
	log  []string
	root *busNode
	n    int
	at   map[string]*busNode
	kit  string
	// corner is where the window is, for an app that tells only places inside it.
	corner [2]int32
	// quiet apps leave the names of actions out of the list, as Chromium does.
	quiet bool
	// others are more apps on this bus.
	others []ref
}

func (f *busForm) note(s string) { f.mu.Lock(); f.log = append(f.log, s); f.mu.Unlock() }

// do changes what the app holds. The bus answers from another thread.
func (f *busForm) do(change func()) { f.mu.Lock(); change(); f.mu.Unlock() }

func (f *busForm) text(name string) (s string)   { f.do(func() { s = f.at[name].text }); return s }
func (f *busForm) value(name string) (v float64) { f.do(func() { v = f.at[name].value }); return v }

func (f *busForm) notes() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.log)
}

func (n *busNode) ref() ref { return ref{n.app.conn.Names()[0], n.path} }
func (n *busNode) set(state int, on bool) {
	n.app.mu.Lock()
	n.states = slices.DeleteFunc(n.states, func(s int) bool { return s == state })
	if on {
		n.states = append(n.states, state)
	}
	n.app.mu.Unlock()
}

type busAccessible struct{ n *busNode }

func (a busAccessible) GetRole() (uint32, *dbus.Error) {
	var wait time.Duration
	a.n.app.do(func() { wait = a.n.slow })
	time.Sleep(wait)
	return a.n.role, nil
}
func (a busAccessible) GetState() ([]uint32, *dbus.Error) {
	s := make([]uint32, 2)
	a.n.app.mu.Lock()
	defer a.n.app.mu.Unlock()
	for _, x := range a.n.states {
		s[x/32] |= 1 << (x % 32)
	}
	return s, nil
}
func (a busAccessible) GetInterfaces() ([]string, *dbus.Error) {
	out := []string{busPrefix + "Accessible"}
	for _, i := range a.n.ifaces {
		out = append(out, busPrefix+i)
	}
	return out, nil
}
func (a busAccessible) GetAttributes() (map[string]string, *dbus.Error) { return a.n.attrs, nil }
func (a busAccessible) GetIndexInParent() (int32, *dbus.Error) {
	return int32(slices.Index(a.n.up.kids, a.n)), nil
}
func (a busAccessible) GetChildren() ([]ref, *dbus.Error) {
	out := []ref{}
	for _, k := range a.n.kids {
		out = append(out, k.ref())
	}
	if a.n.role == roleFrame {
		out = append(out, ref{"", rootPath}, ref{"no address", rootPath})
	}
	return out, nil
}

func (a busAccessible) GetRelationSet() ([]struct {
	Kind uint32
	To   []ref
}, *dbus.Error) {
	out := []struct {
		Kind uint32
		To   []ref
	}{}
	if a.n.by != nil {
		out = append(out, struct {
			Kind uint32
			To   []ref
		}{2, []ref{a.n.by.ref()}})
	}
	return out, nil
}

type busComponent struct{ n *busNode }

func (c busComponent) GetExtents(from uint32) (struct{ X, Y, W, H int32 }, *dbus.Error) {
	r, kit := c.n.rect, ""
	c.n.app.do(func() { kit = c.n.app.kit })
	if kit == gtk4 {
		r[0], r[1] = r[0]-c.n.app.corner[0], r[1]-c.n.app.corner[1]
		if from == onScreen {
			r[0], r[1] = 0, 0
		}
	}
	return struct{ X, Y, W, H int32 }{r[0], r[1], r[2], r[3]}, nil
}
func (c busComponent) GrabFocus() (bool, *dbus.Error) {
	c.n.app.focus(c.n)
	return true, nil
}

func (f *busForm) focus(n *busNode) {
	for _, x := range f.at {
		x.set(stFocused, x == n)
	}
	f.note("focus " + n.name)
	_ = f.conn.Emit(n.path, busPrefix+"Event.Object.StateChanged", "focused", int32(1), int32(0), dbus.MakeVariant(int32(0)), map[string]dbus.Variant{})
}

type busAction struct{ n *busNode }

type actionWords struct{ Name, Description, Key string }

func (a busAction) GetActions() ([]actionWords, *dbus.Error) {
	var out []actionWords
	for _, x := range a.n.actions {
		if a.n.app.quiet {
			x = ""
		}
		out = append(out, actionWords{Name: x})
	}
	return out, nil
}
func (a busAction) GetName(i int32) (string, *dbus.Error) { return a.n.actions[i], nil }
func (a busAction) DoAction(i int32) (bool, *dbus.Error) {
	what := a.n.actions[i]
	a.n.app.note(what + " " + a.n.name)
	if a.n.did != nil {
		a.n.did(what)
	}
	_ = a.n.app.conn.Emit(a.n.path, busPrefix+"Event.Object.StateChanged", "checked", int32(1), int32(0), dbus.MakeVariant(int32(0)), map[string]dbus.Variant{})
	return true, nil
}

type busText struct{ n *busNode }

func (x busText) GetText(from, to int32) (string, *dbus.Error) {
	if x.n.role == rolePasswordText {
		x.n.app.note("READ A PASSWORD")
	}
	var r []rune
	x.n.app.do(func() { r = []rune(x.n.text) })
	if to < 0 || int(to) > len(r) {
		to = int32(len(r))
	}
	return string(r[from:to]), nil
}
func (x busText) GetStringAtOffset(at int32, _ uint32) (s string, from, to int32, _ *dbus.Error) {
	x.n.app.do(func() {
		if r := []rune(x.n.text); int(at) < len(r) {
			s = string(r[at : at+1])
		}
	})
	if x.n.hides && s != "" {
		s = "●"
	}
	return s, at, at + 1, nil
}
func (x busText) GetNSelections() (int32, *dbus.Error) {
	a, b, _ := x.GetSelection(0)
	return map[bool]int32{true: 1}[b > a], nil
}
func (x busText) GetSelection(int32) (a, b int32, _ *dbus.Error) {
	x.n.app.do(func() { a, b = x.n.sel[0], x.n.sel[1] })
	return a, b, nil
}

type busEditable struct{ n *busNode }

func (x busEditable) SetTextContents(s string) (bool, *dbus.Error) {
	x.n.app.note("set " + x.n.name)
	x.n.app.do(func() { x.n.text = s })
	return true, nil
}
func (x busEditable) InsertText(at int32, s string, length int32) (bool, *dbus.Error) {
	x.n.app.note("insert into " + x.n.name)
	x.n.app.do(func() {
		r := []rune(x.n.text)
		if x.n.app.kit == "Qt" {
			// Qt makes the text as long as it is told, in its own units.
			s += strings.Repeat("\u25a1", max(0, int(length)-unitLen(s)))
			length = int32(len(s))
		}
		x.n.text = string(r[:at]) + s[:length] + string(r[at:])
	})
	return true, nil
}
func (x busEditable) DeleteText(from, to int32) (bool, *dbus.Error) {
	x.n.app.do(func() {
		r := []rune(x.n.text)
		x.n.text = string(r[:from]) + string(r[to:])
	})
	return true, nil
}

type busSelection struct{ n *busNode }

func (x busSelection) ClearSelection() (bool, *dbus.Error) {
	for _, k := range x.n.kids {
		k.set(stSelected, false)
	}
	return true, nil
}
func (x busSelection) SelectChild(i int32) (bool, *dbus.Error) {
	x.n.kids[i].set(stSelected, true)
	x.n.app.note("select " + x.n.kids[i].name)
	return true, nil
}

type busProperties struct{ n *busNode }

func (p busProperties) Get(iface, name string) (dbus.Variant, *dbus.Error) {
	n := p.n
	n.app.mu.Lock()
	defer n.app.mu.Unlock()
	switch strings.TrimPrefix(iface, busPrefix) + "." + name {
	case "Accessible.Name":
		return dbus.MakeVariant(n.name), nil
	case "Accessible.Description", "Accessible.AccessibleId":
		return dbus.MakeVariant(""), nil
	case "Accessible.Parent":
		if n.up == nil {
			return dbus.MakeVariant(ref{n.app.conn.Names()[0], rootPath}), nil
		}
		return dbus.MakeVariant(n.up.ref()), nil
	case "Application.ToolkitName":
		return dbus.MakeVariant(n.app.kit), nil
	case "Text.CaretOffset":
		return dbus.MakeVariant(n.caret), nil
	case "Value.CurrentValue":
		return dbus.MakeVariant(n.value), nil
	case "Value.MinimumValue":
		return dbus.MakeVariant(n.low), nil
	case "Value.MaximumValue":
		return dbus.MakeVariant(n.high), nil
	}
	return dbus.Variant{}, dbus.NewError("org.freedesktop.DBus.Error.UnknownProperty", nil)
}
func (p busProperties) Set(_, name string, v dbus.Variant) *dbus.Error {
	to := v.Value().(float64)
	p.n.app.do(func() { p.n.value = to })
	p.n.app.note(fmt.Sprintf("%s of %s to %v", name, p.n.name, to))
	return nil
}

func (f *busForm) add(up *busNode, n *busNode) *busNode {
	f.n++
	n.app, n.up, n.path = f, up, dbus.ObjectPath(fmt.Sprintf("/org/a11y/atspi/accessible/%d", f.n))
	if n.attrs == nil {
		n.attrs = map[string]string{"toolkit": "gtk"}
	}
	n.states = append(n.states, stEnabled, stSensitive, stShowing)
	up.kids = append(up.kids, n)
	f.at[n.name] = n
	f.export(n)
	return n
}

func (f *busForm) export(n *busNode) {
	for name, x := range map[string]any{"Accessible": busAccessible{n}, "Component": busComponent{n}, "Action": busAction{n}, "Text": busText{n}, "EditableText": busEditable{n}, "Selection": busSelection{n}} {
		if name == "Accessible" || slices.Contains(n.ifaces, name) {
			_ = f.conn.Export(x, n.path, busPrefix+name)
		}
	}
	_ = f.conn.Export(busProperties{n}, n.path, "org.freedesktop.DBus.Properties")
}

type busRegistry struct{ f *busForm }

func (r busRegistry) GetChildren() ([]ref, *dbus.Error) {
	out := []ref{{"", rootPath}, {r.f.conn.Names()[0], rootPath}}
	r.f.do(func() { out = append(out, r.f.others...) })
	return out, nil
}
func (r busRegistry) RegisterEvent(e string, _ []string, _ string) *dbus.Error { return nil }
func (r busRegistry) DeregisterEvent(string, string) *dbus.Error               { return nil }

const busSecret = "bus horse battery staple"

func newBusForm(t *testing.T, address string, left, top int32) *busForm {
	connect := func() *dbus.Conn {
		c, err := dbus.Connect(address)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		return c
	}
	f := &busForm{conn: connect(), at: map[string]*busNode{}, kit: "gtk", corner: [2]int32{left, top}}
	desk := connect()
	if _, err := desk.RequestName(registry, 0); err != nil {
		t.Fatal(err)
	}
	_ = desk.Export(busRegistry{f}, rootPath, busPrefix+"Accessible")
	_ = desk.Export(busRegistry{f}, "/org/a11y/atspi/registry", busPrefix+"Registry")
	f.root = &busNode{app: f, path: rootPath, role: roleApplication, name: "form"}
	f.export(f.root)
	box := func(x, y, w, h int32) [4]int32 { return [4]int32{left + x, top + y, w, h} }
	field := []string{"Component", "Text", "EditableText", "Action"}
	win := f.add(f.root, &busNode{role: roleFrame, name: "Sign up", states: []int{stActive}, ifaces: []string{"Component"}, rect: box(0, 0, 400, 500)})
	f.root.kids[0].up = nil
	f.add(win, &busNode{role: roleLabel, name: "", text: "Your details", ifaces: []string{"Component", "Text"}, rect: box(10, 5, 200, 20)})
	f.add(win, &busNode{role: roleEntry, name: "Name", text: "Ada", caret: 3, states: []int{stEditable, stFocused}, ifaces: field, actions: []string{"activate"}, rect: box(10, 40, 200, 30)})
	f.add(win, &busNode{role: rolePasswordText, name: "Password", text: busSecret, states: []int{stEditable}, ifaces: field, actions: []string{"activate"}, rect: box(10, 80, 200, 30)})
	tick := f.add(win, &busNode{role: roleCheckBox, name: "I agree", states: []int{stCheckable}, ifaces: []string{"Component", "Action"}, actions: []string{"click"}, rect: box(10, 120, 200, 30)})
	tick.did = func(string) {
		on := false
		f.do(func() { on = slices.Contains(tick.states, stChecked) })
		tick.set(stChecked, !on)
	}
	// The first action of a button is not always the press.
	f.add(win, &busNode{role: roleButton, name: "Send", states: []int{stIsDefault}, ifaces: []string{"Component", "Action"}, actions: []string{"menu", "Click"}, rect: box(10, 160, 100, 30)})
	f.add(win, &busNode{role: roleSlider, name: "Size", value: 2, high: 10, ifaces: []string{"Component", "Value"}, rect: box(10, 200, 200, 30)})
	pane := f.add(win, &busNode{role: roleScrollPane, name: "Files box", ifaces: []string{"Component"}, rect: box(10, 240, 200, 100)})
	list := f.add(pane, &busNode{role: roleListBox, name: "Files", ifaces: []string{"Component", "Selection"}, rect: box(10, 240, 200, 100)})
	f.add(list, &busNode{role: roleListItem, name: "One", states: []int{stSelectable, stSelected}, ifaces: []string{"Component"}, rect: box(10, 240, 200, 30)})
	f.add(list, &busNode{role: roleListItem, name: "Two", states: []int{stSelectable}, ifaces: []string{"Component"}, rect: box(10, 270, 200, 30)})
	f.add(pane, &busNode{role: roleScrollBar, name: "bar", states: []int{stVertical}, high: 300, ifaces: []string{"Component", "Value"}, rect: box(200, 240, 10, 100)})
	f.add(win, &busNode{role: roleDrawingArea, name: "Sketch", ifaces: []string{"Component"}, rect: box(10, 360, 200, 100)})
	return f
}

func TestTheAccessibilityBus(t *testing.T) {
	address := startBus(t)
	f := newBusForm(t, address, 100, 80)
	a, err := joinAccessibility(address)
	if err != nil {
		t.Fatal(err)
	}
	frames := a.frames()
	if len(frames) != 1 || frames[0].info.Name != "Sign up" || frames[0].bus.PID != os.Getpid() || frames[0].bus.Toolkit != "gtk" {
		t.Fatalf("windows: %+v", frames)
	}
	kids := map[string]*element{}
	for _, k := range frames[0].Children() {
		kids[k.Info().Name] = k.(*element)
	}
	for name, want := range map[string]string{"Your details": "text", "Name": "textfield", "Password": "securefield", "I agree": "checkbox", "Send": "button", "Size": "slider", "Files box": "scrollarea"} {
		if k := kids[name]; k == nil || roleOf(k.info) != want {
			t.Errorf("%s: %+v, not a %s", name, k, want)
		}
	}
	name, pass := kids["Name"], kids["Password"]
	if v, ok := pass.Value(); ok || v != "" {
		t.Error("the password was given out")
	}
	if pass.SetValue("x") == nil || pass.ReplaceSelection("x") == nil {
		t.Error("the password was changed")
	}
	if v, _ := name.Value(); v != "Ada" || name.info.Rect != (Rect{110, 120, 200, 30}) || !name.info.Focused || !kids["Send"].info.Return {
		t.Errorf("Name: %q %+v", v, name.info)
	}
	// Characters outside the first plane count twice for the engine and once for the bus.
	f.do(func() { f.at["Name"].text, f.at["Name"].caret = "🦊 Ada", 2 })
	if s, e, ok := name.Caret(); !ok || s != 3 || e != 3 {
		t.Errorf("caret %d %d %v", s, e, ok)
	}
	f.do(func() { f.at["Name"].sel = [2]int32{2, 5} })
	if err := name.ReplaceSelection("Zoë"); err != nil || f.text("Name") != "🦊 Zoë" {
		t.Errorf("%v: %q", err, f.text("Name"))
	}
	if kids["Send"].Invoke() != nil || !slices.Contains(f.notes(), "Click Send") || slices.Contains(f.notes(), "menu Send") {
		t.Errorf("did %v", f.notes())
	}
	if kids["I agree"].Toggle() != nil {
		t.Error("toggle")
	}
	if i, ok := kids["I agree"].Fresh(); !ok || i.Toggle != 1 {
		t.Errorf("the box is %d", i.Toggle)
	}
	if now, lo, hi, ok := kids["Size"].Range(); !ok || now != 2 || lo != 0 || hi != 10 || kids["Size"].SetRange(7) != nil || f.value("Size") != 7 {
		t.Error("slider")
	}
	box := kids["Files box"]
	if s, ok := box.Scroll(); !ok || !s.CanV || s.CanH || s.ViewV != 25 || box.ScrollTo(-1, 50) != nil || f.value("bar") != 150 {
		t.Errorf("scrolling: %+v, bar at %v", s, f.value("bar"))
	}
	for _, k := range box.Children()[0].Children() {
		if k.Info().Name == "Two" {
			if !k.Info().Can.Has(CanSelect) || k.Select() != nil {
				t.Error("select")
			}
		}
	}
	f.do(func() {
		if slices.Contains(f.at["One"].states, stSelected) || !slices.Contains(f.at["Two"].states, stSelected) {
			t.Error("one click chooses one")
		}
	})
	// Who has the keyboard: told by a signal, checked with the control, and searched for when nothing was told.
	front := func() *element { return a.frames()[0] }
	if n := a.focused(front); n == nil || n.Info().Name != "Name" {
		t.Errorf("focus %v", n)
	}
	_ = pass.Focus()
	time.Sleep(50 * time.Millisecond)
	if n := a.focused(front); n == nil || !n.Info().Password {
		t.Error("the password field has the focus")
	}
	f.at["Password"].set(stFocused, false)
	if n := a.focused(front); n != nil {
		t.Errorf("nothing has it, and it said %q", n.Info().Name)
	}
	// Changes are counted for the app that is watched.
	w := a.Watch(os.Getpid())
	_ = kids["Send"].Invoke()
	time.Sleep(50 * time.Millisecond)
	if n, _ := w.Seen(); n != 1 {
		t.Errorf("%d changes", n)
	}
	w.Stop()
	// A control that is gone, and one that does not answer.
	_ = f.conn.Export(nil, f.at["Send"].path, busPrefix+"Accessible")
	if _, ok := kids["Send"].Fresh(); ok {
		t.Error("it is gone")
	}
	f.do(func() { f.at["I agree"].slow = 3 * time.Second })
	begun := nowMs()
	if _, ok := kids["I agree"].Fresh(); ok || nowMs()-begun > 2500 {
		t.Error("it does not answer")
	}
	if slices.Contains(f.notes(), "READ A PASSWORD") {
		t.Fatal("the password's text was asked for")
	}
}

func TestTheBusHangsUp(t *testing.T) {
	where := startBus(t)
	newBusForm(t, where, 0, 0)
	a, err := joinAccessibility(where)
	if err != nil {
		t.Fatal(err)
	}
	for len(left) > 0 {
		<-left
	}
	a.conn.Close()
	select {
	case <-left:
	case <-time.After(3 * time.Second):
		t.Error("the helper stayed, and would have seen nothing from then on")
	}
}

// A field of GTK 4 that hides its text calls itself an ordinary one and gives out what is typed in it. Seen on
// a real desktop with GTK 4.18.
func TestFieldsThatHideTheirTextAndDoNotSaySo(t *testing.T) {
	where := startBus(t)
	f := newBusForm(t, where, 100, 80)
	f.do(func() { f.kit = gtk4 })
	win := f.at["Sign up"]
	field := []string{"Component", "Text", "EditableText"}
	for i, n := range []*busNode{{name: "Unlock with", hides: true}, {name: "Town"}, {name: "Your PIN"}, {name: "Kennwort"}, {name: "Opinion", text: "good"}, {name: "Vault", hides: true, text: busSecret}, {name: "Dots", text: "●●●●"}} {
		n.role, n.states, n.ifaces, n.rect = roleText, []int{stEditable}, field, [4]int32{110, int32(600 + 40*i), 200, 30}
		f.add(win, n)
	}
	a, err := joinAccessibility(where)
	if err != nil {
		t.Fatal(err)
	}
	kids := map[string]*element{}
	for _, k := range a.frames()[0].Children() {
		kids[k.Info().Name] = k.(*element)
	}
	for name, want := range map[string][2]bool{"Unlock with": {false, true}, "Town": {false, true}, "Your PIN": {true, false}, "Kennwort": {true, false}, "Opinion": {false, false}, "Vault": {true, false}, "Dots": {true, false}, "Name": {false, false}, "Password": {true, false}} {
		if i := kids[name].info; i.Password != want[0] || i.MayHide != want[1] {
			t.Errorf("%s: password %v, may hide %v", name, i.Password, i.MayHide)
		}
	}
	if v, ok := kids["Vault"].Value(); ok || v != "" {
		t.Error("the hidden text was given out")
	}
	// An empty one shows what it is with the first character, which does not stay.
	secret, town := kids["Unlock with"], kids["Town"]
	if err := secret.SetValue("Leeds"); err != errSecret || f.text("Unlock with") != "" {
		t.Errorf("%v, and it holds %q", err, f.text("Unlock with"))
	}
	_, _ = secret.Fresh()
	if err := secret.ReplaceSelection("Leeds"); err != errSecret || f.text("Unlock with") != "" {
		t.Errorf("%v, and it holds %q", err, f.text("Unlock with"))
	}
	if err := town.ReplaceSelection("Élan"); err != nil || f.text("Town") != "Élan" {
		t.Errorf("%v, and it holds %q", err, f.text("Town"))
	}
	f.do(func() { f.at["Town"].text = "" })
	_, _ = town.Fresh()
	if err := town.SetValue("York"); err != nil || f.text("Town") != "York" {
		t.Errorf("%v, and it holds %q", err, f.text("Town"))
	}
	// Places are told inside the window only.
	if r := kids["Town"].info.Rect; r != (Rect{10, 560, 200, 30}) {
		t.Errorf("place %v", r)
	}
}
