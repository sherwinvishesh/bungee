//go:build !fake

// The real thing: the helper's own Windows layer on a real window. Only for a Windows computer with
// someone's desktop on it, and only when asked for, because it moves the pointer and types:
//
//	set BUNGEE_LIVE=1 && go test -run Live -v .
//
// The window is made by this same test program, started a second time.

package main

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"
	"unsafe"
)

const liveTitle = "Bungee live test"

func TestMain(m *testing.M) {
	if os.Getenv("BUNGEE_LIVE_WINDOW") == "1" {
		liveWindow()
		return
	}
	os.Exit(m.Run())
}

// liveWindow shows a dialog with a name, a password, a box to tick and a button that writes in the title.
func liveWindow() {
	runtime.LockOSThread()
	def, register, move := user32.NewProc("DefWindowProcW"), user32.NewProc("RegisterClassExW"), user32.NewProc("SetWindowTextW")
	proc := syscall.NewCallback(func(h, msg, w, l uintptr) uintptr {
		switch msg {
		case 0x0111: // a control was used
			if w&0xffff == 4 {
				move.Call(h, uintptr(unsafe.Pointer(wide(liveTitle+" pressed"))))
			}
		case 0x0002:
			os.Exit(0)
		}
		r, _, _ := def.Call(h, msg, w, l)
		return r
	})
	type class struct {
		size, style             uint32
		proc                    uintptr
		extra, more             int32
		me, icon, cursor, brush uintptr
		menu, name              *uint16
		small                   uintptr
	}
	c := class{proc: proc, brush: 16, name: wide("BungeeLiveTest")}
	c.size = uint32(unsafe.Sizeof(c))
	register.Call(uintptr(unsafe.Pointer(&c)))
	make := func(class, text string, style, x, y, w, h, parent, id uintptr) uintptr {
		r, _, _ := pCreateWindow.Call(0, uintptr(unsafe.Pointer(wide(class))), uintptr(unsafe.Pointer(wide(text))), style, x, y, w, h, parent, id, 0, 0)
		return r
	}
	const shown, child, tab, border = 0x10000000, 0x40000000, 0x00010000, 0x00800000
	top := make("BungeeLiveTest", liveTitle, shown|0x00CF0000, 200, 200, 460, 320, 0, 0)
	make("STATIC", "Name", shown|child, 20, 20, 100, 24, top, 0)
	make("EDIT", "Ada", shown|child|tab|border, 130, 20, 250, 24, top, 1)
	make("STATIC", "Password", shown|child, 20, 60, 100, 24, top, 0)
	make("EDIT", secretText, shown|child|tab|border|esPassword, 130, 60, 250, 24, top, 2)
	make("BUTTON", "I agree", shown|child|tab|3, 130, 100, 200, 24, top, 3)
	make("BUTTON", "Send", shown|child|tab, 130, 140, 100, 32, top, 4)
	var msg wMsg
	for {
		if r, _, _ := pGetMessage.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0); int32(r) <= 0 {
			return
		}
		// Without this, typed characters never become text.
		pTranslateMessage.Call(uintptr(unsafe.Pointer(&msg)))
		pDispatchMessage.Call(uintptr(unsafe.Pointer(&msg)))
	}
}

const secretText = "live-test-password"

func TestLive(t *testing.T) {
	if os.Getenv("BUNGEE_LIVE") != "1" {
		t.Skip("set BUNGEE_LIVE=1 to run this on a real desktop")
	}
	window := exec.Command(os.Args[0])
	window.Env = append(os.Environ(), "BUNGEE_LIVE_WINDOW=1")
	if err := window.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = window.Process.Kill() }()

	runtime.LockOSThread()
	desk := newDesktop()
	out := &bytes.Buffer{}
	h := newHelper(desk, out, os.Getpid(), nil)
	if err := desk.Start(h.hear); err != nil {
		t.Fatal(err)
	}
	desk.Enter()
	t.Logf("%s, %d screens, locked: %v", desk.System(), len(desk.Displays()), desk.Locked())

	id := ""
	for end := time.Now().Add(10 * time.Second); id == "" && time.Now().Before(end); time.Sleep(100 * time.Millisecond) {
		for _, w := range desk.Windows() {
			if strings.HasPrefix(w.Title, liveTitle) {
				id = windowID(w.ID)
			}
		}
	}
	if id == "" {
		t.Fatal("the test window is not in the list of windows")
	}
	var last Obj
	look := func() {
		t.Helper()
		v, err := h.snapshot(Params{"window": id, "maxElements": 200.0, "timeoutMs": 5000.0})
		if err != nil {
			t.Fatal(err)
		}
		last = v.(Obj)
	}
	element := func(role, name string) Obj {
		for _, e := range last["elements"].([]Obj) {
			if e["role"] == role && (name == "" || e["name"] == name) {
				return e
			}
		}
		t.Fatalf("no %s %q among %v", role, name, last["elements"])
		return nil
	}
	do := func(mode string, a Obj) {
		t.Helper()
		v, err := h.act(Params{"mode": mode, "action": a})
		if err != nil || v.(Obj)["ok"] != true {
			t.Fatalf("%v: %v %v", a["kind"], v, err)
		}
	}
	target := func(e Obj) Obj { return Obj{"snapshotId": last["id"], "ref": e["ref"]} }

	look()
	if s := fmt.Sprint(last); strings.Contains(s, secretText) {
		t.Fatal("the password was read")
	}
	hidden := element("securefield", "")
	if v, _ := h.act(Params{"mode": "drive", "action": Obj{"kind": "type", "target": target(hidden), "text": "x"}}); v.(Obj)["reason"] != "secure-field" {
		t.Fatalf("typing into a password field: %v", v)
	}
	do("background", Obj{"kind": "setValue", "target": target(element("textfield", "")), "value": "Grace"})
	do("background", Obj{"kind": "setChecked", "target": target(element("checkbox", "I agree")), "checked": true})
	do("background", Obj{"kind": "press", "target": target(element("button", "Send"))})
	time.Sleep(300 * time.Millisecond)
	look()
	if e := element("textfield", ""); e["value"] != "Grace" {
		t.Errorf("the name is %v", e["value"])
	}
	if e := element("checkbox", "I agree"); e["checked"] != true {
		t.Errorf("the box is %v", e["checked"])
	}
	if title := last["window"].(Obj)["title"]; title != liveTitle+" pressed" {
		t.Errorf("the title is %v", title)
	}
	do("drive", Obj{"kind": "setValue", "target": target(element("textfield", "")), "value": ""})
	do("drive", Obj{"kind": "press", "target": target(element("textfield", ""))})
	do("drive", Obj{"kind": "type", "text": "Ida 🦊"})
	time.Sleep(300 * time.Millisecond)
	look()
	if e := element("textfield", ""); e["value"] != "Ida 🦊" {
		t.Errorf("typed %v", e["value"])
	}
	shot, err := h.screenshot(Params{"window": id, "maxEdge": 400.0})
	if err != nil {
		t.Errorf("no picture: %v", err)
	} else if shot.(Obj)["width"].(int) < 100 {
		t.Errorf("a picture %v wide", shot.(Obj)["width"])
	}
	if n := len(h.desk.Installed()); n == 0 {
		t.Error("no installed apps were found")
	}
	do("background", Obj{"kind": "closeWindow", "window": id})
}
