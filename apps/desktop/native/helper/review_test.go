//go:build fake || (!windows && !linux)

// What an independent review of the helper proved wrong on 25 December 2026, each with the sequence that
// showed it. In most of them something happens on the screen between a check and the act.

package main

import (
	"bytes"
	"image"
	"image/color"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
)

// hooked lets a test do something just as the helper touches the desktop.
type hooked struct {
	*fakeDesktop
	point    func(Mouse)
	activate func(Handle)
	keys     func([]Key)
	open     func()
	openURL  func()
	stuck    bool
}

func (h *hooked) Point(ms []Mouse) bool {
	r := h.fakeDesktop.Point(ms)
	if h.point != nil {
		for _, m := range ms {
			h.point(m)
		}
	}
	return r
}
func (h *hooked) Activate(id Handle) bool {
	r := h.fakeDesktop.Activate(id)
	if h.activate != nil {
		h.activate(id)
	}
	return r
}
func (h *hooked) Keys(k []Key) bool {
	r := h.fakeDesktop.Keys(k)
	if h.keys != nil {
		h.keys(k)
	}
	return r
}
func (h *hooked) Open(a App) error {
	if h.open == nil {
		return h.fakeDesktop.Open(a)
	}
	h.open()
	return nil
}
func (h *hooked) OpenURL(e, u string) error {
	if h.openURL == nil {
		return h.fakeDesktop.OpenURL(e, u)
	}
	h.openURL()
	return nil
}
func (h *hooked) Minimize(id Handle, on bool) bool { return h.stuck || h.fakeDesktop.Minimize(id, on) }

func hook(t *testing.T) (*rig, *hooked) {
	d, at := scene()
	hk := &hooked{fakeDesktop: d}
	out := &bytes.Buffer{}
	h := newHelper(hk, out, me, []int{os.Getpid()})
	_ = d.Start(h.hear)
	h.tryOut(nil)
	return &rig{Helper: h, t: t, d: d, at: at, out: out}, hk
}

// everyday is what the engine sends as a matter of course.
var everyday = []any{"find-again", "still-first", "real-keys", "true-press"}

func (r *rig) count(prefix string) (n int) {
	for _, s := range r.d.notes() {
		if strings.HasPrefix(s, prefix) {
			n++
		}
	}
	return n
}

func TestAStopCoversWhatWasWaitingItsTurn(t *testing.T) {
	t.Parallel()
	r, _ := hook(t)
	r.look(nil)
	slow, fast := make(chan job, 4), make(chan job, 4)
	var wg sync.WaitGroup
	wg.Add(2)
	busy := map[string]handler{"busy": func(Params) (any, error) { sleepMs(120); return true, nil }, "act": r.act}
	_, urgent := r.handlers()
	go r.queue(slow, &wg)
	go r.queue(fast, &wg)
	typing := `{"id":2,"m":"act","p":{"mode":"drive","action":{"kind":"type","text":"hello"}}}`
	r.take(`{"id":1,"m":"busy"}`, busy, urgent, slow, fast)
	r.take(typing, busy, urgent, slow, fast)
	r.take(`{"id":3,"m":"releaseAll"}`, busy, urgent, slow, fast)
	// The next task comes in right behind the stop. It is not stopped by it.
	r.take(strings.Replace(typing, "hello", "next", 1), busy, urgent, slow, fast)
	close(slow)
	close(fast)
	wg.Wait()
	if got := r.at["name"].text; got != "Adanext" {
		t.Fatalf("the field holds %q", got)
	}
	if !strings.Contains(r.out.String(), `"reason":"paused"`) {
		t.Fatalf("said %s", r.out.String())
	}
}

func TestAStopCoversEveryKindOfStep(t *testing.T) {
	t.Parallel()
	r, hk := hook(t)
	box := r.at["color"]
	box.info.ReadOnly = false // one that takes any text
	r.look(nil)
	box.did = func() { r.releaseAll() }
	r.refused(r.do("background", Obj{"kind": "select", "target": r.target("Colour"), "option": "Purple"}), "paused")
	if box.text != "Red" {
		t.Fatalf("it wrote %q after the stop", box.text)
	}
	r.d.front = 2
	hk.activate = func(Handle) { r.releaseAll() }
	r.refused(r.do("drive", Obj{"kind": "scroll", "target": r.target("Name"), "direction": "down"}), "paused")
	r.d.front = 2
	r.refused(r.do("drive", Obj{"kind": "press", "target": r.target("Draw")}), "paused")
	if r.count("wheel")+r.count("left") > 0 {
		t.Fatalf("did %v", r.d.notes())
	}
}

func TestAPressIsNeverDoneTwice(t *testing.T) {
	t.Parallel()
	r, _ := hook(t)
	r.look(Params{"tryOut": everyday})
	send, old := r.target("Send"), r.at["send"]
	anew := *old
	old.late = errGone
	old.did = func() { old.gone = true; r.d.find(1).root.add(&anew) }
	r.worked(r.do("background", Obj{"kind": "press", "target": send}), viaControl)
	if n := r.count("invoke Send"); n != 1 {
		t.Fatalf("pressed %d times", n)
	}
	// An error that does not say whether it was pressed does not lead to a click on top of it.
	r, _ = hook(t)
	r.look(nil)
	r.at["send"].late = errUnsure
	r.refused(r.do("drive", Obj{"kind": "press", "target": r.target("Send")}), "driver-error")
	if r.count("left") != 0 || r.count("invoke Send") != 1 {
		t.Fatalf("did %v", r.d.notes())
	}
}

func TestEveryClickIsLookedAtAgain(t *testing.T) {
	t.Parallel()
	cover := func(r *rig, from float64) {
		r.d.put(Window{ID: 77, PID: 70, Exe: "consent.exe", App: "Prompt", Rect: Rect{0, from, 3000, 1500}, Enabled: true})
		r.d.front = 77
	}
	r, hk := hook(t)
	r.look(nil)
	hk.point = func(m Mouse) {
		if m.Kind == LeftUp {
			hk.point = nil
			cover(r, 0)
		}
	}
	r.refused(r.do("drive", Obj{"kind": "click", "target": r.target("Draw"), "count": 2.0}), "target-changed")
	if r.count("left down") != 1 {
		t.Fatalf("clicked into the prompt: %v", r.d.notes())
	}

	r, hk = hook(t)
	r.look(nil)
	hk.point = func(m Mouse) {
		if m.Kind == LeftDown {
			hk.point = nil
			cover(r, 535)
		}
	}
	r.refused(r.do("drive", Obj{"kind": "drag", "target": r.target("One"), "onto": r.target("Two")}), "driver-error")
	n := r.d.notes()
	if esc, up := slices.Index(n, "keys <escape>"), slices.IndexFunc(n, func(s string) bool { return strings.HasPrefix(s, "left up") }); esc < 0 || up < esc {
		t.Fatalf("it was dropped there: %v", n)
	}
}

func TestWhatTookItsPlaceIsNotClicked(t *testing.T) {
	t.Parallel()
	r, hk := hook(t)
	r.look(nil)
	r.d.front = 2
	hk.activate = func(Handle) {
		r.at["canvas"].gone = true
		r.d.find(1).root.add(r.d.node(ctButton, "Delete everything", r.at["canvas"].info.Rect, CanInvoke))
	}
	r.refused(r.do("drive", Obj{"kind": "press", "target": r.target("Draw")}), "target-gone")
	hk.activate = func(Handle) { r.at["send"].info.Name = "Pay now" }
	r.d.front = 2
	r.at["send"].info.Can = 0
	r.refused(r.do("drive", Obj{"kind": "press", "target": r.target("Send")}), "target-changed")
	r.nothing()
}

func TestTextWaitsForASlowApp(t *testing.T) {
	t.Parallel()
	r, hk := hook(t)
	r.look(Params{"tryOut": everyday})
	// The app takes the Tab, and moves on to the password a tenth of a second later.
	moved := make(chan bool)
	hk.keys = func(k []Key) {
		if k[0].VK == vkTab {
			hk.keys = nil
			go func() { sleepMs(100); r.d.setFocus(r.at["password"]); close(moved) }()
		}
	}
	r.asked = r.halts.Load()
	v, _ := r.act(Params{"mode": "drive", "tryOut": everyday, "action": Obj{"kind": "type", "text": "x\tabcdef"}})
	<-moved
	r.refused(v.(Obj), "secure-field")
	if got := r.at["name"].text + "|" + r.at["password"].text; got != "Adax|"+secret {
		t.Fatalf("typed on: %d characters in the fields", len(got))
	}
	// Where a Tab does not move on at all, the rest is not for that field.
	r, _ = hook(t)
	r.look(nil)
	r.refused(r.do("drive", Obj{"kind": "type", "text": "x\ty"}), "driver-error")
	if r.at["name"].text != "Adax" {
		t.Fatalf("the field holds %q", r.at["name"].text)
	}
}

func TestOnlyWhatWasAskedForIsOpened(t *testing.T) {
	t.Parallel()
	r, hk := hook(t)
	r.look(nil)
	hk.open = func() {
		r.d.put(Window{ID: 88, PID: 80, Exe: "outlook.exe", App: "Outlook", Title: "Draft to Mum", Rect: Rect{0, 0, 900, 900}, Enabled: true})
		r.d.front = 88
	}
	before := r.lastPID
	o := r.do("background", Obj{"kind": "openApp", "name": "Paint Box"})
	if o["created"] != nil || r.lastPID != before || !strings.Contains(o["detail"].(string), "Outlook") {
		t.Fatalf("took someone else's window for it: %v, last %d", o, r.lastPID)
	}
	// A page that opens in a browser which stays in the back has opened. Saying it did not invites another one.
	r, hk = hook(t)
	r.d.put(Window{ID: 90, PID: 90, Exe: "two.exe", App: "Browser Two", Title: "Old page", Rect: Rect{0, 0, 900, 900}, Enabled: true})
	r.d.front = 1
	r.look(nil)
	hk.openURL = func() { r.d.find(90).Title = "New page" }
	o = r.do("background", Obj{"kind": "openUrl", "url": "https://example.com", "appId": "two.exe"})
	r.worked(o, viaSystem)
	if o["created"] != nil || r.d.front != 90 {
		t.Fatalf("%v, in front %d", o, r.d.front)
	}
}

func TestACommandLineIsKnownForWhatItIs(t *testing.T) {
	t.Parallel()
	r, _ := hook(t)
	text := r.d.node(ctDocument, "Text Area", Rect{110, 110, 700, 400}, CanText)
	r.d.put(Window{ID: 60, PID: 60, Exe: "ubuntu.exe", App: "Ubuntu", Title: "ada@pc: ~", Class: "ConsoleWindowClass", Rect: Rect{100, 100, 800, 500}, Enabled: true}, text)
	r.d.front, r.d.focus = 60, text
	r.look(nil)
	if e := r.element("Text Area"); e["role"] != "terminal" || e["focused"] != true {
		t.Fatalf("it is a %v", e)
	}
	r.worked(r.do("drive", Obj{"kind": "type", "target": r.target("Text Area"), "text": "ls"}), viaScreen)
	// One that shows nothing of its inside is still not an ordinary window.
	r.d.put(Window{ID: 61, PID: 61, Exe: "ssh.exe", App: "ssh", Title: "server", Class: "mintty", Rect: Rect{100, 100, 800, 500}, Enabled: true})
	r.d.front = 61
	r.look(nil)
	if e := r.element("server"); e == nil || e["role"] != "terminal" || e["focused"] != true {
		t.Fatalf("it is %v", r.elements())
	}
}

func TestKeysWaitForThePersonsHands(t *testing.T) {
	t.Parallel()
	r, _ := hook(t)
	r.look(nil)
	hold := func(on bool) { r.d.mu.Lock(); r.d.hands = map[uint16]bool{vkMenu: on}; r.d.mu.Unlock() }
	hold(true)
	r.refused(r.do("drive", Obj{"kind": "type", "text": "fx"}), "paused")
	r.refused(r.do("drive", Obj{"kind": "key", "combo": "enter"}), "paused")
	r.nothing()
	go func() { sleepMs(150); hold(false) }()
	r.worked(r.do("drive", Obj{"kind": "type", "text": "fx"}), viaScreen)
}

func TestSecurityPagesAreSeenAsSuch(t *testing.T) {
	t.Parallel()
	if !isSystemPrompt("sechealthui.exe") {
		t.Fatal("Windows Security")
	}
	r, _ := hook(t)
	r.d.put(Window{ID: 62, PID: 62, Exe: "systemsettings.exe", App: "Settings", Title: "Settings", Rect: Rect{0, 0, 900, 900}, Enabled: true})
	r.d.front = 62
	title := func() string { return r.look(nil)["window"].(Obj)["title"].(string) }
	// A page that can't be told is taken for the one that matters.
	if got := title(); !strings.Contains(got, "Privacy & security") {
		t.Fatalf("%q", got)
	}
	system, privacy := r.d.node(ctListItem, "System", Rect{0, 0, 100, 40}, CanSelect), r.d.node(ctListItem, "Privacy & security", Rect{0, 40, 100, 40}, CanSelect)
	system.info.Selected, privacy.info.Selected = 1, 0
	r.d.find(62).root.add(system, privacy)
	if got := title(); got != "Settings: System" {
		t.Fatalf("%q", got)
	}
	system.info.Selected, privacy.info.Selected = 0, 1
	if got := title(); got != "Settings: Privacy & security" {
		t.Fatalf("%q", got)
	}
}

func TestShortcutsThatWindowsTakes(t *testing.T) {
	t.Parallel()
	r, _ := hook(t)
	r.look(nil)
	for _, k := range []string{"win+r", "win+x", "win+v", "win+e", "meta+d", "alt+tab", "alt+shift+tab", "ctrl+esc", "alt+esc", "win+shift+s"} {
		r.refused(r.do("drive", Obj{"kind": "key", "combo": k}), "not-supported")
	}
	r.nothing()
	for _, k := range []string{"win+down", "alt+left", "ctrl+tab", "alt+f4"} {
		r.worked(r.do("drive", Obj{"kind": "key", "combo": k}), viaScreen)
	}
}

func TestKeysThatWereLetGoUnheard(t *testing.T) {
	t.Parallel()
	e := earOn(true, true)
	// Win+L: both key-ups go to the lock screen.
	e.Key(vkLWin, true, false)
	e.Key('L', true, false)
	e.heard(t, "input:key:other")
	e.lost = map[uint16]bool{vkLWin: true, 'L': true}
	e.tap(vkLAlt)
	e.heard(t, "talk:down:", "talk:up:")
	// An Esc whose key-up went to an app above Bungee's reach. The next one is a new press.
	e.Key(vkEscape, true, false)
	e.clock += 3000
	e.Key(vkEscape, true, false)
	e.Key(vkEscape, false, false)
	e.tap(vkEscape)
	e.heard(t, "input:key:escape", "input:key:escape", "input:key:escape")
}

func TestTimeIsUpForTheHelperToo(t *testing.T) {
	t.Parallel()
	r, _ := hook(t)
	r.look(nil)
	begun := nowMs()
	r.asked = r.halts.Load()
	v, _ := r.act(Params{"mode": "drive", "timeoutMs": 50.0, "action": Obj{"kind": "type", "text": strings.Repeat("ab", 1500)}})
	r.refused(v.(Obj), "timeout")
	if took := nowMs() - begun; took > 200 {
		t.Fatalf("typed on for %.0f ms", took)
	}
}

func TestSleepingStoreAppsAreNotOneApp(t *testing.T) {
	t.Parallel()
	r, hk := hook(t)
	for i, n := range []string{"Settings", "Sketch"} {
		r.d.put(Window{ID: Handle(91 + i), PID: 91, Exe: frameHost, App: n, Title: n, Rect: Rect{0, 0, 900, 900}, Enabled: true, Minimized: true})
	}
	r.d.front = 1
	ids := map[any]any{}
	for _, a := range r.apps() {
		ids[a["name"]] = a["appId"]
	}
	if ids["Sketch"] != "hw:92" || ids["Settings"] != "hw:91" {
		t.Fatalf("%v", ids)
	}
	// Coming back from the taskbar the app shows its own process.
	hk.activate = func(id Handle) {
		x := r.d.find(id)
		x.PID, x.Exe, x.Minimized = 191, "sketch.exe", false
	}
	r.worked(r.do("background", Obj{"kind": "activateApp", "appId": "hw:92"}), viaSystem)
	r.worked(r.do("background", Obj{"kind": "quitApp", "appId": "hw:91"}), viaSystem)
	if r.d.find(91) != nil || r.d.find(92) == nil {
		t.Fatal("the other one was closed")
	}
}

func TestSmallerThingsTheReviewFound(t *testing.T) {
	t.Parallel()
	// In the background, a space may be for a text.
	r, _ := hook(t)
	r.look(nil)
	r.d.front = 2
	for _, k := range []string{"space", "home", "end", "shift+space"} {
		r.refused(r.do("background", Obj{"kind": "key", "combo": k, "appId": "form.exe"}), "background-not-possible")
	}
	r.worked(r.do("background", Obj{"kind": "key", "combo": "pagedown", "appId": "form.exe"}), viaControl)
	// The same text over itself is not put there twice.
	r, _ = hook(t)
	r.look(nil)
	n := r.at["name"]
	n.native, n.caret = true, [2]int{0, 3}
	r.worked(r.do("drive", Obj{"kind": "type", "target": r.target("Name"), "text": "Ada"}), viaControl)
	if n.text != "Ada" {
		t.Fatalf("the field holds %q", n.text)
	}
	// A window that stays in the taskbar was not put back.
	r, hk := hook(t)
	hk.stuck = true
	r.d.find(1).Minimized = true
	r.refused(r.do("background", Obj{"kind": "restoreWindow", "window": "hw:1", "bounds": rectJSON(Rect{0, 0, 300, 300}), "minimized": false, "fullScreen": false}), "not-supported")
	// Two clicks on a button are two clicks, not one press.
	r, _ = hook(t)
	r.look(nil)
	r.refused(r.do("background", Obj{"kind": "click", "target": r.target("Send"), "count": 2.0}), "background-not-possible")
	r.worked(r.do("drive", Obj{"kind": "click", "target": r.target("Send"), "count": 2.0}), viaScreen)
	if r.count("left down") != 2 || r.count("invoke") != 0 {
		t.Fatalf("did %v", r.d.notes())
	}
	// The screen is locked half way through a text.
	r, _ = hook(t)
	r.look(nil)
	r.d.onKeys = func() { r.d.locked = true }
	r.refused(r.do("drive", Obj{"kind": "type", "text": strings.Repeat("ab", 40)}), "screen-locked")
}

func TestPicturesOfAppsThatWindowsScales(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		w, h, cw, ch int
		same         bool
		dw, dh       int
		ok           bool
	}{
		{900, 600, 900, 600, true, 900, 600, true},  // draws for its screen
		{900, 600, 600, 400, false, 600, 400, true}, // knows nothing of a scale of 150 %
		{900, 600, 1800, 1200, false, 1800, 1200, true},
		{900, 600, 0, 0, true, 900, 600, true},       // does not say, and has the right scale
		{900, 600, 0, 0, false, 900, 600, false},     // does not say, and has another
		{900, 600, 900, 600, false, 900, 600, false}, // says two things that do not fit
		{900, 600, 600, 600, false, 0, 0, false},
		{900, 600, 9, 6, false, 0, 0, false},
	} {
		if w, h, ok := drawnSize(c.w, c.h, c.cw, c.ch, c.same); ok != c.ok || (ok && (w != c.dw || h != c.dh)) {
			t.Errorf("%+v: %d %d %v", c, w, h, ok)
		}
	}
	// A quarter is painted red. Made larger, it is still the same quarter: masks lie where the controls are.
	p := image.NewRGBA(image.Rect(0, 0, 60, 40))
	for y := range 20 {
		for x := range 30 {
			p.Set(x, y, color.RGBA{255, 0, 0, 255})
		}
	}
	big := stretch(p, 90, 60)
	if big.RGBAAt(44, 29).R != 255 || big.RGBAAt(45, 29).R != 0 || big.RGBAAt(44, 30).R != 0 || big.Rect.Dx() != 90 {
		t.Error("stretched wrongly")
	}
}

func TestWhereTheDesktopAllowsLittle(t *testing.T) {
	t.Parallel()
	r, _ := hook(t)
	r.d.kind, r.d.limits = "linux", Limits{NoKeys: true, NoPointer: true, NoPictures: true, NoMoving: true, NoListening: true, Why: "Not on this desktop."}
	r.look(nil)
	// What goes through the control itself still works.
	r.worked(r.do("background", Obj{"kind": "press", "target": r.target("Send")}), viaControl)
	r.worked(r.do("drive", Obj{"kind": "setValue", "target": r.target("Name"), "value": "Grace"}), viaControl)
	r.worked(r.do("background", Obj{"kind": "key", "combo": "pagedown"}), viaControl)
	for _, a := range []Obj{
		{"kind": "press", "target": r.target("Draw")}, {"kind": "type", "text": "x"}, {"kind": "key", "combo": "enter"}, {"kind": "key", "combo": "mute"},
		{"kind": "click", "point": Obj{"x": 350.0, "y": 235.0}}, {"kind": "drag", "target": r.target("One"), "onto": r.target("Two")},
		{"kind": "moveWindow", "window": "hw:1", "bounds": rectJSON(Rect{0, 0, 300, 300})},
	} {
		// The same in both modes: asking for the real pointer would not help.
		for _, mode := range []string{"background", "drive"} {
			o := r.do(mode, a)
			r.refused(o, "not-supported")
			if o["detail"] != "Not on this desktop." {
				t.Errorf("%v: %v", a["kind"], o["detail"])
			}
		}
	}
	if r.count("keys")+r.count("left")+r.count("move") > 0 {
		t.Fatalf("did %v", r.d.notes())
	}
	if _, err := r.screenshot(Params{"window": "hw:1"}); err == nil {
		t.Fatal("a picture was taken")
	}
}

func TestLinuxRules(t *testing.T) {
	t.Parallel()
	r, _ := hook(t)
	r.d.kind = "linux"
	r.look(nil)
	for _, k := range []string{"super+l", "ctrl+alt+delete", "ctrl+alt+backspace", "ctrl+alt+f3", "super", "super+a", "alt+f2", "alt+tab"} {
		r.refused(r.do("drive", Obj{"kind": "key", "combo": k}), "not-supported")
	}
	r.nothing()
	r.worked(r.do("drive", Obj{"kind": "key", "combo": "super+h"}), viaScreen)
	r.d.folders["/home/ada/Documents"] = nil
	r.worked(r.do("background", Obj{"kind": "openPath", "path": "/home/ada/Documents"}), viaSystem)
	for _, p := range []string{"//server/share", "smb://server/share", "Documents", "~/Documents", "/home/a\nb"} {
		r.refused(r.do("background", Obj{"kind": "openPath", "path": p}), "not-supported")
	}
	r.worked(r.do("background", Obj{"kind": "restoreWindow", "window": "hw:1", "bounds": rectJSON(Rect{0, 0, 300, 300}), "fullScreen": true}), viaSystem)
}
