//go:build linux || onmac

// Reading and using controls through AT-SPI, the accessibility bus of Linux desktops.

package main

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/godbus/dbus/v5"
)

const (
	busPrefix   = "org.a11y.atspi."
	rootPath    = dbus.ObjectPath("/org/a11y/atspi/accessible/root")
	nullPath    = dbus.ObjectPath("/org/a11y/atspi/null")
	registry    = "org.a11y.atspi.Registry"
	onScreen    = uint32(0)
	answerLimit = 1500 * time.Millisecond
)

// ref names one control: the app's address on the bus and the control's path in it.
type ref struct {
	Name string
	Path dbus.ObjectPath
}

func (r ref) none() bool { return r.Path == "" || r.Path == nullPath }

type busApp struct {
	pid     int
	toolkit string
}

type accessibility struct {
	conn *dbus.Conn

	mu   sync.Mutex
	apps map[string]busApp
	// focus is where the keyboard last went, as the apps tell it.
	focus ref
	watch *busWatch
	// ids are the made-up numbers of windows where there is no X server to number them.
	ids    map[ref]Handle
	refs   map[Handle]ref
	lastID Handle
}

func openAccessibility(session *dbus.Conn) (*accessibility, error) {
	// Apps describe themselves only while somebody asks for it. This is the switch a screen reader turns on.
	status := session.Object("org.a11y.Bus", "/org/a11y/bus")
	_ = status.SetProperty("org.a11y.Status.IsEnabled", dbus.MakeVariant(true))
	var address string
	if err := status.Call("org.a11y.Bus.GetAddress", 0).Store(&address); err != nil || address == "" {
		return nil, errors.New("this desktop's accessibility service (at-spi2-core) is not running")
	}
	return joinAccessibility(address)
}

func joinAccessibility(address string) (*accessibility, error) {
	conn, err := dbus.Connect(address)
	if err != nil {
		return nil, errors.New("this desktop's accessibility service did not let Bungee in")
	}
	a := &accessibility{conn: conn, apps: map[string]busApp{}, ids: map[ref]Handle{}, refs: map[Handle]ref{}}
	signals := make(chan *dbus.Signal, 4096)
	conn.Signal(signals)
	for _, kind := range []string{"Object", "Window"} {
		_ = conn.AddMatchSignal(dbus.WithMatchInterface(busPrefix + "Event." + kind))
	}
	a.register(true, "object:state-changed:focused")
	go a.listen(signals)
	return a, nil
}

// register asks apps to send a kind of event, or to stop.
func (a *accessibility) register(on bool, events ...string) {
	o := a.conn.Object(registry, "/org/a11y/atspi/registry")
	for _, e := range events {
		if !on {
			o.Go(busPrefix+"Registry.DeregisterEvent", dbus.FlagNoReplyExpected, nil, e, "")
			continue
		}
		ctx, done := context.WithTimeout(context.Background(), answerLimit)
		if err := o.CallWithContext(ctx, busPrefix+"Registry.RegisterEvent", 0, e, []string{}, "").Err; err != nil {
			// Older services take the event alone.
			_ = o.CallWithContext(ctx, busPrefix+"Registry.RegisterEvent", 0, e).Err
		}
		done()
	}
}

func (a *accessibility) listen(signals <-chan *dbus.Signal) {
	for s := range signals {
		if !strings.HasPrefix(s.Name, busPrefix+"Event.") || len(s.Body) < 2 {
			continue
		}
		kind, _ := s.Body[0].(string)
		on, _ := s.Body[1].(int32)
		a.mu.Lock()
		if strings.HasSuffix(s.Name, ".StateChanged") && kind == "focused" && on != 0 {
			a.focus = ref{s.Sender, s.Path}
		}
		w := a.watch
		a.mu.Unlock()
		if w != nil && a.app(s.Sender).pid == w.pid {
			w.mu.Lock()
			w.events++
			w.last = nowMs()
			w.mu.Unlock()
		}
	}
}

// app is who is behind an address on the bus.
func (a *accessibility) app(name string) busApp {
	a.mu.Lock()
	got, ok := a.apps[name]
	a.mu.Unlock()
	if ok {
		return got
	}
	var pid uint32
	_ = a.ask("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus.GetConnectionUnixProcessID", name).Store(&pid)
	got.pid = int(pid)
	var v dbus.Variant
	if a.ask(name, rootPath, "org.freedesktop.DBus.Properties.Get", busPrefix+"Application", "ToolkitName").Store(&v) == nil {
		got.toolkit, _ = v.Value().(string)
	}
	if pid != 0 {
		a.mu.Lock()
		a.apps[name] = got
		a.mu.Unlock()
	}
	return got
}

func (a *accessibility) ask(to string, path dbus.ObjectPath, method string, args ...any) *dbus.Call {
	ctx, done := context.WithTimeout(context.Background(), answerLimit)
	defer done()
	return a.conn.Object(to, path).CallWithContext(ctx, method, 0, args...)
}

// answerOf turns the bus's errors into the reasons the deciding half knows.
func answerOf(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return errSlow
	}
	var e dbus.Error
	if !errors.As(err, &e) {
		return errUnsure
	}
	switch e.Name {
	case "org.freedesktop.DBus.Error.NoReply", "org.freedesktop.DBus.Error.Timeout", "org.freedesktop.DBus.Error.TimedOut":
		return errSlow
	case "org.freedesktop.DBus.Error.UnknownObject", "org.freedesktop.DBus.Error.ServiceUnknown", "org.freedesktop.DBus.Error.NameHasNoOwner", "org.freedesktop.DBus.Error.Disconnected":
		return errGone
	case "org.freedesktop.DBus.Error.UnknownMethod", "org.freedesktop.DBus.Error.UnknownInterface", "org.freedesktop.DBus.Error.UnknownProperty", "org.freedesktop.DBus.Error.NotSupported", "org.freedesktop.DBus.Error.InvalidArgs", "org.freedesktop.DBus.Error.AccessDenied":
		return errNo
	}
	return errUnsure
}

type element struct {
	a   *accessibility
	ref ref
	// shift is what has to be added to the places this app gives, to have them on the screen.
	shift   Pt
	window  Handle
	chooses bool
	bus     seenOnBus
	info    Info
}

// read asks a number of controls about themselves, all questions at once. A control that is gone comes back nil.
func (a *accessibility) read(all []*element) []*element {
	ctx, done := context.WithTimeout(context.Background(), answerLimit)
	defer done()
	type asked struct{ role, state, interfaces, attributes, name, help, id, extents, actions *dbus.Call }
	calls := make([]asked, len(all))
	property := func(o dbus.BusObject, name string) *dbus.Call {
		return o.GoWithContext(ctx, "org.freedesktop.DBus.Properties.Get", 0, make(chan *dbus.Call, 1), busPrefix+"Accessible", name)
	}
	method := func(o dbus.BusObject, name string, args ...any) *dbus.Call {
		return o.GoWithContext(ctx, busPrefix+name, 0, make(chan *dbus.Call, 1), args...)
	}
	for i, e := range all {
		o := a.conn.Object(e.ref.Name, e.ref.Path)
		calls[i] = asked{
			role: method(o, "Accessible.GetRole"), state: method(o, "Accessible.GetState"), interfaces: method(o, "Accessible.GetInterfaces"), attributes: method(o, "Accessible.GetAttributes"),
			name: property(o, "Name"), help: property(o, "Description"), id: property(o, "AccessibleId"), extents: method(o, "Component.GetExtents", onScreen),
		}
	}
	answered := func(c *dbus.Call) *dbus.Call {
		select {
		case <-c.Done:
		case <-ctx.Done():
			return &dbus.Call{Err: ctx.Err()}
		}
		return c
	}
	text := func(c *dbus.Call) string {
		var v dbus.Variant
		if answered(c).Store(&v) != nil {
			return ""
		}
		s, _ := v.Value().(string)
		return s
	}
	out := make([]*element, len(all))
	for i, e := range all {
		c := calls[i]
		b := seenOnBus{Window: e.window, Chooses: e.chooses}
		var st []uint32
		// Without its role and state nothing sure can be said of it, and least of all that it is no password.
		if answered(c.role).Store(&b.Role) != nil || answered(c.state).Store(&st) != nil {
			continue
		}
		b.States = st
		if b.States.has(stDefunct) {
			continue
		}
		_ = answered(c.interfaces).Store(&b.Interfaces)
		_ = answered(c.attributes).Store(&b.Attributes)
		b.Name, b.Help, b.ID = text(c.name), text(c.help), text(c.id)
		var r struct{ X, Y, W, H int32 }
		if answered(c.extents).Store(&r) == nil && r.W > 0 && r.H > 0 {
			b.Rect = Rect{float64(r.X) + e.shift.X, float64(r.Y) + e.shift.Y, float64(r.W), float64(r.H)}
		}
		if b.can("Action") {
			calls[i].actions = method(a.conn.Object(e.ref.Name, e.ref.Path), "Action.GetActions")
		}
		who := a.app(e.ref.Name)
		b.PID, b.Toolkit = who.pid, who.toolkit
		e.bus = b
		out[i] = e
	}
	for i, e := range out {
		if e == nil {
			continue
		}
		if c := calls[i].actions; c != nil {
			var acts []struct{ Name, Description, Key string }
			if answered(c).Store(&acts) == nil {
				for _, x := range acts {
					e.bus.Actions = append(e.bus.Actions, x.Name)
				}
			}
		}
		e.info = e.bus.info()
		// A plain text often holds its words in the text and not in its name.
		if e.info.Name == "" && e.info.Type == ctText && !e.info.Password && e.info.Can.Has(CanText) {
			e.info.Name, _ = e.text()
		}
	}
	return out
}

func (a *accessibility) one(e *element) *element { return a.read([]*element{e})[0] }

func (a *accessibility) children(r ref) []ref {
	var kids []ref
	if a.ask(r.Name, r.Path, busPrefix+"Accessible.GetChildren").Store(&kids) != nil {
		return nil
	}
	return kids
}

func (e *element) Info() Info { return e.info }

func (e *element) Fresh() (Info, bool) {
	now := *e
	n := e.a.one(&now)
	if n == nil {
		return e.info, false
	}
	e.bus, e.info = n.bus, n.info
	return e.info, true
}

func (e *element) Children() []Node {
	kids := e.a.children(e.ref)
	if len(kids) > maxVisits {
		kids = kids[:maxVisits]
	}
	var all []*element
	for _, k := range kids {
		if !k.none() {
			all = append(all, &element{a: e.a, ref: k, shift: e.shift, window: e.window, chooses: e.bus.can("Selection")})
		}
	}
	var out []Node
	// Not too many questions at once: the bus closes a connection that has thousands open.
	for len(all) > 0 {
		n := min(100, len(all))
		for _, k := range e.a.read(all[:n]) {
			if k != nil {
				out = append(out, k)
			}
		}
		all = all[n:]
	}
	return out
}

func (e *element) Parent() Node {
	var v dbus.Variant
	var up ref
	if e.a.ask(e.ref.Name, e.ref.Path, "org.freedesktop.DBus.Properties.Get", busPrefix+"Accessible", "Parent").Store(&v) != nil || v.Store(&up) != nil || up.none() || up.Path == rootPath {
		return nil
	}
	if p := e.a.one(&element{a: e.a, ref: up, shift: e.shift, window: e.window}); p != nil {
		return p
	}
	return nil
}

func (e *element) Release() {}

func (e *element) ask(method string, args ...any) *dbus.Call {
	return e.a.ask(e.ref.Name, e.ref.Path, busPrefix+method, args...)
}

// done reads the yes or no that nearly every method answers with.
func done(c *dbus.Call) error {
	if c.Err != nil {
		return answerOf(c.Err)
	}
	ok := true
	if len(c.Body) > 0 && c.Store(&ok) == nil && !ok {
		return errNo
	}
	return nil
}

func (e *element) action(i int) error {
	if i < 0 {
		return errNo
	}
	return done(e.ask("Action.DoAction", int32(i)))
}

func (e *element) Invoke() error { return e.action(e.bus.pressAction()) }
func (e *element) Toggle() error { return e.action(e.bus.pressAction()) }
func (e *element) Expand() error { return e.action(e.bus.expandAction(true)) }
func (e *element) Collapse() error {
	return e.action(e.bus.expandAction(false))
}

func (e *element) Select() error {
	var at int32
	if err := e.ask("Accessible.GetIndexInParent").Store(&at); err != nil {
		return answerOf(err)
	}
	p, ok := e.Parent().(*element)
	if !ok || at < 0 || !p.bus.can("Selection") {
		return errNo
	}
	// One click chooses this one and no other.
	_ = p.ask("Selection.ClearSelection").Err
	return done(p.ask("Selection.SelectChild", at))
}

func (e *element) Focus() error { return done(e.ask("Component.GrabFocus")) }

// secretNow asks once more, straight before a text is read or changed.
func (e *element) secretNow() bool {
	if e.info.Password {
		return true
	}
	i, ok := e.Fresh()
	return !ok || i.Password
}

func (e *element) text() (string, bool) {
	var s string
	err := e.ask("Text.GetText", int32(0), int32(textMax)).Store(&s)
	if err != nil || s == "" {
		// Some apps take only the exact length, or -1 for all of it.
		err = e.ask("Text.GetText", int32(0), int32(-1)).Store(&s)
	}
	// What is drawn inside a text, such as a picture, stands in it as this one character.
	return strings.ReplaceAll(s, "\ufffc", ""), err == nil
}

const textMax = 200_000

func (e *element) Value() (string, bool) {
	if !e.info.Can.Has(CanText) || e.secretNow() {
		return "", false
	}
	return e.text()
}

func (e *element) number(name string) (float64, bool) {
	var v dbus.Variant
	if e.a.ask(e.ref.Name, e.ref.Path, "org.freedesktop.DBus.Properties.Get", busPrefix+"Value", name).Store(&v) != nil {
		return 0, false
	}
	f, ok := v.Value().(float64)
	return f, ok
}

func (e *element) Range() (now, lo, hi float64, ok bool) {
	if !e.bus.can("Value") {
		return 0, 0, 0, false
	}
	now, a := e.number("CurrentValue")
	lo, b := e.number("MinimumValue")
	hi, c := e.number("MaximumValue")
	return now, lo, hi, a && b && c
}

func (e *element) SetRange(v float64) error {
	c := e.a.ask(e.ref.Name, e.ref.Path, "org.freedesktop.DBus.Properties.Set", busPrefix+"Value", "CurrentValue", dbus.MakeVariant(v))
	return answerOf(c.Err)
}

func (e *element) selection() (start, end int, ok bool) {
	var n, a, b int32
	if e.ask("Text.GetNSelections").Store(&n) == nil && n > 0 && e.ask("Text.GetSelection", int32(0)).Store(&a, &b) == nil && b > a {
		return int(a), int(b), true
	}
	var v dbus.Variant
	if e.a.ask(e.ref.Name, e.ref.Path, "org.freedesktop.DBus.Properties.Get", busPrefix+"Text", "CaretOffset").Store(&v) != nil {
		return 0, 0, false
	}
	at, isInt := v.Value().(int32)
	return int(at), int(at), isInt && at >= 0
}

func (e *element) Caret() (start, end int, ok bool) {
	s, readable := e.Value()
	a, b, known := e.selection()
	if !readable || !known {
		return 0, 0, false
	}
	return unitsBefore(s, a), unitsBefore(s, b), true
}

func (e *element) SetValue(s string) error {
	if e.secretNow() {
		return errNo
	}
	return done(e.ask("EditableText.SetTextContents", s))
}

func (e *element) ReplaceSelection(s string) error {
	if !e.info.Can.Has(CanValue) || (strings.Contains(s, "\n") && !e.bus.States.has(stMultiLine)) || e.secretNow() {
		return errNo
	}
	a, b, ok := e.selection()
	if !ok {
		return errNo
	}
	if b > a {
		if err := done(e.ask("EditableText.DeleteText", int32(a), int32(b))); err != nil {
			return err
		}
	}
	// The length is in bytes, and the place in characters.
	return done(e.ask("EditableText.InsertText", int32(a), s, int32(len(s))))
}

// bars are the scroll bars of a scrolling box. The bus has no other word for how far something is scrolled.
func (e *element) bars() (down, across *element) {
	if e.bus.Role != roleScrollPane {
		return nil, nil
	}
	for _, n := range e.Children() {
		if k := n.(*element); k.bus.Role == roleScrollBar && k.bus.can("Value") {
			if k.bus.States.has(stVertical) {
				down = k
			} else {
				across = k
			}
		}
	}
	return down, across
}

func (e *element) Scroll() (s Scroll, ok bool) {
	down, across := e.bars()
	part := func(bar *element) (at, view float64, can bool) {
		if bar == nil {
			return -1, 100, false
		}
		now, lo, hi, ok := bar.Range()
		if !ok || hi <= lo {
			return -1, 100, false
		}
		// The bar runs over what is hidden. How much shows is the size of the box itself.
		size := e.info.Rect.H
		if bar == across {
			size = e.info.Rect.W
		}
		return (now - lo) / (hi - lo) * 100, max(1, size/(size+hi-lo)*100), true
	}
	s.V, s.ViewV, s.CanV = part(down)
	s.H, s.ViewH, s.CanH = part(across)
	return s, s.CanV || s.CanH
}

func (e *element) ScrollTo(h, v float64) error {
	down, across := e.bars()
	for bar, to := range map[*element]float64{down: v, across: h} {
		if bar == nil || to < 0 {
			continue
		}
		_, lo, hi, ok := bar.Range()
		if !ok {
			return errNo
		}
		if err := bar.SetRange(lo + to/100*(hi-lo)); err != nil {
			return err
		}
	}
	return nil
}

// frames are the top-level windows that apps describe on the bus.
func (a *accessibility) frames() []*element {
	var all []*element
	for _, app := range a.children(ref{registry, rootPath}) {
		if app.none() {
			continue
		}
		for _, w := range a.children(app) {
			if !w.none() {
				all = append(all, &element{a: a, ref: w})
			}
		}
	}
	var out []*element
	for _, f := range a.read(all) {
		if f != nil && f.bus.States.has(stShowing) {
			out = append(out, f)
		}
	}
	return out
}

func (a *accessibility) handleOf(r ref) Handle {
	a.mu.Lock()
	defer a.mu.Unlock()
	if h, ok := a.ids[r]; ok {
		return h
	}
	a.lastID++
	a.ids[r], a.refs[a.lastID] = a.lastID, r
	return a.lastID
}

// focused is the control with the keyboard. What an app told last is checked with the control itself; a window
// that says nothing is searched. Nil when it can't be found: then nothing may be typed.
func (a *accessibility) focused(front func() *element) Node {
	a.mu.Lock()
	last := a.focus
	a.mu.Unlock()
	root := front()
	if root == nil {
		return nil
	}
	if last.Name == root.ref.Name && !last.none() {
		if e := a.one(&element{a: a, ref: last, shift: root.shift, window: root.window}); e != nil && e.info.Focused {
			return e
		}
	}
	queue := []Node{root}
	for seen := 0; len(queue) > 0 && seen < 400; seen++ {
		n := queue[0].(*element)
		queue = queue[1:]
		for _, k := range n.Children() {
			if i := k.Info(); i.Focused {
				return k
			} else if !i.Offscreen {
				queue = append(queue, k)
			}
		}
	}
	return nil
}

type busWatch struct {
	a      *accessibility
	pid    int
	mu     sync.Mutex
	events int
	last   float64
}

var changes = []string{"object:children-changed", "object:state-changed", "object:text-changed", "object:property-change", "object:selection-changed", "window:create", "window:destroy"}

func (a *accessibility) Watch(pid int) Watch {
	w := &busWatch{a: a, pid: pid, last: nowMs()}
	a.register(true, changes...)
	a.mu.Lock()
	a.watch = w
	a.mu.Unlock()
	return w
}

func (w *busWatch) Seen() (int, float64) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.events, w.last
}

func (w *busWatch) Stop() {
	w.a.mu.Lock()
	mine := w.a.watch == w
	if mine {
		w.a.watch = nil
	}
	w.a.mu.Unlock()
	if mine {
		w.a.register(false, changes...)
	}
}
