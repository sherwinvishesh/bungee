//go:build linux || onmac

// The whole Linux helper as it starts on a desktop: it finds the session bus, the accessibility bus and the
// display by itself. The app is played by the test, on both of them.

package main

import (
	"bytes"
	"encoding/base64"
	"image/png"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/godbus/dbus/v5"
	"github.com/jezek/xgb/xproto"
	"github.com/jezek/xgb/xtest"
)

type safeBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *safeBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}
func (s *safeBuffer) String() string { s.mu.Lock(); defer s.mu.Unlock(); return s.b.String() }

type busStatus struct {
	address string
	mu      sync.Mutex
	on      bool
}

func (b *busStatus) GetAddress() (string, *dbus.Error) { return b.address, nil }
func (b *busStatus) Get(_, name string) (dbus.Variant, *dbus.Error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return dbus.MakeVariant(name == "IsEnabled" && b.on), nil
}
func (b *busStatus) Set(_, _ string, v dbus.Variant) *dbus.Error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.on = v.Value().(bool)
	return nil
}
func (b *busStatus) isOn() bool { b.mu.Lock(); defer b.mu.Unlock(); return b.on }

type live struct {
	*Helper
	t      *testing.T
	form   *busForm
	status *busStatus
	out    *safeBuffer
	last   Obj
}

func liveSession(t *testing.T, left, top int32) *live {
	address := startBus(t)
	t.Setenv("DBUS_SESSION_BUS_ADDRESS", address)
	home := t.TempDir()
	t.Setenv("XDG_DATA_HOME", home)
	t.Setenv("XDG_DATA_DIRS", "/nowhere")
	if err := os.MkdirAll(filepath.Join(home, "applications"), 0o700); err != nil {
		t.Fatal(err)
	}
	entry := "[Desktop Entry]\nType=Application\nName=Form\nExec=form %U\nStartupWMClass=Form\n"
	if err := os.WriteFile(filepath.Join(home, "applications", "org.example.Form.desktop"), []byte(entry), 0o600); err != nil {
		t.Fatal(err)
	}
	l := &live{t: t, form: newBusForm(t, address, left, top), status: &busStatus{address: address}, out: &safeBuffer{}}
	c, err := dbus.Connect(address)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	_ = c.Export(l.status, "/org/a11y/bus", "org.a11y.Bus")
	_ = c.Export(l.status, "/org/a11y/bus", "org.freedesktop.DBus.Properties")
	_, _ = c.RequestName("org.a11y.Bus", 0)
	if _, err := os.Stat("/proc/self"); err != nil {
		proc := t.TempDir()
		_ = os.Mkdir(filepath.Join(proc, itoa(os.Getpid())), 0o700)
		was := procFolder
		procFolder = proc + "/"
		t.Cleanup(func() { procFolder = was })
	}
	desk := &desktop{}
	l.Helper = newHelper(desk, l.out, 4242, nil)
	if err := desk.Start(l.hear); err != nil {
		t.Fatal(err)
	}
	if !l.status.isOn() {
		t.Error("apps were not asked to describe themselves")
	}
	return l
}

func (l *live) look() []Obj {
	l.t.Helper()
	v, err := l.snapshot(Params{"maxElements": 200.0, "timeoutMs": 5000.0})
	if err != nil {
		l.t.Fatal(err)
	}
	l.last = v.(Obj)
	return l.last["elements"].([]Obj)
}

func (l *live) target(name string) Obj {
	l.t.Helper()
	for _, e := range l.last["elements"].([]Obj) {
		if e["name"] == name {
			return Obj{"snapshotId": l.last["id"], "ref": e["ref"], "expect": Obj{"role": e["role"], "name": name}}
		}
	}
	l.t.Fatalf("no %q among %v", name, l.last["elements"])
	return nil
}

func (l *live) do(mode string, a Obj) Obj {
	l.t.Helper()
	l.asked = l.halts.Load()
	v, err := l.act(Params{"mode": mode, "timeoutMs": 8000.0, "action": a})
	if err != nil {
		l.t.Fatal(err)
	}
	return v.(Obj)
}

func (l *live) want(o Obj, ok bool, word string) {
	l.t.Helper()
	if o["ok"] != ok || (o["delivered"] != word && o["reason"] != word) {
		l.t.Errorf("wanted %v %s, got %v (the app: %v)", ok, word, o, l.form.notes())
	}
}

func TestSessionOnWayland(t *testing.T) {
	t.Setenv("DISPLAY", "")
	t.Setenv("WAYLAND_DISPLAY", "wayland-0")
	l := liveSession(t, 0, 0)
	all := l.look()
	w, _ := l.last["window"].(Obj)
	if w["title"] != "Sign up" || len(all) < 8 || strings.Contains(l.out.String(), busSecret) {
		t.Fatalf("%v: %v", w, all)
	}
	l.want(l.do("background", Obj{"kind": "press", "target": l.target("Send")}), true, viaControl)
	l.want(l.do("background", Obj{"kind": "setValue", "target": l.target("Name"), "value": "Grace"}), true, viaControl)
	l.want(l.do("background", Obj{"kind": "setChecked", "target": l.target("I agree"), "checked": true}), true, viaControl)
	l.want(l.do("background", Obj{"kind": "setValue", "target": l.target("Size"), "value": "7"}), true, viaControl)
	l.want(l.do("background", Obj{"kind": "scroll", "target": l.target("One"), "direction": "down", "amount": 2.0}), true, viaControl)
	for _, a := range []Obj{{"kind": "key", "combo": "enter"}, {"kind": "type", "text": "x"}, {"kind": "click", "point": Obj{"x": 20.0, "y": 20.0}}} {
		o := l.do("drive", a)
		l.want(o, false, "not-supported")
		if !strings.Contains(o["detail"].(string), "Wayland") {
			t.Errorf("it does not say why: %v", o)
		}
	}
	l.want(l.do("background", Obj{"kind": "type", "target": l.target("Password"), "text": "x"}), false, "secure-field")
	work, urgent := l.handlers()
	c, _ := work["capabilities"](nil)
	on, _ := urgent["listen"](Params{"on": true})
	if caps := c.(Obj); caps["screenRecording"] != false || on != false || len(caps["notes"].([]string)) != 1 {
		t.Errorf("%v, listening %v", caps, on)
	}
	if n := l.form.notes(); slices.Contains(n, "READ A PASSWORD") || !slices.Contains(n, "Click Send") {
		t.Errorf("the app: %v", n)
	}
	l.desk.Stop()
	if l.status.isOn() {
		t.Error("the accessibility switch was not put back")
	}
}

func TestSessionOnX11(t *testing.T) {
	a := newXApp(t)
	t.Setenv("WAYLAND_DISPLAY", "")
	t.Setenv("XDG_SESSION_TYPE", "x11")
	win := a.window("Sign up", "Form", 100, 80, 400, 500, 0x3366CC)
	other := a.window("Elsewhere", "Other", 700, 100, 200, 200, 0x33CC66)
	time.Sleep(200 * time.Millisecond)
	a.stack(other, win)
	l := liveSession(t, 100, 80)
	l.look()
	app, w := l.last["app"].(Obj), l.last["window"].(Obj)
	if app["appId"] != "org.example.form" || app["name"] != "Form" || app["frontmost"] != true || w["title"] != "Sign up" || w["focused"] != true {
		t.Fatalf("looked at %v in %v", app, w)
	}
	where := map[any]any{}
	for _, e := range l.last["elements"].([]Obj) {
		where[e["name"]] = e["bounds"]
	}
	if b := where["Name"].(Obj); b["x"] != 110.0 || b["y"] != 120.0 || b["width"] != 200.0 {
		t.Errorf("the name field is at %v", b)
	}
	a.take()

	// Through the control, then with real keys and the real pointer.
	l.want(l.do("background", Obj{"kind": "press", "target": l.target("Send")}), true, viaControl)
	l.want(l.do("background", Obj{"kind": "type", "target": l.target("Name"), "text": " L"}), true, viaControl)
	l.want(l.do("drive", Obj{"kind": "type", "text": "Hé!"}), true, viaScreen)
	l.want(l.do("drive", Obj{"kind": "key", "combo": "ctrl+s"}), true, viaScreen)
	l.want(l.do("drive", Obj{"kind": "click", "point": Obj{"x": 150.0, "y": 460.0}}), true, viaScreen)
	text, got := a.take()
	if text != "Hé!" || !slices.Equal(got, []string{"chord 0x73 with 4", "button 1 at 150 460"}) {
		t.Errorf("the app got %q and %v", text, got)
	}
	// Another app's place, and another app in front.
	l.want(l.do("drive", Obj{"kind": "click", "point": Obj{"x": 1000.0, "y": 700.0}}), false, "target-changed")
	// A password field with the keyboard, told by the app itself.
	l.form.focus(l.form.at["Password"])
	time.Sleep(100 * time.Millisecond)
	l.want(l.do("drive", Obj{"kind": "type", "text": "x"}), false, "secure-field")
	l.want(l.do("drive", Obj{"kind": "key", "combo": "ctrl+v"}), false, "secure-field")
	if text, got := a.take(); text != "" || len(got) != 0 {
		t.Errorf("keys went to a password field: %q %v", text, got)
	}

	// A picture of the window, with the password field painted over.
	v, err := l.screenshot(Params{"window": w["id"], "maxEdge": 2000.0, "masks": []any{where["Password"]}})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := base64.StdEncoding.DecodeString(v.(Obj)["png"].(string))
	img, err := png.Decode(bytes.NewReader(raw))
	if err != nil || img.Bounds().Dx() != 400 {
		t.Fatalf("%v %v", err, img)
	}
	if r, g, b, _ := img.At(100, 95).RGBA(); r|g|b != 0 {
		t.Error("the password field shows")
	}
	if _, _, b, _ := img.At(100, 60).RGBA(); b>>8 != 0xCC {
		t.Error("the rest of the window does not show")
	}

	// The person presses Esc twice, from any app.
	yes := true
	if !l.listen(&yes, nil) {
		t.Fatal("not listening")
	}
	time.Sleep(200 * time.Millisecond)
	desk := l.desk.(*desktop)
	esc, _, _ := desk.x.keyTable().keyOf(0xff1b, 0)
	for range 2 {
		xtest.FakeInput(a.c, xproto.KeyPress, byte(esc), 0, a.root, 0, 0, 0)
		xtest.FakeInput(a.c, xproto.KeyRelease, byte(esc), 0, a.root, 0, 0, 0)
	}
	time.Sleep(200 * time.Millisecond)
	if n := strings.Count(l.out.String(), `"key":"escape"`); n != 2 {
		t.Errorf("heard Esc %d times: %s", n, l.out.String())
	}

	// Bungee's own windows.
	l.own.put([]int{os.Getpid()})
	l.want(l.do("drive", Obj{"kind": "key", "combo": "enter", "appId": "org.example.form"}), false, "own-window")
	if n := l.form.notes(); slices.Contains(n, "READ A PASSWORD") {
		t.Error("the password's text was asked for")
	}
}
