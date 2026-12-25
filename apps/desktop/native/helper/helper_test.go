//go:build fake || (!windows && !linux)

package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image/png"
	"os"
	"slices"
	"strings"
	"testing"
)

const me = 4242

type rig struct {
	*Helper
	t    *testing.T
	d    *fakeDesktop
	at   map[string]*fakeNode
	last Obj
	out  *bytes.Buffer
}

func setup(t *testing.T) *rig {
	t.Helper()
	d, at := scene()
	out := &bytes.Buffer{}
	h := newHelper(d, out, me, []int{os.Getpid()})
	if err := d.Start(h.hear); err != nil {
		t.Fatal(err)
	}
	h.tryOut(nil)
	return &rig{Helper: h, t: t, d: d, at: at, out: out}
}

func (r *rig) look(p Params) Obj {
	r.t.Helper()
	if p == nil {
		p = Params{}
	}
	p["maxElements"], p["timeoutMs"] = 200.0, 2000.0
	v, err := r.snapshot(p)
	if err != nil {
		r.t.Fatal(err)
	}
	r.last = v.(Obj)
	return r.last
}

func (r *rig) elements() []Obj { return r.last["elements"].([]Obj) }

func (r *rig) element(name string) Obj {
	for _, e := range r.elements() {
		if e["name"] == name {
			return e
		}
	}
	return nil
}

func (r *rig) target(name string) Obj {
	r.t.Helper()
	e := r.element(name)
	if e == nil {
		r.t.Fatalf("no %q on the screen", name)
	}
	return Obj{"snapshotId": r.last["id"], "ref": e["ref"], "expect": Obj{"role": e["role"], "name": name}}
}

func (r *rig) do(mode string, a Obj) Obj {
	r.t.Helper()
	r.asked = r.halts.Load()
	v, err := r.act(Params{"mode": mode, "timeoutMs": 8000.0, "action": a})
	if err != nil {
		r.t.Fatal(err)
	}
	return v.(Obj)
}

func (r *rig) worked(o Obj, via string) {
	r.t.Helper()
	if o["ok"] != true || o["delivered"] != via {
		r.t.Fatalf("wanted it done via %s, got %v (did: %v)", via, o, r.d.notes())
	}
}

func (r *rig) refused(o Obj, reason string) {
	r.t.Helper()
	if o["ok"] != false || o["reason"] != reason || o["delivered"] != "none" {
		r.t.Fatalf("wanted a refusal for %s, got %v (did: %v)", reason, o, r.d.notes())
	}
}

// nothing checks that no key, click or press left the helper.
func (r *rig) nothing() {
	r.t.Helper()
	for _, n := range r.d.notes() {
		for _, p := range []string{"keys", "left", "right", "invoke", "set", "toggle", "select", "replace", "wheel", "close", "move", "minimize"} {
			if strings.HasPrefix(n, p) {
				r.t.Fatalf("something was done: %v", r.d.notes())
			}
		}
	}
}

func (r *rig) did(want string) {
	r.t.Helper()
	if !slices.Contains(r.d.notes(), want) {
		r.t.Fatalf("wanted %q among %v", want, r.d.notes())
	}
}

// ---------------------------------------------------------------------------
// Passwords

func TestPasswordIsNeverAskedForOrSent(t *testing.T) {
	t.Parallel()
	r := setup(t)
	look := r.look(nil)
	e := r.element("Password")
	if e["role"] != "securefield" || e["secure"] != true || e["value"] != nil {
		t.Fatalf("a password field was described as %v", e)
	}
	st, _ := r.readState(Params{"target": r.target("Password")})
	if s := st.(Obj); s["value"] != nil || s["selection"] != nil {
		t.Fatalf("its state gives it away: %v", s)
	}
	r.do("drive", Obj{"kind": "type", "target": r.target("Password"), "text": "x"})
	r.do("drive", Obj{"kind": "setValue", "target": r.target("Password"), "value": "x"})
	all, _ := json.Marshal(look)
	if strings.Contains(string(all), "battery") || slices.Contains(r.d.notes(), "READ A PASSWORD") {
		t.Fatal("the password's value was read")
	}
}

func TestPasswordFieldIsKnownWhateverItsType(t *testing.T) {
	t.Parallel()
	for _, kind := range []int{ctEdit, ctDocument, ctCustom, ctComboBox, ctText, ctGroup} {
		if got := roleOf(Info{Type: kind, Password: true, Can: CanValue, Aria: "textbox"}); got != "securefield" {
			t.Errorf("%s with a password in it is a %s", typeNames[kind], got)
		}
	}
}

func TestNothingIsTypedIntoAPasswordField(t *testing.T) {
	t.Parallel()
	for _, mode := range []string{"background", "drive"} {
		r := setup(t)
		r.look(nil)
		r.refused(r.do(mode, Obj{"kind": "type", "target": r.target("Password"), "text": "x"}), "secure-field")
		r.refused(r.do(mode, Obj{"kind": "setValue", "target": r.target("Password"), "value": "x"}), "secure-field")
		// The field has the keyboard, and the text names no field.
		r.d.focus = r.at["password"]
		r.refused(r.do(mode, Obj{"kind": "type", "text": "x"}), "secure-field")
		for _, k := range []string{"a", "ctrl+v", "shift+insert", "backspace", "delete", "space", "ctrl+a", "ctrl+x"} {
			r.refused(r.do(mode, Obj{"kind": "key", "combo": k}), "secure-field")
		}
		r.nothing()
		// Moving on from it is fine.
		r.worked(r.do(mode, Obj{"kind": "key", "combo": "tab"}), map[string]string{"background": viaApp, "drive": viaScreen}[mode])
		if r.at["password"].text != secret {
			t.Fatal("the password was changed")
		}
	}
}

func TestTypingNeverRunsOnIntoAPasswordField(t *testing.T) {
	t.Parallel()
	// A Tab or a Return in the text moves on to the password, and so does a form that moves on by itself.
	for _, c := range []struct {
		text  string
		moves func(sent string) bool
		most  string
	}{
		{"x\ty", func(s string) bool { return strings.HasSuffix(s, "<tab>") }, "Adax"},
		{"x\ny", func(s string) bool { return strings.HasSuffix(s, "<enter>") }, "Adax"},
		{strings.Repeat("ab", 150), func(string) bool { return true }, "Ada" + strings.Repeat("ab", 8)},
	} {
		r := setup(t)
		r.look(nil)
		r.d.onKeys = func() {
			if n := r.d.notes(); c.moves(n[len(n)-1]) {
				r.d.focus = r.at["password"]
			}
		}
		r.refused(r.do("drive", Obj{"kind": "type", "text": c.text}), "secure-field")
		if r.at["password"].text != secret || r.at["name"].text != c.most {
			t.Fatalf("%.5q: the password field holds %d characters, the name %q", c.text, len(r.at["password"].text), r.at["name"].text)
		}
	}
}

func TestNothingIsTypedWhenTheFocusCannotBeRead(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	r.d.focus = nil
	r.refused(r.do("drive", Obj{"kind": "type", "text": "hello"}), "secure-field")
	r.refused(r.do("drive", Obj{"kind": "key", "combo": "ctrl+v"}), "secure-field")
	r.nothing()
}

func TestAFieldThatHandsTheFocusToAPasswordGetsNoKeys(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.at["name"].deaf = true
	r.look(nil)
	// Whatever the app does with the focus, it is looked at after the field was asked to take it.
	orig := r.at["name"]
	r.at["password"].info.Name = "Password"
	r.d.focus = orig
	orig.info.Can &^= CanText
	r.d.focus = r.at["password"]
	orig.gone = false
	stolen := *orig
	stolen.desk = r.d
	r.d.onKeys = nil
	f := found{node: &thief{orig, r.at["password"]}, info: orig.Info(), pid: 10, win: 1, role: "textfield"}
	d := &doing{Helper: r.Helper, a: Params{}, drive: true, space: r.space(), halt: r.halts.Load()}
	if got := d.setValue(f, "hello"); got.ok {
		t.Fatalf("typed although the password field took the focus: %v", r.d.notes())
	}
	for _, n := range r.d.notes() {
		if strings.HasPrefix(n, "keys") {
			t.Fatalf("keys were sent: %v", r.d.notes())
		}
	}
}

// thief is a field whose app moves the focus on to another one.
type thief struct {
	*fakeNode
	to *fakeNode
}

func (x *thief) Focus() error { x.desk.focus = x.to; return nil }

func TestSecureFocusIsTold(t *testing.T) {
	t.Parallel()
	r := setup(t)
	if r.look(nil)["secureFocus"] != false {
		t.Fatal("no password field has the focus")
	}
	r.d.focus = r.at["password"]
	if r.look(nil)["secureFocus"] != true {
		t.Fatal("a password field has the focus")
	}
}

// ---------------------------------------------------------------------------
// Bungee itself, other apps, system prompts, administrators, the lock screen

func TestBungeeItselfIsLeftAlone(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.d.front = 7
	r.hear.Front(1)
	// Its bar has the keyboard: the app the person was using is the one looked at.
	if app := r.look(nil)["app"].(Obj); app["appId"] != "form.exe" {
		t.Fatalf("looked at %v", app)
	}
	own := r.look(Params{"appId": "bungee.exe"})
	if len(r.elements()) != 0 || own["window"] != nil || own["app"].(Obj)["isOwn"] != true {
		t.Fatalf("Bungee described itself: %v", own)
	}
	id := "hw:7"
	for _, a := range []Obj{
		{"kind": "type", "text": "x", "appId": "bungee.exe"}, {"kind": "key", "combo": "enter", "appId": "bungee.exe"},
		{"kind": "click", "point": Obj{"x": 820.0, "y": 15.0}}, {"kind": "click", "point": Obj{"x": 820.0, "y": 15.0}, "appId": "form.exe"},
		{"kind": "closeWindow", "window": id}, {"kind": "moveWindow", "window": id, "bounds": rectJSON(Rect{0, 0, 10, 10})}, {"kind": "restoreWindow", "window": id, "bounds": rectJSON(Rect{0, 0, 10, 10})},
		{"kind": "quitApp", "appId": "bungee.exe"}, {"kind": "activateApp", "appId": "bungee.exe"},
	} {
		r.refused(r.do("drive", a), "own-window")
	}
	r.nothing()
	if _, err := r.screenshot(Params{"window": id}); err == nil {
		t.Fatal("Bungee took a picture of itself")
	}
}

func TestSystemPromptsAreForThePersonOnly(t *testing.T) {
	t.Parallel()
	r := setup(t)
	look := r.look(Params{"appId": "consent.exe"})
	if len(r.elements()) != 0 || look["window"].(Obj)["isSystemPrompt"] != true {
		t.Fatalf("a system prompt was described: %v", look)
	}
	for _, a := range []Obj{
		{"kind": "click", "point": Obj{"x": 1380.0, "y": 810.0}, "appId": "consent.exe"}, {"kind": "key", "combo": "enter", "appId": "consent.exe"},
		{"kind": "closeWindow", "window": "hw:5"}, {"kind": "quitApp", "appId": "consent.exe"},
	} {
		r.refused(r.do("drive", a), "not-supported")
	}
	r.nothing()
	if _, err := r.screenshot(Params{"window": "hw:5"}); err == nil {
		t.Fatal("a system prompt was pictured")
	}
}

func TestAClickIsOnlyEverForItsOwnApp(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	// The password manager's window lies there, or the other way round, the app named is not on top.
	r.refused(r.do("drive", Obj{"kind": "click", "point": Obj{"x": 500.0, "y": 480.0}, "appId": "form.exe"}), "target-changed")
	r.d.windows = append([]*fakeWindow{r.d.find(2)}, slices.DeleteFunc(r.d.windows, func(w *fakeWindow) bool { return w.ID == 2 })...)
	r.d.find(2).Rect = Rect{0, 0, 1400, 1400}
	r.d.stubborn = true
	r.d.front = 1
	r.refused(r.do("drive", Obj{"kind": "press", "target": r.target("Draw")}), "target-changed")
	r.nothing()
}

func TestAnAppThatIsGoneGetsNothing(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	r.refused(r.do("drive", Obj{"kind": "key", "combo": "enter", "appId": "elsewhere.exe"}), "target-gone")
	r.d.windows = slices.DeleteFunc(r.d.windows, func(w *fakeWindow) bool { return w.ID == 1 })
	r.d.front = 2
	r.d.focus = r.at["reveal"]
	r.refused(r.do("drive", Obj{"kind": "type", "text": "hello"}), "target-gone")
	r.nothing()
}

func TestKeysNeedTheAppInFront(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	r.d.front = 2
	r.refused(r.do("background", Obj{"kind": "key", "combo": "ctrl+s"}), "background-not-possible")
	r.refused(r.do("background", Obj{"kind": "type", "text": "hello"}), "background-not-possible")
	r.d.stubborn = true
	r.refused(r.do("drive", Obj{"kind": "key", "combo": "ctrl+s"}), "driver-error")
	r.refused(r.do("drive", Obj{"kind": "press", "target": r.target("Draw")}), "driver-error")
	r.nothing()
}

func TestNothingIsTypedIntoWhateverTookTheKeyboard(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.d.taken = true
	r.look(nil)
	r.refused(r.do("drive", Obj{"kind": "type", "text": "hello"}), "driver-error")
	r.refused(r.do("drive", Obj{"kind": "key", "combo": "enter"}), "driver-error")
	r.nothing()
	// A menu of the app itself takes the keyboard as well, and keys are meant for it.
	r.d.put(Window{ID: 9, PID: 10, Exe: "form.exe", App: "Form", Rect: Rect{150, 480, 300, 120}, Enabled: true, Popup: true})
	r.d.front = 1
	if o := r.do("drive", Obj{"kind": "key", "combo": "enter"}); o["ok"] != true {
		t.Errorf("%v", o)
	}
}

// GTK 3 keeps the page inside its tab, and an open list is told of twice by GTK 4.
func TestPagesInsideTabsAndListsToldTwice(t *testing.T) {
	t.Parallel()
	r := setup(t)
	w := r.d.find(1)
	tab := func(name string, r_ Rect, on int, page *fakeNode) *fakeNode {
		n := r.d.node(ctTabItem, name, r_, CanSelect)
		n.info.Selected = on
		n.add(r.d.node(ctText, "face of "+name, Rect{r_.X + 2, r_.Y + 2, r_.W - 4, r_.H - 4}, 0), page)
		return n
	}
	w.root.add(
		tab("General", Rect{100, 100, 80, 20}, 1, r.d.node(ctButton, "On the open page", Rect{150, 600, 100, 30}, CanInvoke)),
		tab("More", Rect{190, 100, 80, 20}, 0, r.d.node(ctButton, "On the other page", Rect{150, 600, 100, 30}, CanInvoke)),
		tab("", Rect{}, 0, r.d.node(ctButton, "On a page with no tab", Rect{260, 600, 100, 30}, CanInvoke)),
		r.d.node(ctListItem, "Twice", Rect{150, 640, 300, 30}, CanSelect),
	)
	list := r.d.node(ctList, "", Rect{150, 640, 300, 30}, 0)
	list.add(r.d.node(ctListItem, "Twice", Rect{150, 640, 300, 30}, CanSelect))
	r.d.put(Window{ID: 30, PID: 10, Exe: "form.exe", App: "Form", Rect: Rect{150, 640, 300, 30}, Enabled: true, Popup: true}, list)
	r.d.front = 1
	r.look(nil)
	n := map[any]int{}
	for _, e := range r.elements() {
		n[e["name"]]++
	}
	for name, want := range map[string]int{"On the open page": 1, "On the other page": 0, "On a page with no tab": 1, "face of General": 0, "Twice": 1} {
		if n[name] != want {
			t.Errorf("%s: listed %d times, not %d", name, n[name], want)
		}
	}
}

// On a web page a label is wrapped around its field, and links sit in headings and sentences.
func TestControlsInsideTheTextsOfAPage(t *testing.T) {
	t.Parallel()
	r := setup(t)
	at := func(y float64) Rect { return Rect{150, y, 300, 20} }
	page := r.d.node(ctDocument, "Page", Rect{100, 600, 500, 150}, 0)
	page.info.Framework = "webkit"
	bare := r.d.node(ctText, "Full name", at(610), 0)
	bare.info.Bare = true
	page.add(
		r.d.node(ctText, "Full name", at(610), 0).add(bare, r.d.node(ctGroup, "", at(610), 0).add(r.d.node(ctEdit, "Full name", at(612), CanValue|CanText))),
		r.d.node(ctText, "Read the terms first", at(640), 0).add(r.d.node(ctHyperlink, "terms", at(640), CanInvoke)),
	)
	r.d.find(1).root.add(page)
	r.look(nil)
	n := map[string]int{}
	for _, e := range r.elements() {
		n[e["role"].(string)+" "+e["name"].(string)]++
	}
	for want, times := range map[string]int{"text Full name": 1, "textfield Full name": 1, "text Read the terms first": 1, "link terms": 1} {
		if n[want] != times {
			t.Errorf("%s: %d times, not %d (%v)", want, n[want], times, n)
		}
	}
}

// Some fields say only by what they show that they are for a password, and an empty one shows nothing.
func TestAFieldThatHidesItsFirstCharacterGetsNoSecond(t *testing.T) {
	t.Parallel()
	for _, hides := range []bool{true, false} {
		for _, a := range []Obj{{"kind": "type", "text": "Leeds"}, {"kind": "setValue", "value": "Leeds"}, {"kind": "key", "combo": "ctrl+v"}} {
			r := setup(t)
			f := r.at["name"]
			f.text, f.mum, f.hides, f.deaf = "", true, hides, true
			r.d.clip = "Leeds"
			r.look(nil)
			if a["kind"] != "key" {
				a["target"] = r.target("Name")
			}
			o := r.do("drive", a)
			if hides {
				r.refused(o, "secure-field")
			}
			if o["ok"] == hides || f.text != map[bool]string{true: "", false: "Leeds"}[hides] {
				t.Errorf("hides %v, %v: %v, and it holds %q", hides, a["kind"], o, f.text)
			}
			if sent := strings.Join(r.d.notes(), " "); hides && strings.Contains(sent, "Le") {
				t.Errorf("%v: it typed on: %v", a["kind"], sent)
			}
		}
	}
}

func TestTypingStopsWhenAnotherAppComesToTheFront(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.at["name"].info.Can = 0
	r.look(nil)
	r.d.onKeys = func() { r.d.front = 2 }
	got := r.do("drive", Obj{"kind": "type", "text": strings.Repeat("ab", 40)})
	r.refused(got, "driver-error")
	if n := len(slices.DeleteFunc(r.d.notes(), func(s string) bool { return !strings.HasPrefix(s, "keys") })); n != 1 {
		t.Fatalf("%d batches of keys went out", n)
	}
}

func TestAStopEndsTypingOnItsWay(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	r.d.onKeys = func() { r.releaseAll(); r.d.onKeys = nil }
	r.refused(r.do("drive", Obj{"kind": "type", "text": strings.Repeat("ab", 40)}), "paused")
	if got := r.at["name"].text; len(got) > 3+16 {
		t.Fatalf("typed on after the stop: %q", got)
	}
}

func TestAStopLetsGoOfTheButton(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	let := make(chan bool)
	go func() { sleepMs(250); r.releaseAll(); close(let) }()
	r.refused(r.do("drive", Obj{"kind": "drag", "target": r.target("One"), "onto": r.target("Two")}), "driver-error")
	<-let
	n := r.d.notes()
	count := func(p string) (c int) {
		for _, s := range n {
			if strings.HasPrefix(s, p) {
				c++
			}
		}
		return c
	}
	if count("left down") != 1 || count("left up") != 1 || count("keys <escape>") != 1 {
		t.Fatalf("did %v", n)
	}
}

func TestAWindowOfNobodyIsLeftAlone(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.d.put(Window{ID: 70, PID: 0, Exe: "", Title: "?", Rect: Rect{0, 0, 500, 500}, Enabled: true}, r.d.node(ctButton, "Go", Rect{10, 10, 50, 30}, CanInvoke))
	r.d.front = 70
	r.look(nil)
	r.refused(r.do("drive", Obj{"kind": "press", "target": r.target("Go")}), "not-supported")
	r.refused(r.do("drive", Obj{"kind": "key", "combo": "enter"}), "not-supported")
	r.refused(r.do("drive", Obj{"kind": "closeWindow", "window": "hw:70"}), "not-supported")
	r.nothing()
}

func TestAdministratorsAreToldAboutAndNotPretended(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	r.d.elevated[10] = true
	r.refused(r.do("drive", Obj{"kind": "press", "target": r.target("Send")}), "permission-missing")
	r.refused(r.do("drive", Obj{"kind": "key", "combo": "enter"}), "permission-missing")
	r.nothing()
}

func TestNothingIsDoneWhileTheScreenIsLocked(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	send := r.target("Send")
	r.d.locked = true
	for _, a := range []Obj{{"kind": "press", "target": send}, {"kind": "type", "text": "x"}, {"kind": "openApp", "name": "Paint Box"}, {"kind": "setClipboard", "text": "x"}} {
		r.refused(r.do("drive", a), "screen-locked")
	}
	if s := r.look(nil); s["screenLocked"] != true || len(r.elements()) != 0 {
		t.Fatalf("a locked screen was described: %v", s)
	}
	if _, err := r.screenshot(Params{}); err == nil {
		t.Fatal("a locked screen was pictured")
	}
	r.nothing()
}

func TestForbiddenKeys(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	for _, k := range []string{"win+l", "ctrl+alt+delete", "alt+control+del", "shift+ctrl+esc", "Super+L", "ctrl+a+b", "nonsense", ""} {
		r.refused(r.do("drive", Obj{"kind": "key", "combo": k}), "not-supported")
	}
	r.nothing()
}

// ---------------------------------------------------------------------------
// Reading

func TestWhatAWindowSays(t *testing.T) {
	t.Parallel()
	r := setup(t)
	s := r.look(nil)
	if s["truncated"] != false || s["offscreen"] != true {
		t.Fatalf("truncated %v, offscreen %v", s["truncated"], s["offscreen"])
	}
	want := map[string]Obj{
		"Close window": {"role": "button", "nativeRole": "Button/AXCloseButton"},
		"Name":         {"role": "textfield", "value": "Ada", "focused": true},
		"I agree":      {"role": "checkbox", "checked": false},
		"Send":         {"isDefault": true, "enabled": true},
		"Later":        {"enabled": false},
		"Size":         {"role": "slider", "value": "2", "min": 0.0, "max": 10.0},
		"Colour":       {"role": "popup", "value": "Red", "expanded": false},
		"Files":        {"role": "list", "more": true},
		"One":          {"role": "listitem", "selected": true},
	}
	for name, w := range want {
		e := r.element(name)
		for k, v := range w {
			if e[k] != v {
				t.Errorf("%s: %s is %v, not %v", name, k, e[k], v)
			}
		}
	}
	if r.element("Ninety") != nil {
		t.Error("a row that is scrolled out of view was listed")
	}
	// Half as large again: 150 pixels are 100 points.
	if b := r.element("Name")["bounds"].(Obj); b["x"] != 100.0 || b["width"] != 200.0 {
		t.Errorf("bounds are %v", b)
	}
	if e := r.element("One"); e["parent"] != r.element("Files")["ref"] {
		t.Errorf("One is in %v", e["parent"])
	}
}

func TestWhatIsKeptIsLetGoOfAgain(t *testing.T) {
	t.Parallel()
	r := setup(t)
	for range 12 {
		r.look(nil)
	}
	for k, n := range r.at {
		if n.held < 0 || n.held > 8 {
			t.Errorf("%s is held %d times", k, n.held)
		}
	}
}

func TestAnOpenListComesFirst(t *testing.T) {
	t.Parallel()
	r := setup(t)
	_ = r.at["color"].Expand()
	s := r.look(nil)
	if s["openList"] != "place" || r.elements()[0]["name"] != "Red" || r.element("Name") == nil {
		t.Fatalf("openList %v, first %v", s["openList"], r.elements()[0])
	}
}

func TestADialogTheWindowWaitsForComesFirst(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.d.find(1).Enabled = false
	r.d.put(Window{ID: 11, PID: 10, Owner: 1, Exe: "form.exe", App: "Form", Title: "Sure?", Rect: Rect{200, 200, 300, 200}, Enabled: true, Dialog: true},
		r.d.node(ctButton, "OK", Rect{210, 210, 50, 30}, CanInvoke))
	s := r.look(Params{"window": "hw:1"})
	if e := r.elements()[0]; e["name"] != "OK" || e["inDialog"] != true || s["window"].(Obj)["id"] != "hw:1" {
		t.Fatalf("first is %v", e)
	}
	if r.element("Name")["inDialog"] == true {
		t.Fatal("the window behind is not a dialog")
	}
}

func TestPagesComeAfterWhatIsAroundThem(t *testing.T) {
	t.Parallel()
	r := setup(t)
	w := Rect{0, 0, 1000, 800}
	doc := r.d.node(ctDocument, "News", Rect{0, 100, 1000, 700}, CanScroll)
	doc.info.Framework = "Chrome"
	for i := range 300 {
		doc.add(r.d.node(ctHyperlink, "Story "+itoa(i), Rect{0, 100 + float64(i), 100, 1}, CanInvoke))
	}
	r.d.put(Window{ID: 12, PID: 30, Exe: "one.exe", App: "Browser One", Title: "News", Rect: w, Enabled: true}, doc, r.d.node(ctTabItem, "News tab", Rect{0, 0, 100, 40}, CanSelect))
	r.d.front = 12
	s := r.look(nil)
	if s["truncated"] != true || r.element("News tab") == nil || r.elements()[1]["role"] != "webarea" {
		t.Fatalf("truncated %v, first %v", s["truncated"], r.elements()[0])
	}
}

func TestNothingInFrontIsSaid(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.d.front = 777 // the desktop itself: a window that is not listed
	if s := r.look(nil); s["app"] != nil || s["window"] != nil {
		t.Fatalf("looked at %v", s["app"])
	}
}

func TestWindowsAndAppsAreNamedAsTheGateKnowsThem(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.d.find(1).Title = "Start - [InPrivate] - Browser"
	seen := map[string]Obj{}
	for _, w := range r.windows() {
		seen[w["app"].(Obj)["appId"].(string)] = w
	}
	if seen["form.exe"]["isPrivate"] != true || seen["vault.exe"]["isPrivate"] != nil || seen["consent.exe"]["isSystemPrompt"] != true || seen["form.exe"]["focused"] != true {
		t.Fatalf("%v", seen)
	}
	r.playground.put([]int{20})
	if a := r.look(Params{"appId": playgroundID})["app"].(Obj); a["name"] != playgroundName || a["pid"] != 20 {
		t.Fatalf("the Playground is %v", a)
	}
}

func TestTheBrowserUsedLastComesFirst(t *testing.T) {
	t.Parallel()
	r := setup(t)
	names := func() (out []any) {
		for _, b := range r.browsers() {
			out = append(out, b["name"])
		}
		return out
	}
	if got := names(); got[0] != "Browser Two" {
		t.Fatalf("with none running, the default one comes first: %v", got)
	}
	r.d.put(Window{ID: 31, PID: 31, Exe: "one.exe", Rect: Rect{0, 0, 9, 9}, Enabled: true})
	if got := names(); got[0] != "Browser One" {
		t.Fatalf("a running one comes before the default one: %v", got)
	}
}

// ---------------------------------------------------------------------------
// Acting

func TestPressingGoesThroughTheControlItself(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	r.d.front = 2
	r.worked(r.do("background", Obj{"kind": "press", "target": r.target("Send")}), viaControl)
	r.did("invoke Send")
	r.worked(r.do("background", Obj{"kind": "click", "target": r.target("Two")}), viaControl)
	r.did("select Two")
	r.worked(r.do("background", Obj{"kind": "click", "target": r.target("Two"), "count": 2.0}), viaControl)
	r.did("invoke Two")
	r.refused(r.do("background", Obj{"kind": "press", "target": r.target("Later")}), "not-supported")
	r.refused(r.do("background", Obj{"kind": "press", "target": r.target("Draw")}), "background-not-possible")
	r.refused(r.do("background", Obj{"kind": "press", "target": r.target("Name")}), "background-not-possible")
	if r.d.front != 2 {
		t.Fatal("an app was brought to the front in the background")
	}
}

func TestAnAppThatDoesNotAnswerIsNotPressedTwice(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	r.at["send"].answer = errSlow
	r.worked(r.do("drive", Obj{"kind": "press", "target": r.target("Send")}), viaControl)
	if n := r.d.notes(); len(n) != 1 {
		t.Fatalf("did %v", n)
	}
}

func TestThePointerIsUsedInDriveModeOnly(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	r.worked(r.do("drive", Obj{"kind": "press", "target": r.target("Draw")}), viaScreen)
	r.did("left down 525 352")
	r.did("left up 525 352")
	r.worked(r.do("drive", Obj{"kind": "click", "point": Obj{"x": 350.0, "y": 235.0}, "appId": "form.exe"}), viaScreen)
	r.worked(r.do("drive", Obj{"kind": "click", "target": r.target("One"), "button": "right"}), viaScreen)
	r.did("right up 300 520")
}

func TestATargetThatChangedIsNotPressed(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	send := r.target("Send")
	r.at["send"].info.Name = "Delete everything"
	r.refused(r.do("drive", Obj{"kind": "press", "target": send}), "target-changed")
	r.at["send"].gone = true
	r.refused(r.do("drive", Obj{"kind": "press", "target": send}), "target-gone")
	for _, ref := range []string{"e0", "e999", "x1", "", "e1x", "e99999999999999999999"} {
		r.refused(r.do("drive", Obj{"kind": "press", "target": Obj{"snapshotId": r.last["id"], "ref": ref}}), "target-gone")
	}
	r.nothing()
}

func TestAControlDrawnAnewIsFoundAgain(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(Params{"tryOut": []any{"find-again"}})
	send := r.target("Send")
	old := r.at["send"]
	old.gone = true
	anew := *old
	anew.gone = false
	root := r.d.find(1).root
	root.add(&anew)
	r.worked(r.do("background", Obj{"kind": "press", "target": send}), viaControl)
	// Two of the same name: neither is pressed.
	r = setup(t)
	r.look(Params{"tryOut": []any{"find-again"}})
	send = r.target("Send")
	old = r.at["send"]
	old.gone = true
	a, b := *old, *old
	a.gone, b.gone = false, false
	r.d.find(1).root.add(&a, &b)
	r.refused(r.do("background", Obj{"kind": "press", "target": send}), "target-gone")
	r.nothing()
}

func TestTextGoesIntoAField(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	r.d.front = 2
	r.worked(r.do("background", Obj{"kind": "setValue", "target": r.target("Name"), "value": "Grace"}), viaControl)
	r.at["name"].caret = [2]int{0, 5}
	r.worked(r.do("background", Obj{"kind": "type", "target": r.target("Name"), "text": "Ida 🦊"}), viaControl)
	if r.at["name"].text != "Ida 🦊" || r.d.front != 2 {
		t.Fatalf("the field holds %q", r.at["name"].text)
	}
	r.at["name"].native = true
	r.at["name"].caret = [2]int{3, 3}
	r.worked(r.do("background", Obj{"kind": "type", "target": r.target("Name"), "text": "!"}), viaControl)
	if r.at["name"].text != "Ida! 🦊" {
		t.Fatalf("the field holds %q", r.at["name"].text)
	}
	r.at["name"].info.ReadOnly = true
	r.refused(r.do("drive", Obj{"kind": "setValue", "target": r.target("Name"), "value": "x"}), "not-supported")
}

func TestAFieldThatOnlyListensToKeys(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.at["name"].deaf = true
	r.look(nil)
	r.d.front = 2
	r.refused(r.do("background", Obj{"kind": "setValue", "target": r.target("Name"), "value": "Grace"}), "background-not-possible")
	r.worked(r.do("drive", Obj{"kind": "setValue", "target": r.target("Name"), "value": "Grace"}), viaScreen)
	if r.at["name"].text != "Grace" || r.d.front != 1 {
		t.Fatalf("the field holds %q", r.at["name"].text)
	}
	// In front already, a background task may use keys too: nothing is brought up and no pointer moves.
	r.worked(r.do("background", Obj{"kind": "setValue", "target": r.target("Name"), "value": "Ida"}), viaApp)
}

func TestSwitchesAndSliders(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	r.worked(r.do("background", Obj{"kind": "setChecked", "target": r.target("I agree"), "checked": false}), viaControl)
	r.nothing()
	r.worked(r.do("background", Obj{"kind": "setChecked", "target": r.target("I agree"), "checked": true}), viaControl)
	if r.at["agree"].info.Toggle != 1 {
		t.Fatal("the box is not ticked")
	}
	r.at["agree"].info.Toggle = Unknown
	r.refused(r.do("drive", Obj{"kind": "setChecked", "target": r.target("I agree"), "checked": true}), "not-supported")
	r.worked(r.do("background", Obj{"kind": "setValue", "target": r.target("Size"), "value": "400"}), viaControl)
	if r.at["size"].at != 10 {
		t.Fatalf("the slider is at %v", r.at["size"].at)
	}
	r.refused(r.do("background", Obj{"kind": "setValue", "target": r.target("Size"), "value": "big"}), "not-supported")
}

func TestChoosingFromAList(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	r.worked(r.do("background", Obj{"kind": "select", "target": r.target("Colour"), "option": "green"}), viaControl)
	if r.at["color"].text != "Green" || r.at["color"].info.Expand != Collapsed {
		t.Fatalf("it shows %q, open %d", r.at["color"].text, r.at["color"].info.Expand)
	}
	r.refused(r.do("background", Obj{"kind": "select", "target": r.target("Colour"), "option": "Purple"}), "target-changed")
	if r.at["color"].info.Expand != Collapsed {
		t.Fatal("the list was left open")
	}
	r.worked(r.do("background", Obj{"kind": "select", "target": r.target("Files"), "option": "Two"}), viaControl)
	r.did("select Two")
}

func TestScrolling(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	r.d.front = 2
	r.worked(r.do("background", Obj{"kind": "scroll", "target": r.target("One"), "direction": "down", "amount": 3.0}), viaControl)
	if got := r.at["list"].scroll.V; got != 45 {
		t.Fatalf("scrolled to %v", got)
	}
	r.worked(r.do("background", Obj{"kind": "scroll", "appId": "form.exe", "direction": "up", "amount": 20.0}), viaControl)
	r.worked(r.do("background", Obj{"kind": "key", "appId": "form.exe", "combo": "ctrl+end"}), viaControl)
	if got := r.at["list"].scroll.V; got != 100 {
		t.Fatalf("scrolled to %v", got)
	}
	r.refused(r.do("background", Obj{"kind": "scroll", "target": r.target("Name"), "direction": "left"}), "background-not-possible")
	r.worked(r.do("drive", Obj{"kind": "scroll", "target": r.target("Name"), "direction": "down", "amount": 2.0}), viaScreen)
	r.did("wheel 300 165 -2")
}

func TestDragging(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	drag := Obj{"kind": "drag", "target": r.target("One"), "onto": r.target("Two"), "edge": "bottom"}
	r.refused(r.do("background", drag), "background-not-possible")
	r.nothing()
	r.worked(r.do("drive", drag), viaScreen)
	r.did("left down 300 520")
	r.did("left up 300 574")
}

func TestOpening(t *testing.T) {
	t.Parallel()
	r := setup(t)
	o := r.do("background", Obj{"kind": "openApp", "name": "paint box"})
	r.worked(o, viaSystem)
	if c := o["created"].(Obj)["apps"].([]string); c[0] != "paintbox.exe" {
		t.Fatalf("created %v", c)
	}
	r.refused(r.do("background", Obj{"kind": "openApp", "name": "Nothing"}), "target-gone")
	r.worked(r.do("background", Obj{"kind": "openUrl", "url": "https://example.com/a?b=c&d=%20#e", "appId": "two.exe"}), viaSystem)
	r.did("open https://example.com/a?b=c&d=%20#e in two.exe")
	for _, u := range []string{"file:///C:/Windows", "javascript:alert(1)", "https://", "http:///x", "https://a b", "https://example.com/\" --no-sandbox", "https://example.com\\@evil.example", "ms-settings:", "-x", "https://example.com/\n"} {
		r.refused(r.do("background", Obj{"kind": "openUrl", "url": u, "appId": "two.exe"}), "not-supported")
	}
	r.refused(r.do("background", Obj{"kind": "openUrl", "url": "https://example.com", "appId": "calc.exe"}), "target-gone")
	r.d.folders[`C:\Users\ada\Documents`], r.d.folders[`C:\Windows\notepad.exe`] = nil, errNo
	r.worked(r.do("background", Obj{"kind": "openPath", "path": `C:\Users\ada\Documents`}), viaSystem)
	for _, p := range []string{`C:\Windows\notepad.exe`, `\\server\share`, `//server/share`, `notes`, `C:notes`, `C:\x.{ED7BA470-8E54-465E-825C-99712043E01C}`, `shell:startup`, `\\?\C:\x`, `C:\a:b`} {
		r.refused(r.do("background", Obj{"kind": "openPath", "path": p}), "not-supported")
	}
	r.refused(r.do("background", Obj{"kind": "openPath", "path": `D:\gone`}), "target-gone")
}

func TestWholeWindows(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	r.worked(r.do("background", Obj{"kind": "moveWindow", "window": "hw:1", "bounds": rectJSON(Rect{10, 20, 300, 200})}), viaSystem)
	r.did("move 15 30 450 300")
	r.d.find(1).Minimized = true
	r.worked(r.do("background", Obj{"kind": "restoreWindow", "window": "hw:1", "bounds": rectJSON(Rect{10, 20, 300, 200}), "minimized": false, "fullScreen": false}), viaSystem)
	if r.d.find(1).Minimized {
		t.Fatal("still minimised")
	}
	r.refused(r.do("background", Obj{"kind": "restoreWindow", "window": "hw:1", "bounds": rectJSON(Rect{10, 20, 300, 200}), "fullScreen": true}), "not-supported")
	r.worked(r.do("background", Obj{"kind": "quitApp", "appId": "form.exe"}), viaSystem)
	r.did("close form.exe")
	r.worked(r.do("background", Obj{"kind": "quitApp", "appId": "form.exe"}), viaSystem)
	r.refused(r.do("background", Obj{"kind": "closeWindow", "window": "hw:1"}), "target-gone")
}

func TestWaitingForQuiet(t *testing.T) {
	t.Parallel()
	r := setup(t)
	r.look(nil)
	r.do("background", Obj{"kind": "press", "target": r.target("Send")})
	q := r.waitForQuiet(Params{"minMs": 20.0, "maxMs": 400.0})
	if q["settled"] != true || q["events"] != 1 {
		t.Fatalf("%v", q)
	}
}

// ---------------------------------------------------------------------------
// Pictures

func TestPicturesShowOneWindowAndNeverBungee(t *testing.T) {
	t.Parallel()
	r := setup(t)
	take := func(p Params) (Obj, func(x, y int) [3]uint8) {
		t.Helper()
		v, err := r.screenshot(p)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := base64.StdEncoding.DecodeString(v.(Obj)["png"].(string))
		img, err := png.Decode(bytes.NewReader(b))
		if err != nil {
			t.Fatal(err)
		}
		return v.(Obj), func(x, y int) [3]uint8 {
			c, g, b, _ := img.At(x, y).RGBA()
			return [3]uint8{uint8(c >> 8), uint8(g >> 8), uint8(b >> 8)}
		}
	}
	form, vault, none := [3]uint8{10, 100, 200}, [3]uint8{20, 100, 200}, [3]uint8{}
	o, at := take(Params{"window": "hw:1", "maxEdge": 350.0, "masks": []any{rectJSON(Rect{100, 140, 200, 20})}})
	if o["width"] != 300 || o["height"] != 350 || o["pixelsPerPoint"] != 0.75 || len(o["masked"].([]Obj)) != 1 {
		t.Fatalf("%v x %v at %v, masked %v", o["width"], o["height"], o["pixelsPerPoint"], o["masked"])
	}
	// The password box sits at 60,150 in the window, half that in the picture.
	if at(100, 80) != none || at(100, 60) != form || at(31, 76) != none {
		t.Fatalf("mask %v, beside it %v", at(100, 80), at(100, 60))
	}
	// Bungee's bar lies over the password manager there. The picture shows what is under the bar.
	_, at = take(Params{"region": rectJSON(Rect{790, 0, 100, 60})})
	if at(20, 20) != vault {
		t.Fatalf("under Bungee's bar there is %v", at(20, 20))
	}
	_, at = take(Params{"region": rectJSON(Rect{1300, 700, 100, 60})})
	if at(100, 100) != none {
		t.Fatalf("a system prompt shows: %v", at(100, 100))
	}
	for _, id := range []string{"hw:404", "cg:1", "nonsense"} {
		if _, err := r.screenshot(Params{"window": id}); err == nil {
			t.Fatalf("%s got a picture of something else", id)
		}
	}
}
