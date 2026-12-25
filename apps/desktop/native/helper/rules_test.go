package main

import (
	"fmt"
	"slices"
	"strings"
	"testing"
)

// The same cases as the Mac helper's (apps/desktop/test/talk-key-swift.test.ts).
func TestTalkKey(t *testing.T) {
	run := func(steps ...string) string {
		k := TalkKey{on: true}
		var out []string
		for _, s := range steps {
			got := ""
			switch s {
			case "alt+":
				got = k.alt(true, false)
			case "drag+":
				got = k.alt(true, true)
			case "alt-":
				got = k.alt(false, false)
			case "key":
				if k.joined() {
					got = "cancel"
				}
			case "off":
				k.set(false)
			case "on":
				k.set(true)
			}
			if got == "" {
				got = "-"
			}
			out = append(out, got)
		}
		return strings.Join(out, " ")
	}
	for steps, want := range map[string]string{
		"alt+ alt-":                    "down up",
		"alt+ key key alt- alt+ alt-":  "down cancel - - down up",
		"drag+ key alt- alt+ alt-":     "- - - down up",
		"alt- key":                     "- -",
		"alt+ off alt- on alt- alt+":   "down - - - - down",
		"alt+ alt+ alt+ alt-":          "down - - up",
		"off alt+ key alt- on":         "- - - - -",
		"alt+ off on key alt- alt+":    "down - - - - down",
		"drag+ alt+ key alt- alt+ key": "- - - - down cancel",
	} {
		if got := run(strings.Fields(steps)...); got != want {
			t.Errorf("%s: %s, not %s", steps, got, want)
		}
	}
}

type ear struct {
	Listener
	said  []string
	clock float64
	own   bool
	at    bool
	// lost are keys whose key-up was never heard.
	lost map[uint16]bool
}

func earOn(input, talk bool) *ear {
	e := &ear{clock: 1000}
	e.Listener = Listener{
		emit: func(o Obj) {
			s := fmt.Sprint(o["ev"], ":", o["kind"], o["state"], ":", o["key"])
			e.said = append(e.said, strings.ReplaceAll(s, "<nil>", ""))
		},
		now: func() float64 { return e.clock }, ownFront: func() bool { return e.own }, ownAt: func(Pt) bool { return e.at },
		ownWin: func(h Handle) bool { return h == 7 }, points: func(p Pt) Pt { return Pt{p.X / 2, p.Y / 2} },
	}
	e.held = func(vk uint16) bool { return !e.lost[vk] }
	e.want(&input, &talk)
	return e
}

func (e *ear) tap(vk uint16) { e.Key(vk, true, false); e.Key(vk, false, false) }

func (e *ear) heard(t *testing.T, want ...string) {
	t.Helper()
	if !slices.Equal(e.said, want) {
		t.Fatalf("heard %q, not %q", e.said, want)
	}
	e.said = nil
}

func TestLettersStayPrivate(t *testing.T) {
	e := earOn(true, false)
	for _, k := range []string{"a", "z", "7", "f5", "home", ";"} {
		e.tap(keyCodes[k])
	}
	e.tap(0xE7) // a character with no key of its own
	e.heard(t, "input:key:other", "input:key:other", "input:key:other", "input:key:other", "input:key:other", "input:key:other", "input:key:other")
	e.tap(vkEscape)
	e.tap(vkReturn)
	e.heard(t, "input:key:escape", "input:key:enter")
}

func TestEscCountsEverywhereAndOwnKeysDoNot(t *testing.T) {
	e := earOn(true, false)
	e.own = true
	e.tap(keyCodes["a"])
	e.tap(vkEscape)
	e.tap(vkEscape)
	e.heard(t, "input:key:escape", "input:key:escape")
	// What Bungee sends itself is never the person's.
	e.own = false
	e.Key(vkEscape, true, true)
	e.Button(true, true, Pt{})
	e.Moved(true, Pt{500, 500})
	e.Wheel(true)
	e.heard(t)
	// A key that is held down repeats; it was pressed once.
	e.Key(vkEscape, true, false)
	e.Key(vkEscape, true, false)
	e.Key(vkEscape, false, false)
	e.heard(t, "input:key:escape")
}

func TestARestingHandIsNotAMove(t *testing.T) {
	e := earOn(true, false)
	e.Moved(false, Pt{100, 100})
	e.clock += 50
	e.Moved(false, Pt{118, 100}) // 9 points
	e.heard(t)
	e.clock += 50
	e.Moved(false, Pt{130, 100}) // 15 points
	e.heard(t, "input:mouse-move:")
	// A long rest starts a new count.
	e.clock += 1000
	e.Moved(false, Pt{180, 100})
	e.heard(t)
	e.at = true
	e.clock += 50
	e.Moved(false, Pt{400, 100})
	e.Button(true, false, Pt{400, 100})
	e.heard(t)
	e.at = false
	e.Button(true, false, Pt{400, 100})
	e.Wheel(false)
	e.Wheel(false)
	e.heard(t, "input:mouse-button:", "input:scroll:")
}

func TestAltFromAnyAppIsTalk(t *testing.T) {
	e := earOn(false, true)
	e.tap(vkLAlt)
	e.heard(t, "talk:down:", "talk:up:")
	// AltGr reaches the hook as Ctrl and then Alt. It types a character.
	e.Key(vkLCtrl, true, false)
	e.Key(vkRAlt, true, false)
	e.Key(vkLCtrl, false, false)
	e.Key(vkRAlt, false, false)
	e.heard(t)
	// Alt+Tab is not talk, and nobody is told which key it was.
	e.Key(vkLAlt, true, false)
	e.Key(vkTab, true, false)
	e.Key(vkTab, false, false)
	e.Key(vkLAlt, false, false)
	e.heard(t, "talk:down:", "talk:cancel:")
	// A drag with Alt.
	e.Button(true, false, Pt{})
	e.Key(vkLAlt, true, false)
	e.Button(false, false, Pt{})
	e.Key(vkLAlt, false, false)
	e.heard(t)
	e.Key(vkLAlt, true, false)
	e.Button(true, false, Pt{})
	e.Button(false, false, Pt{})
	e.Key(vkLAlt, false, false)
	e.heard(t, "talk:down:", "talk:cancel:")
	// Holding it is not reported as the person's input either.
	e = earOn(true, true)
	e.tap(vkLAlt)
	e.heard(t, "talk:down:", "talk:up:")
}

// On Linux AltGr is a key of its own, and writes @ and the euro sign on many keyboards.
func TestAltGrIsNotTalk(t *testing.T) {
	e := earOn(true, true)
	e.Key(vkAltGr, true, false)
	e.Key(0x51, true, false)
	e.Key(0x51, false, false)
	e.Key(vkAltGr, false, false)
	if s := strings.Join(e.said, " "); strings.Contains(s, "talk") {
		t.Errorf("it said %s", s)
	}
}

func TestTheAppFromJustBefore(t *testing.T) {
	e := earOn(false, false)
	for _, h := range []Handle{1, 2, 1, 7, 0} {
		e.Front(h)
	}
	if got := e.recentWindows(); !slices.Equal(got, []Handle{1, 2}) {
		t.Fatalf("%v", got)
	}
}

func TestShortcuts(t *testing.T) {
	for raw, want := range map[string]string{
		"Ctrl+S": "ctrl+s", "win+down": "cmd+down", "meta+down": "cmd+down", "shift+control+Tab": "ctrl+shift+tab", "ctrl++": "ctrl+=", "ctrl+plus": "ctrl+=",
		"alt+left": "alt+left", "Return": "enter", "ctrl ⇧ z": "ctrl+shift+z", "f12": "f12", "ctrl+-": "ctrl+-", "ctrl+0": "ctrl+0", "cmd+cmd+e": "cmd+e",
	} {
		c, ok := parseKeys(raw)
		if !ok || c.Canonical != want {
			t.Errorf("%q is %q", raw, c.Canonical)
		}
	}
	for _, raw := range []string{"", "ctrl", "ctrl+shift", "a+b", "ctrl+hyper", "+"} {
		if c, ok := parseKeys(raw); ok {
			t.Errorf("%q is %q", raw, c.Canonical)
		}
	}
	// Every key that goes down comes up again, the modifiers last and in turn.
	c, _ := parseKeys("ctrl+shift+left")
	var s []string
	for _, k := range chord(c) {
		s = append(s, fmt.Sprintf("%#x %v %v", k.VK, k.Up, k.Extended))
	}
	if got := strings.Join(s, ", "); got != "0x11 false false, 0x10 false false, 0x25 false true, 0x25 true true, 0x10 true false, 0x11 true false" {
		t.Fatal(got)
	}
}

func TestTextBecomesKeys(t *testing.T) {
	g := lettersOf("a\r\n🦊\t")
	if len(g) != 4 || g[0][0].Char != 'a' || g[1][0].VK != vkReturn || len(g[2]) != 4 || g[3][0].VK != vkTab {
		t.Fatalf("%v", g)
	}
	if splice("a🦊b", 1, 3, "x") != "axb" || splice("abc", 9, 2, "d") != "abcd" || splice("", 0, 0, "é") != "é" {
		t.Fatal("splice")
	}
	if clip("héllo", 5) != "héllo" || clip("héllo!", 5) != "héllo…" {
		t.Fatal("clip")
	}
}

// Worked through by hand from Chromium's placement rules (ui/display/win/scaling_util.cc).
func TestDisplaysAreLaidOutAsElectronDoes(t *testing.T) {
	at := func(all ...Display) []Rect {
		var out []Rect
		for _, p := range newSpace(all) {
			out = append(out, p.Points)
		}
		return out
	}
	main := Display{ID: "a", Pixels: Rect{0, 0, 3840, 2160}, Scale: 2, Primary: true}
	right := Display{ID: "b", Pixels: Rect{3840, 0, 1920, 1080}, Scale: 1}
	for name, c := range map[string]struct {
		all  []Display
		want []Rect
	}{
		"to the right":            {[]Display{right, main}, []Rect{{0, 0, 1920, 1080}, {1920, 0, 1920, 1080}}},
		"to the left, lower":      {[]Display{main, {Pixels: Rect{-1920, 540, 1920, 1080}, Scale: 1}}, []Rect{{0, 0, 1920, 1080}, {-1920, 270, 1920, 1080}}},
		"to the left, ends level": {[]Display{main, {Pixels: Rect{-1920, 1080, 1920, 1080}, Scale: 1}}, []Rect{{0, 0, 1920, 1080}, {-1920, 0, 1920, 1080}}},
		"above, sticking out":     {[]Display{main, {Pixels: Rect{-960, -1080, 1920, 1080}, Scale: 1}}, []Rect{{0, 0, 1920, 1080}, {-1440, -1080, 1920, 1080}}},
		"below, wider":            {[]Display{main, {Pixels: Rect{-300, 2160, 4500, 1500}, Scale: 1.5}}, []Rect{{0, 0, 1920, 1080}, {-200, 1080, 3000, 1000}}},
		"third behind the second": {[]Display{main, right, {Pixels: Rect{5760, 0, 1500, 1500}, Scale: 1.5}}, []Rect{{0, 0, 1920, 1080}, {1920, 0, 1920, 1080}, {3840, 0, 1000, 1000}}},
	} {
		if got := at(c.all...); !slices.Equal(got, c.want) {
			t.Errorf("%s: %v, not %v", name, got, c.want)
		}
	}
	s := newSpace([]Display{main, right})
	for _, p := range []Pt{{0, 0}, {3838, 2158}, {3840, 0}, {5759, 1079}, {1000, 20}} {
		if back := s.Pixel(s.Point(p)); back != p {
			t.Errorf("%v came back as %v", p, back)
		}
	}
	if r := s.Pixels(s.Points(Rect{4000, 100, 300, 200})); r != (Rect{4000, 100, 300, 200}) {
		t.Errorf("a rect came back as %v", r)
	}
	if len(newSpace(nil)) != 0 || newSpace(nil).Point(Pt{3, 4}) != (Pt{3, 4}) {
		t.Error("no displays")
	}
}

// The same cases as the Mac helper's (apps/desktop/test/again-swift.test.ts).
func TestFindingAControlAgain(t *testing.T) {
	k := func(role, name, before, after string, dialog bool) Known {
		return Known{role, name, before, after, dialog, slices.Contains(actionable, role)}
	}
	row := func(who string) []Known {
		return []Known{k("text", who, "", "", false), k("button", "Delete", who, "", false)}
	}
	rows := func(names ...string) (out []Known) {
		for i, n := range names {
			r := row(n)
			if i > 0 {
				r[0].Before = names[i-1]
			}
			if i < len(names)-1 {
				r[0].After, r[1].After = names[i+1], names[i+1]
			}
			out = append(out, r...)
		}
		return out
	}
	page := []Known{k("button", "Continue", "", "", false), k("textfield", "Name", "", "", false)}
	for name, c := range map[string]struct {
		i         int
		then, now []Known
		want      int
	}{
		"drawn again the same":            {3, rows("Ann", "Bo", "Cy"), rows("Ann", "Bo", "Cy"), 3},
		"its own row has gone":            {1, rows("Ann", "Bo"), rows("Bo"), -1},
		"another row took its place":      {1, rows("Ann", "Bo"), rows("Cy", "Bo"), -1},
		"nothing tells them apart":        {1, append(row("Ann"), row("Ann")...), append(row("Ann"), row("Ann")...), -1},
		"no name":                         {0, []Known{k("button", "", "Ann", "", false)}, []Known{k("button", "", "Ann", "", false)}, -1},
		"a dialog came up":                {0, page, []Known{k("button", "Continue", "", "", true), k("button", "Cancel", "", "", true)}, -1},
		"the next page of the form":       {0, page, []Known{page[0], k("textfield", "Card number", "", "", false), k("textfield", "Expiry", "", "", false)}, -1},
		"one label changed in its place":  {0, append(slices.Clone(page), k("button", "Clear all", "", "", false)), append(slices.Clone(page), k("button", "Clear", "", "", false)), 0},
		"rows came with the same buttons": {0, append([]Known{k("button", "Save", "", "", false)}, rows("Ann")...), append([]Known{k("button", "Save", "", "", false)}, rows("Ann", "Bo")...), 0},
		"out of range":                    {9, page, page, -1},
	} {
		if got := sameOne(c.i, c.then, c.now); got != c.want {
			t.Errorf("%s: %d, not %d", name, got, c.want)
		}
	}
}

func TestRoles(t *testing.T) {
	for _, c := range []struct {
		i    Info
		want string
	}{
		{Info{Type: ctButton, Can: CanInvoke}, "button"},
		{Info{Type: ctButton, Can: CanToggle}, "switch"},
		{Info{Type: ctButton, Can: CanExpand, Expand: Collapsed}, "popup"},
		{Info{Type: ctEdit, Aria: "searchbox"}, "searchfield"},
		{Info{Type: ctDocument, Framework: "Chrome", Can: CanValue}, "webarea"},
		{Info{Type: ctDocument, Framework: "Win32", Can: CanText}, "textarea"},
		{Info{Type: ctComboBox, Can: CanValue}, "combobox"},
		{Info{Type: ctComboBox, Can: CanValue, ReadOnly: true}, "popup"},
		{Info{Type: ctGroup, Aria: "alertdialog"}, "dialog"},
		{Info{Type: ctText, Aria: "heading"}, "heading"},
		{Info{Type: ctPane, Can: CanScroll}, "scrollarea"},
		{Info{Type: ctCustom, Aria: "gridcell"}, "cell"},
		{Info{Type: ctWindow, Dialog: true}, "dialog"},
		{Info{Type: 50999}, "other"},
	} {
		if got := roleOf(c.i); got != c.want {
			t.Errorf("%s %v is a %s, not a %s", typeNames[c.i.Type], c.i, got, c.want)
		}
	}
	known := []string{"button", "link", "textfield", "textarea", "securefield", "searchfield", "checkbox", "switch", "radio", "combobox", "popup", "menu", "menuitem", "menubar", "tab", "tablist", "list", "listitem", "table", "row", "cell", "slider", "stepper", "image", "canvas", "text", "heading", "group", "form", "dialog", "toolbar", "scrollarea", "webarea", "window", "terminal", "other"}
	for kind := range typeNames {
		for _, aria := range []string{"", "button", "grid", "nonsense"} {
			if r := roleOf(Info{Type: kind, Aria: aria}); !slices.Contains(known, r) {
				t.Errorf("%s is a %q, which the engine does not know", typeNames[kind], r)
			}
		}
	}
}

func TestTheButtonThatClosesTheWindow(t *testing.T) {
	win := Rect{100, 100, 1000, 700}
	corner := Info{Type: ctButton, Name: "Schließen", Rect: Rect{1054, 100, 46, 32}}
	inside := Info{Type: ctButton, Name: "Close", Rect: Rect{1000, 200, 60, 30}}
	bar := Info{Type: ctTitleBar}
	if !closesWindow(corner, nil, win, 1) || closesWindow(inside, nil, win, 1) {
		t.Fatal("told by its place")
	}
	if !closesWindow(Info{Type: ctButton, ID: "Close"}, &bar, win, 1) || closesWindow(Info{Type: ctButton, ID: "Minimize", Rect: Rect{1060, 100, 40, 30}}, &bar, win, 1) {
		t.Fatal("told by the title bar")
	}
}

func TestProgramsInCommandLines(t *testing.T) {
	for line, want := range map[string]string{
		`"C:\Program Files\One\one.exe" --single-argument %1`: `C:\Program Files\One\one.exe`,
		`C:\Program Files\Two\Two.EXE -osint -url "%1"`:       `C:\Program Files\Two\Two.EXE`,
		`rundll32`: `rundll32`,
		``:         ``,
	} {
		if got := commandPath(line); got != want {
			t.Errorf("%s: %s", line, got)
		}
	}
	if exeName(`C:\Program Files\Two\Two.EXE`) != "two.exe" || exeName("one.exe") != "one.exe" {
		t.Error("exeName")
	}
}
