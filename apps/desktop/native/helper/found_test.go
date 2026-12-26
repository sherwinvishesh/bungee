//go:build linux || onmac

// What a real Linux desktop and a second pair of eyes found, each with the case that showed it.

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/godbus/dbus/v5"
	"github.com/jezek/xgb"
	"github.com/jezek/xgb/xproto"
)

func TestScaledScreens(t *testing.T) {
	seen := Rect{100, 80, 1040, 1120}
	for _, c := range []struct {
		told Rect
		want float64
	}{
		{Rect{100, 80, 1040, 1120}, 1}, {Rect{99, 60, 1042, 1145}, 1}, {Rect{50, 40, 520, 560}, 2}, {Rect{49, 30, 522, 585}, 2},
		{Rect{80, 64, 832, 896}, 1.25}, {Rect{0, 0, 520, 1120}, 1}, {Rect{}, 1}, {Rect{0, 0, 90, 90}, 1},
	} {
		if got := scaleOf(c.told, seen); got != c.want {
			t.Errorf("%v: %v, not %v", c.told, got, c.want)
		}
	}
}

func TestWhoGuardedAndBoxedAppsAre(t *testing.T) {
	was := procFolder
	procFolder = t.TempDir() + "/"
	t.Cleanup(func() { procFolder = was })
	write := func(pid int, name, text string) {
		p := filepath.Join(procFolder, itoa(pid), name)
		_ = os.MkdirAll(filepath.Dir(p), 0o700)
		if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	d := &desktop{}
	names := func(pid int) []string {
		a := d.identify(pid, "", "", "")
		return append([]string{a.Exe}, a.Also...)
	}
	// It does not let its program be looked at, and its short name is cut.
	write(10, "cmdline", "/usr/lib/polkit-kde-authentication-agent-1\x00")
	write(11, "comm", "polkit-kde-auth\n")
	write(12, "comm", "polkit-kde-other\n")
	for pid, want := range map[int]bool{10: true, 11: true, 12: false} {
		if n := names(pid); isSystemPrompt(n...) != want {
			t.Errorf("%d: %q", pid, n)
		}
	}
	// On the bus somebody else speaks for an app in a box.
	write(20, "comm", "xdg-dbus-proxy\n")
	write(20, "root/.flatpak-info", "[Application]\nname=org.keepassxc.KeePassXC\n[Instance]\ninstance-id=77\n")
	if n := names(20); !slices.Contains(n, "org.keepassxc.keepassxc") {
		t.Errorf("%q", n)
	}
	if _, run := flatpakOf(20); run != "77" {
		t.Errorf("run %q", run)
	}
}

func TestTheBusWithAppsThatMisbehave(t *testing.T) {
	where := startBus(t)
	f := newBusForm(t, where, 0, 0)
	f.do(func() { f.quiet = true })
	// An app that never answers.
	hung, err := dbus.Connect(where)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { hung.Close() })
	_ = hung.Export(busAccessible{&busNode{app: f, slow: time.Hour}}, "/other", busPrefix+"Accessible")
	_ = hung.ExportMethodTable(map[string]any{"GetChildren": func() ([]ref, *dbus.Error) { time.Sleep(time.Hour); return nil, nil }}, rootPath, busPrefix+"Accessible")
	f.do(func() { f.others = []ref{{hung.Names()[0], rootPath}} })
	win := f.at["Sign up"]
	label := f.add(win, &busNode{role: roleLabel, name: "Town", rect: [4]int32{10, 380, 80, 20}, ifaces: []string{"Component"}})
	f.add(win, &busNode{role: roleText, name: "", by: label, text: "Leeds", states: []int{stEditable}, ifaces: []string{"Component", "Text", "EditableText"}, rect: [4]int32{10, 400, 200, 30}})
	term := f.add(win, &busNode{role: roleTerminal, name: "Terminal", text: "$ ", ifaces: []string{"Component", "Text"}, rect: [4]int32{10, 440, 200, 30}})
	box := f.add(win, &busNode{role: rolePanel, name: "KPasswordLineEdit", ifaces: []string{"Component"}, rect: [4]int32{10, 480, 200, 30}})
	f.add(box, &busNode{role: rolePasswordText, name: "inside", states: []int{stEditable}, ifaces: []string{"Component", "Text"}, rect: [4]int32{10, 480, 200, 30}})

	a, err := joinAccessibility(where)
	if err != nil {
		t.Fatal(err)
	}
	begun := nowMs()
	if n := len(a.frames()); n != 1 || nowMs()-begun > 1500 {
		t.Errorf("%d windows after %.0f ms", n, nowMs()-begun)
	}
	begun = nowMs()
	frames := a.frames()
	if len(frames) != 1 || nowMs()-begun > 300 {
		t.Fatalf("the second time: %d windows after %.0f ms", len(frames), nowMs()-begun)
	}
	kids := map[string]*element{}
	for _, k := range frames[0].Children() {
		if k.Info().Type != ctText {
			kids[k.Info().Name] = k.(*element)
		}
	}
	if kids["Town"] == nil || kids["Town"].info.Type != ctEdit {
		t.Error("a field goes by its label")
	}
	if !kids["Send"].info.Can.Has(CanInvoke) || kids["Send"].Invoke() != nil || !slices.Contains(f.notes(), "Click Send") {
		t.Errorf("an action whose name is not in the list: %q, %v", kids["Send"].bus.Actions, f.notes())
	}
	if kids[term.name].info.ReadOnly {
		t.Error("a terminal takes keys")
	}
	// The box says that it has the keyboard, and so does the password field inside it.
	f.at["Name"].set(stFocused, false)
	box.set(stFocused, true)
	f.at["inside"].set(stFocused, true)
	if n := a.focused(func() *element { return a.frames()[0] }); n == nil || !n.Info().Password {
		t.Errorf("the password field in the box has the keyboard: %+v", n)
	}
	// Qt counts letters in its own way.
	f.do(func() { f.kit = "Qt" })
	b, err := joinAccessibility(where)
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range b.frames()[0].Children() {
		if k.Info().Name == "Name" {
			if err := k.ReplaceSelection("é🦊"); err != nil || f.text("Name") != "Adaé🦊" {
				t.Errorf("%v: %q", err, f.text("Name"))
			}
		}
	}
}

func TestX11Keyboards(t *testing.T) {
	a := newXApp(t)
	w := a.window("Notes", "Notes", 100, 80, 300, 200, 0x3366CC)
	time.Sleep(200 * time.Millisecond)
	a.stack(w)
	d := &desktop{}
	x, err := openX(&wrote{})
	if err != nil {
		t.Fatal(err)
	}
	d.x = x
	x.begin()
	// A keyboard with "=" above the 0, as in Germany.
	was := x.keyTable()
	per := byte(was.per)
	zero, _, _ := was.keyOf('0', 0)
	equal, _, _ := was.keyOf('=', 0)
	row := func(code xproto.Keycode) []xproto.Keysym {
		return slices.Clone(was.syms[(int(code)-was.first)*was.per:][:was.per])
	}
	put := func(code xproto.Keycode, syms []xproto.Keysym) {
		xproto.ChangeKeyboardMappingChecked(a.c, 1, code, per, syms).Check()
	}
	old0, oldE := row(zero), row(equal)
	t.Cleanup(func() { put(zero, old0); put(equal, oldE); time.Sleep(300 * time.Millisecond) })
	new0 := slices.Clone(old0)
	for i := range new0 {
		new0[i] = []xproto.Keysym{'0', '='}[i%2]
	}
	put(zero, new0)
	put(equal, make([]xproto.Keysym, per))
	time.Sleep(400 * time.Millisecond)
	a.take()
	c, _ := parseKeys("ctrl+=")
	if !x.keys(chord(c)) {
		t.Error("ctrl+= was not sent")
	}
	c, _ = parseKeys("ctrl+0")
	x.keys(chord(c))
	if _, got := a.take(); !slices.Equal(got, []string{"chord 0xffe1 with 4", "chord 0x3d with 5", "chord 0x30 with 4"}) {
		t.Errorf("the app got %v", got)
	}

	// Somebody takes the whole keyboard, first a menu and then a lock over everything.
	if d.Taken() || d.Locked() {
		t.Error("nobody has it yet")
	}
	other, err := xgb.NewConn()
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	if r, err := xproto.GrabKeyboard(other, false, a.root, 0, xproto.GrabModeAsync, xproto.GrabModeAsync).Reply(); err != nil || r.Status != xproto.GrabStatusSuccess {
		t.Fatal(r, err)
	}
	if !d.Taken() || d.Locked() {
		t.Error("somebody has the keyboard, and the screen is not locked")
	}
	g, _ := xproto.GetGeometry(a.c, xproto.Drawable(a.root)).Reply()
	lock, _ := xproto.NewWindowId(other)
	xproto.CreateWindow(other, 0, lock, a.root, 0, 0, g.Width, g.Height, 0, xproto.WindowClassInputOutput, 0, xproto.CwOverrideRedirect, []uint32{1})
	xproto.MapWindow(other, lock)
	time.Sleep(100 * time.Millisecond)
	if !d.Locked() {
		t.Error("the screen is locked")
	}
	xproto.DestroyWindow(other, lock)
	xproto.UngrabKeyboard(other, 0)
	time.Sleep(100 * time.Millisecond)
	if d.Taken() || d.Locked() {
		t.Error("it was given back")
	}

	// Another workspace.
	a.set(a.root, "_NET_CURRENT_DESKTOP", xproto.AtomCardinal, 32, words(0))
	for at, want := range map[uint32]bool{0: false, 1: true, 0xffffffff: false} {
		a.set(w, "_NET_WM_DESKTOP", xproto.AtomCardinal, 32, words(at))
		time.Sleep(50 * time.Millisecond)
		if x.elsewhere(w) != want {
			t.Errorf("on workspace %d: %v", at, !want)
		}
	}
	// The clipboard: too much for one piece, and another text of the same length.
	if x.setClipboard(strings.Repeat("x", clipMost+1)) == nil {
		t.Error("too long a text was taken")
	}
	_ = x.setClipboard("one")
	c1, _ := x.clipboard()
	_ = x.setClipboard("two")
	c2, _ := x.clipboard()
	if c1.Stamp == c2.Stamp {
		t.Error(fmt.Sprint("the same mark for two texts: ", c1.Stamp))
	}
}
