//go:build linux || onmac

// Reading and using controls through AT-SPI, the accessibility bus of Linux desktops.

package main

import (
	"context"
	"errors"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/godbus/dbus/v5"
)

const (
	busPrefix   = "org.a11y.atspi."
	rootPath    = dbus.ObjectPath("/org/a11y/atspi/accessible/root")
	nullPath    = dbus.ObjectPath("/org/a11y/atspi/null")
	registry    = "org.a11y.atspi.Registry"
	onScreen    = uint32(0)
	inWindow    = uint32(1)
	answerLimit = 1500 * time.Millisecond
)

// ref names one control: the app's address on the bus and the control's path in it.
type ref struct {
	Name string
	Path dbus.ObjectPath
}

// none is a ref that leads nowhere. An app may hand out anything as one, and the bus hangs up on whoever
// writes to an address that can't be one.
func (r ref) none() bool {
	return r.Path == nullPath || !r.Path.IsValid() || !address.MatchString(r.Name) || len(r.Name) > 255
}

var address = regexp.MustCompile(`^(:[A-Za-z0-9_-]+|[A-Za-z_-][A-Za-z0-9_-]*)(\.[A-Za-z0-9_-]+)+$`)

// leave ends the helper when the desktop has hung up on it: from then on it would see nothing, and Bungee
// starts a new one.
var leave = func(what string) {
	diag("lost the connection to " + what)
	os.Exit(1)
}

type busApp struct {
	pid     int
	toolkit string
}

type accessibility struct {
	conn *dbus.Conn

	mu   sync.Mutex
	apps map[string]busApp
	// focus is where the keyboard last went in each app, as the apps tell it.
	focus map[string]dbus.ObjectPath
	// silent apps did not answer. They are left alone until then, so one that hangs does not hold up the rest.
	silent map[string]float64
	watch  *busWatch
	// ids are the made-up numbers of windows where there is no X server to number them.
	ids    map[ref]Handle
	refs   map[Handle]ref
	lastID Handle
}

func openAccessibility(session *dbus.Conn) (*accessibility, error) {
	// Apps describe themselves only while somebody asks for it. This is the switch a screen reader turns on.
	status := session.Object("org.a11y.Bus", "/org/a11y/bus")
	_ = status.SetProperty("org.a11y.Status.IsEnabled", dbus.MakeVariant(true))
	var where string
	if err := status.Call("org.a11y.Bus.GetAddress", 0).Store(&where); err != nil || where == "" {
		return nil, errors.New("this desktop's accessibility service (at-spi2-core) is not running")
	}
	return joinAccessibility(where)
}

func joinAccessibility(where string) (*accessibility, error) {
	conn, err := dbus.Connect(where)
	if err != nil {
		return nil, errors.New("this desktop's accessibility service did not let Bungee in")
	}
	a := &accessibility{conn: conn, apps: map[string]busApp{}, focus: map[string]dbus.ObjectPath{}, silent: map[string]float64{}, ids: map[ref]Handle{}, refs: map[Handle]ref{}}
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
			a.focus[s.Sender] = s.Path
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
	leave("the accessibility service")
}

// app is who is behind an address on the bus.
func (a *accessibility) app(name string) busApp {
	if (ref{name, rootPath}).none() {
		return busApp{}
	}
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
	switch err := a.ask(name, rootPath, "org.freedesktop.DBus.Properties.Get", busPrefix+"Application", "ToolkitName").Store(&v); answerOf(err) {
	case nil:
		got.toolkit, _ = v.Value().(string)
	case errSlow:
		a.hush(name)
		got.toolkit = notSaid
		return got
	}
	if pid != 0 {
		a.mu.Lock()
		a.apps[name] = got
		a.mu.Unlock()
	}
	return got
}

// adopt notes whose app speaks at an address, where that is another process than the app's own.
func (a *accessibility) adopt(name string, pid int) {
	a.mu.Lock()
	if got, ok := a.apps[name]; ok && got.pid != pid {
		got.pid = pid
		a.apps[name] = got
	}
	a.mu.Unlock()
}

func (a *accessibility) hush(name string) {
	a.mu.Lock()
	a.silent[name] = nowMs() + 3000
	a.mu.Unlock()
}

func (a *accessibility) hushed(name string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return nowMs() < a.silent[name]
}

func (a *accessibility) ask(to string, path dbus.ObjectPath, method string, args ...any) *dbus.Call {
	if (ref{to, path}).none() {
		return &dbus.Call{Err: dbus.Error{Name: "org.freedesktop.DBus.Error.UnknownObject"}}
	}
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
	// scale and shift make the places this app gives into places on the screen: many tell them in the units of
	// a scaled screen, or from the corner of their own window.
	scale   float64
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
	type asked struct{ role, state, interfaces, attributes, name, help, id, extents, actions, shown, text, labels *dbus.Call }
	calls := make([]asked, len(all))
	property := func(o dbus.BusObject, name string) *dbus.Call {
		return o.GoWithContext(ctx, "org.freedesktop.DBus.Properties.Get", 0, make(chan *dbus.Call, 1), busPrefix+"Accessible", name)
	}
	method := func(o dbus.BusObject, name string, args ...any) *dbus.Call {
		return o.GoWithContext(ctx, busPrefix+name, 0, make(chan *dbus.Call, 1), args...)
	}
	for i, e := range all {
		o := a.conn.Object(e.ref.Name, e.ref.Path)
		from := onScreen
		if a.app(e.ref.Name).toolkit == gtk4 {
			from = inWindow
		}
		calls[i] = asked{
			role: method(o, "Accessible.GetRole"), state: method(o, "Accessible.GetState"), interfaces: method(o, "Accessible.GetInterfaces"), attributes: method(o, "Accessible.GetAttributes"),
			name: property(o, "Name"), help: property(o, "Description"), id: property(o, "AccessibleId"), extents: method(o, "Component.GetExtents", from),
		}
	}
	answered := func(c *dbus.Call) *dbus.Call {
		// An answer that is there counts, however late it is looked at.
		select {
		case <-c.Done:
			return c
		default:
		}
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
		if err := errors.Join(answered(c.role).Store(&b.Role), answered(c.state).Store(&st)); err != nil {
			if answerOf(err) == errSlow {
				a.hush(e.ref.Name)
			}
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
			by := e.scale
			if by == 0 {
				by = 1
			}
			b.Rect = Rect{float64(r.X)*by + e.shift.X, float64(r.Y)*by + e.shift.Y, float64(r.W) * by, float64(r.H) * by}
		}
		o := a.conn.Object(e.ref.Name, e.ref.Path)
		if b.can("Action") {
			calls[i].actions = method(o, "Action.GetActions")
		}
		if b.Name == "" && b.needsName() {
			calls[i].labels = method(o, "Accessible.GetRelationSet")
		}
		if b.oneLine() && b.Role != rolePasswordText {
			// Only its first character, to compare with what is drawn there.
			calls[i].shown, calls[i].text = method(o, "Text.GetStringAtOffset", int32(0), uint32(0)), method(o, "Text.GetText", int32(0), int32(1))
		}
		who := a.app(e.ref.Name)
		b.PID, b.Toolkit = who.pid, who.toolkit
		e.bus = b
		out[i] = e
	}
	// The list has the names of actions as a person reads them, in the person's language, and Chromium leaves
	// them out of it. Asked for one by one they are always the same words.
	const mostActions = 8
	names := make([][]*dbus.Call, len(out))
	for i, e := range out {
		if e == nil || calls[i].actions == nil {
			continue
		}
		var acts []struct{ Name, Description, Key string }
		if answered(calls[i].actions).Store(&acts) != nil {
			continue
		}
		for k, x := range acts {
			e.bus.Actions = append(e.bus.Actions, x.Name)
			if k < mostActions {
				names[i] = append(names[i], method(a.conn.Object(e.ref.Name, e.ref.Path), "Action.GetName", int32(k)))
			}
		}
	}
	for i, e := range out {
		if e == nil {
			continue
		}
		for k, c := range names[i] {
			var s string
			if answered(c).Store(&s) == nil && s != "" {
				e.bus.Actions[k] = s
			}
		}
		if c := calls[i].labels; c != nil {
			e.bus.Name = a.label(answered(c))
		}
		if c := calls[i]; c.text != nil {
			e.bus.Hides, e.bus.Empty = e.hidden(answered(c.shown), answered(c.text))
		}
		e.info = e.bus.info()
		// A plain text often holds its words in the text and not in its name.
		if e.info.Name == "" && e.info.Type == ctText && !e.info.Password && e.info.Can.Has(CanText) {
			e.info.Name, _ = e.text()
		}
	}
	return out
}

// label is the text of what a control says it is labelled by. In GTK 3 a field has no other name.
func (a *accessibility) label(c *dbus.Call) string {
	var all []struct {
		Kind uint32
		To   []ref
	}
	if c.Store(&all) != nil {
		return ""
	}
	const labelledBy = 2
	for _, r := range all {
		for _, to := range r.To {
			var v dbus.Variant
			if r.Kind == labelledBy && a.ask(to.Name, to.Path, "org.freedesktop.DBus.Properties.Get", busPrefix+"Accessible", "Name").Store(&v) == nil {
				if s, _ := v.Value().(string); s != "" {
					return s
				}
			}
		}
	}
	return ""
}

// hidden is whether a field shows other characters than it holds, and whether it holds none.
func (e *element) hidden(shown, text *dbus.Call) (hidden, empty bool) {
	for try := 0; ; try++ {
		var s, drawn string
		var from, to int32
		if text.Store(&s) != nil {
			return false, false
		}
		if s == "" {
			return false, true
		}
		if hides("", s) {
			return true, false
		}
		// GTK 4 can also be told to show nothing at all.
		if shown.Store(&drawn, &from, &to) != nil || !(hides(drawn, s) || drawn == "" && e.bus.Toolkit == gtk4) {
			return false, false
		}
		if try == 2 {
			return true, false
		}
		// It may have changed between the two questions.
		time.Sleep(10 * time.Millisecond)
		shown, text = e.ask("Text.GetStringAtOffset", int32(0), uint32(0)), e.ask("Text.GetText", int32(0), int32(1))
	}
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
			all = append(all, &element{a: e.a, ref: k, scale: e.scale, shift: e.shift, window: e.window, chooses: e.bus.can("Selection")})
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
	set := func(s string) error { return done(e.ask("EditableText.SetTextContents", s)) }
	if err := e.tryOne(s, set, func() error { return set("") }); err != nil {
		return err
	}
	return set(s)
}

// tryOne puts the first character alone into an empty field that can't say whether it hides its text, and
// takes it back if it does.
func (e *element) tryOne(s string, put func(string) error, back func() error) error {
	if !e.info.MayHide || s == "" {
		return nil
	}
	_, n := utf8.DecodeRuneInString(s)
	if err := put(s[:n]); err != nil {
		return err
	}
	for end := nowMs() + 300; nowMs() < end; sleepMs(15) {
		i, ok := e.Fresh()
		if !ok {
			return errGone
		}
		if i.Password {
			_ = back()
			return errSecret
		}
		if !i.MayHide {
			return nil
		}
	}
	// The field did not take it, or is slow to say so. Either way it has to go before anything else is tried.
	_ = back()
	return errNo
}

func (e *element) ReplaceSelection(s string) error {
	if !e.info.Can.Has(CanValue) || (strings.ContainsAny(s, "\n\t") && !e.bus.States.has(stMultiLine)) || e.secretNow() {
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
	put := func(s string) error {
		n := len(s)
		if strings.EqualFold(e.bus.Toolkit, "qt") {
			// Qt counts in its own units, and makes the text that long with whatever is in memory.
			n = unitLen(s)
		}
		return done(e.ask("EditableText.InsertText", int32(a), s, int32(n)))
	}
	back := func() error { return done(e.ask("EditableText.DeleteText", int32(a), int32(a+1))) }
	if e.info.MayHide && s != "" {
		if err := e.tryOne(s, put, back); err != nil {
			return err
		}
		// The first character is in.
		_, n := utf8.DecodeRuneInString(s)
		s, a = s[n:], a+1
	}
	if s == "" {
		return nil
	}
	return put(s)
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
	// All apps at once: each has to answer for itself, and one that hangs must not hold up the others.
	apps := a.children(ref{registry, rootPath})
	windows := make([][]ref, len(apps))
	var wait sync.WaitGroup
	for i, app := range apps {
		if app.none() || a.hushed(app.Name) {
			continue
		}
		wait.Add(1)
		go func() {
			defer wait.Done()
			ctx, done := context.WithTimeout(context.Background(), 700*time.Millisecond)
			defer done()
			if err := a.conn.Object(app.Name, app.Path).CallWithContext(ctx, busPrefix+"Accessible.GetChildren", 0).Store(&windows[i]); answerOf(err) == errSlow {
				a.hush(app.Name)
			}
		}()
	}
	wait.Wait()
	for _, some := range windows {
		for _, w := range some {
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

// focused is the control with the keyboard. What the app told last is checked with the control itself; a
// window that says nothing is searched. Nil when it can't be found: then nothing may be typed.
func (a *accessibility) focused(front func() *element) Node {
	root := front()
	if root == nil {
		return nil
	}
	a.mu.Lock()
	last := ref{root.ref.Name, a.focus[root.ref.Name]}
	a.mu.Unlock()
	if !last.none() {
		if e := a.one(&element{a: a, ref: last, scale: root.scale, shift: root.shift, window: root.window}); e != nil && e.info.Focused {
			return e.innermost()
		}
	}
	if n := root.focusedBelow(); n != nil {
		return n.innermost()
	}
	return nil
}

// focusedBelow looks for a control with the keyboard inside this one.
func (e *element) focusedBelow() *element {
	queue := []*element{e}
	for seen := 0; len(queue) > 0 && seen < 400; seen++ {
		n := queue[0]
		queue = queue[1:]
		for _, k := range n.Children() {
			if i := k.Info(); i.Focused {
				return k.(*element)
			} else if !i.Offscreen {
				queue = append(queue, k.(*element))
			}
		}
	}
	return nil
}

// innermost is the one inside, where a box says that it has the keyboard as well as the field in it. The
// field may be one for a password, and the box does not say so.
func (e *element) innermost() *element {
	for range maxDepth {
		if e.info.Password || e.bus.oneLine() {
			break
		}
		in := e.focusedBelow()
		if in == nil {
			break
		}
		e = in
	}
	return e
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
