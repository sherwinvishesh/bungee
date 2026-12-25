// Reading a window into Bungee's snapshot format.

package main

import (
	"fmt"
	"slices"
	"strings"
	"sync"
)

type kept struct {
	node Node
	role string
	name string
}

// snap is what one look found. Its controls are held on to until eight newer looks have been taken.
type snap struct {
	pid    int
	window Handle
	class  string
	kept   []kept
	// known is for finding a control again. Empty when the list was cut short, because then nothing in
	// it is sure to be the only one.
	known []Known
	limit int
	// trying is the behaviours being measured when this look was taken. Whatever is done with one of its
	// controls later is done the same way.
	trying map[string]bool
}

func (s *snap) release() {
	for _, k := range s.kept {
		k.node.Release()
	}
}

type snapshots struct {
	mu    sync.Mutex
	count int
	order []string
	all   map[string]*snap
}

func (s *snapshots) put(x *snap) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.all == nil {
		s.all = map[string]*snap{}
	}
	s.count++
	id := "m" + itoa(s.count)
	s.all[id] = x
	s.order = append(s.order, id)
	for len(s.order) > 8 {
		s.all[s.order[0]].release()
		delete(s.all, s.order[0])
		s.order = s.order[1:]
	}
	return id
}

func (s *snapshots) get(id string) *snap {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.all[id]
}

func (h *Helper) tryOut(p Params) {
	h.trying = map[string]bool{}
	for _, v := range p.list("tryOut") {
		if n, ok := v.(string); ok {
			h.trying[n] = true
		}
	}
}

// nameMax is how much of a name is read. A paragraph on a page is a name too.
func (h *Helper) nameMax() int {
	if h.trying["whole-text"] {
		return 1000
	}
	return 200
}

const (
	maxVisits = 8000
	maxDepth  = 60
	valueMax  = 2000
)

type page struct {
	node   Node
	depth  int
	parent string
	dialog bool
	form   string
}

type walker struct {
	h        *Helper
	space    Space
	win      Window
	deadline float64
	limit    int

	out  []Obj
	kept []kept
	// truncated: the limit or the time ran out, so anything may be missing.
	truncated bool
	// offscreen: something is scrolled out of view. The rest of the window was still read.
	offscreen bool
	visited   int
	// pages are walked after everything around them: on a long page the list is cut, and the tabs and the
	// toolbar must not be what is lost.
	pages   []page
	inPages bool
	// had is what an open menu or list held. Some apps tell of it again among the window's own controls.
	had map[string]bool
}

func sameThing(role, name string, r Rect) string { return fmt.Sprint(role, "|", name, "|", r) }

// walk lists a control and what is in it. It keeps the node or lets it go.
func (w *walker) walk(n Node, up *Info, depth int, parent string, dialog bool, form string) {
	keep := false
	defer func() {
		if !keep {
			n.Release()
		}
	}()
	if w.truncated || depth > maxDepth {
		return
	}
	if nowMs() > w.deadline || w.visited > maxVisits || len(w.out) >= w.limit {
		w.truncated = true
		return
	}
	w.visited++
	i := n.Info()
	if slices.Contains(skipped, i.Type) {
		return
	}
	if isPage(i) && !w.inPages {
		w.pages = append(w.pages, page{n, depth, parent, dialog, form})
		keep = true
		return
	}
	role := roleIn(i, w.win.Class)
	acts := slices.Contains(actionable, role)
	if (i.Offscreen && !i.Focused) || (!i.Rect.Empty() && !w.win.Rect.Empty() && !i.Rect.Meets(w.win.Rect)) {
		// Scrolled out of view: said, not described. What comes after it may well be in view.
		if acts || role == "text" {
			w.offscreen = true
			w.more(parent)
		}
		return
	}

	name := nameOf(i, up)
	if name == "" && acts && !isField(role) {
		name = innerText(n, 0)
	}
	include := name != "" || role == "dialog" || role == "webarea" || role == "canvas"
	if acts {
		include = !i.Rect.Empty()
	}
	// A box around text that only repeats it says nothing.
	if role == "window" || role == "menubar" {
		include = false
	}

	if include && w.had != nil && w.had[sameThing(role, clip(name, w.h.nameMax()), i.Rect)] {
		return
	}

	mine, dialogHere, formHere := parent, dialog || role == "dialog", form
	if include {
		mine = "e" + itoa(len(w.out)+1)
		if role == "form" {
			formHere = mine
		}
		name = clip(name, w.h.nameMax())
		w.out = append(w.out, w.describe(n, i, up, role, name, mine, parent, depth, dialogHere, form))
		w.kept = append(w.kept, kept{n, role, name})
		keep = true
		depth++
	}
	if role == "tab" && (i.Selected == 1 || i.Rect.Empty()) {
		// GTK 3 keeps the page that a tab shows inside the tab. What lies on the tab itself is only its face.
		for _, c := range n.Children() {
			if p := c.Info(); p.Offscreen || p.Rect.Empty() || i.Rect.Has(p.Rect.Middle()) {
				c.Release()
			} else {
				w.walk(c, &i, depth, parent, dialogHere, formHere)
			}
		}
		return
	}
	if (role == "text" || role == "heading") && w.inPages && !i.Bare {
		w.within(n, &i, depth, mine, dialogHere, formHere, 0)
		return
	}
	if slices.Contains(leafRoles, role) && !(role == "popup" && i.Expand == Expanded) {
		return
	}
	if role == "combobox" && i.Expand != Expanded {
		return
	}
	for _, c := range n.Children() {
		w.walk(c, &i, depth, mine, dialogHere, formHere)
	}
}

// within lists the controls inside a text of a web page: the link in a heading or a sentence, and the field
// that its label is wrapped around. The words around them are in the text already.
func (w *walker) within(n Node, up *Info, depth int, parent string, dialog bool, form string, down int) {
	for _, c := range n.Children() {
		switch i := c.Info(); {
		case i.Bare || down > 6:
			c.Release()
		case i.Type == ctText || i.Type == ctGroup:
			w.within(c, up, depth, parent, dialog, form, down+1)
			c.Release()
		default:
			w.walk(c, up, depth, parent, dialog, form)
		}
	}
}

// more marks the box something was cut off by: that is what has to be scrolled.
func (w *walker) more(ref string) {
	if ref == "" {
		return
	}
	var at int
	for _, c := range ref[1:] {
		at = at*10 + int(c-'0')
	}
	if at >= 1 && at <= len(w.out) {
		w.out[at-1]["more"] = true
	}
}

func (w *walker) describe(n Node, i Info, up *Info, role, name, ref, parent string, depth int, dialog bool, form string) Obj {
	o := Obj{
		"ref": ref, "role": role, "nativeRole": nativeRole(i, closesWindow(i, up, w.win.Rect, w.space.of(w.win.Rect).Scale)), "name": name,
		"enabled": i.Enabled, "focused": i.Focused, "secure": role == "securefield", "depth": depth, "actions": actionsOf(i),
	}
	if name == "" {
		o["unnamed"] = true
	}
	if !i.Rect.Empty() {
		o["bounds"] = rectJSON(w.space.Points(i.Rect))
	}
	if parent != "" {
		o["parent"] = parent
	}
	if dialog {
		o["inDialog"] = true
	}
	if form != "" {
		o["form"] = form
	}
	if i.Return {
		o["isDefault"] = true
	}
	if d := strings.TrimSpace(i.Help); d != "" && d != name {
		o["description"] = clip(d, 200)
	}
	if i.Selected != Unknown {
		o["selected"] = i.Selected == 1
	}
	if i.Expand == Collapsed || i.Expand == Expanded || i.Expand == PartlyOpen {
		o["expanded"] = i.Expand != Collapsed
	}
	for k, v := range stateOf(n, i, role) {
		if k == "checked" || k == "selected" || (k == "value" && v != "" && v != name) {
			if s, ok := v.(string); ok {
				v = clip(s, valueMax)
			}
			o[k] = v
		}
	}
	if role == "slider" || role == "stepper" {
		if _, lo, hi, ok := n.Range(); ok {
			o["min"], o["max"] = fin(lo), fin(hi)
		}
	}
	return o
}

// stateOf is what a control holds: its text, its tick, its place on a scale. Nothing at all for a password field.
func stateOf(n Node, i Info, role string) Obj {
	o := Obj{}
	if i.Password || role == "securefield" {
		return o
	}
	switch role {
	case "checkbox", "switch":
		if c := checkedOf(i.Toggle); c != nil {
			o["checked"] = c
		}
	case "radio":
		if i.Selected != Unknown {
			o["checked"] = i.Selected == 1
		} else if c := checkedOf(i.Toggle); c != nil {
			o["checked"] = c
		}
	case "menuitem":
		if i.Toggle != Unknown {
			o["checked"] = checkedOf(i.Toggle)
		}
	case "slider", "stepper":
		if v, _, _, ok := n.Range(); ok {
			o["value"] = number(v)
		} else if s, ok := n.Value(); ok {
			o["value"] = s
		}
	case "text", "heading", "webarea", "button", "link", "tab", "image", "listitem", "group", "scrollarea":
	default:
		if i.Can.Has(CanValue) || i.Can.Has(CanText) {
			if s, ok := n.Value(); ok {
				o["value"] = breaks(s)
			}
		} else if role == "popup" {
			if s := chosenIn(n); s != "" {
				o["value"] = s
			}
		}
	}
	return o
}

func checkedOf(toggle int) any {
	switch toggle {
	case 0:
		return false
	case 1:
		return true
	case 2:
		return "mixed"
	}
	return nil
}

func number(v float64) string {
	b := strings.TrimRight(strings.TrimRight(formatFloat(v), "0"), ".")
	if b == "" || b == "-0" {
		return "0"
	}
	return b
}

// chosenIn is the option a closed drop-down shows, for one that does not tell it as its value.
func chosenIn(n Node) string {
	found := ""
	for _, c := range n.Children() {
		if i := c.Info(); found == "" && i.Selected == 1 {
			found = firstOf(i.Name)
		}
		c.Release()
	}
	return found
}

func actionsOf(i Info) []string {
	out := []string{}
	if i.Can&(CanInvoke|CanToggle|CanSelect|CanExpand) != 0 {
		out = append(out, "press")
	}
	if i.Can.Has(CanRange) && !i.ReadOnly {
		out = append(out, "increment", "decrement")
	}
	return out
}

// innerText is the first bit of text inside a control that has no name of its own.
func innerText(n Node, depth int) string {
	if depth > 2 {
		return ""
	}
	found := ""
	for k, c := range n.Children() {
		if found == "" && k < 6 {
			if i := c.Info(); !i.Password {
				if i.Type == ctText || i.Type == ctImage {
					found = firstOf(breaks(i.Name))
				}
				if found == "" {
					found = innerText(c, depth+1)
				}
			}
		}
		c.Release()
	}
	return found
}

func (w *walker) known() []Known {
	if w.truncated {
		return nil
	}
	isText := func(k kept) bool { return k.name != "" && (k.role == "text" || k.role == "heading") }
	out := make([]Known, len(w.kept))
	before := ""
	for i, k := range w.kept {
		out[i] = Known{Role: k.role, Name: k.name, Before: before, Dialog: w.out[i]["inDialog"] == true, Active: slices.Contains(actionable, k.role)}
		if isText(k) {
			before = k.name
		}
	}
	after := ""
	for i := len(out) - 1; i >= 0; i-- {
		out[i].After = after
		if isText(w.kept[i]) {
			after = w.kept[i].name
		}
	}
	return out
}

// openLists are the menus and drop-downs an app has open over a window, the one on top first. Windows
// draws each in a window of its own.
func (h *Helper) openLists(win Window) []Window {
	var out []Window
	for _, w := range h.desk.Windows() {
		if w.ID == win.ID {
			break
		}
		if w.Popup && !w.Dialog && w.PID == win.PID && !w.Minimized && w.Rect.W > 1 && w.Rect.H > 1 {
			out = append(out, w)
		}
	}
	return out
}

// asking is the dialog a window waits for: one that belongs to it, while the window itself is switched off.
func (h *Helper) asking(win Window) (Window, bool) {
	if win.Enabled {
		return Window{}, false
	}
	for _, w := range h.desk.Windows() {
		if w.Owner == win.ID && w.PID == win.PID && !w.Popup && w.Enabled && !w.Minimized {
			return w, true
		}
	}
	return Window{}, false
}

// read lists what is in front first: an open menu, then a dialog the window waits for, then the window.
func (h *Helper) read(win Window, s Space, deadline float64, limit int) (w *walker, open string) {
	w = &walker{h: h, space: s, win: win, deadline: deadline, limit: limit}
	inside := func(x Window, dialog bool) {
		root := h.desk.Root(x.ID)
		if root == nil {
			return
		}
		own := *w
		own.win = x
		i := root.Info()
		for _, c := range root.Children() {
			own.walk(c, &i, 1, "", dialog, "")
		}
		root.Release()
		own.win = win
		*w = own
	}
	for _, l := range h.openLists(win) {
		before := len(w.out)
		inside(l, false)
		if len(w.out) > before {
			open = "place"
			if w.had == nil {
				w.had = map[string]bool{}
			}
			for _, k := range w.kept[before:] {
				w.had[sameThing(k.role, k.name, k.node.Info().Rect)] = true
			}
		} else if open == "" && l.Class == menuClass {
			open = "unlisted"
		}
	}
	if d, ok := h.asking(win); ok {
		inside(d, true)
	}
	inside(win, win.Dialog)
	if slices.Contains(terminalWindows, win.Class) && !w.truncated && !slices.ContainsFunc(w.kept, func(k kept) bool { return k.role == "terminal" }) {
		w.whole(h.desk.Root(win.ID))
	}
	w.inPages = true
	pages := w.pages
	w.pages = nil
	for _, p := range pages {
		w.walk(p.node, nil, p.depth, p.parent, p.dialog, p.form)
	}
	return w, open
}

// whole lists a command line that says nothing of its inside as one thing to type into, so that nobody takes
// it for an ordinary window.
func (w *walker) whole(root Node) {
	if root == nil {
		return
	}
	i := root.Info()
	i.Focused = w.h.desk.Foreground() == w.win.ID
	name := firstOf(w.win.Title, "Command line")
	w.out = append(w.out, w.describe(root, i, nil, "terminal", name, "e"+itoa(len(w.out)+1), "", 1, false, ""))
	w.kept = append(w.kept, kept{root, "terminal", name})
}

var settingsApps = []string{"systemsettings.exe", "gnome-control-center", "org.gnome.settings", "systemsettings", "org.kde.systemsettings"}

// settingsTitle adds the open page to the title of the system's own Settings, which is often just "Settings".
// The engine's gate leaves the pages for privacy and security to the person, and knows them by the title.
func settingsTitle(title string, w *walker) string {
	var pages []string
	for i, k := range w.kept {
		chosen := (k.role == "listitem" || k.role == "tab") && w.out[i]["selected"] == true
		if (chosen || k.role == "heading") && k.name != "" && len(pages) < 6 && !slices.Contains(pages, k.name) {
			pages = append(pages, clip(k.name, 60))
		}
	}
	if len(pages) == 0 {
		pages = []string{"the page is not known, so it is treated as Privacy & security"}
	}
	return title + ": " + strings.Join(pages, ", ")
}

// menuClass is the window class of every menu Windows draws itself.
const menuClass = "#32768"

// chosenWindow is the window a request is about: the one it names, else the app's, else the one in front.
func (h *Helper) chosenWindow(p Params) (Window, bool) {
	if id := p.str("window"); id != "" {
		if w, ok := h.findWindow(id); ok {
			return w, true
		}
	}
	if !p.has("appId") {
		return h.frontWindow()
	}
	all := h.windowsOf(p.str("appId"))
	front, _ := h.frontWindow()
	for _, test := range []func(Window) bool{
		func(w Window) bool { return w.ID == front.ID },
		func(w Window) bool { return !w.Popup && !w.Minimized },
		func(w Window) bool { return !w.Popup },
	} {
		if i := slices.IndexFunc(all, test); i >= 0 {
			return all[i], true
		}
	}
	return Window{}, false
}

// secretFocus is whether a password field has the keyboard. sure is false when the focus could not be read.
func (h *Helper) secretFocus() (secret, sure bool) {
	n := h.desk.Focused()
	if n == nil {
		return false, false
	}
	defer n.Release()
	return n.Info().Password, true
}

func (h *Helper) snapshot(p Params) (any, error) {
	h.tryOut(p)
	begun := nowMs()
	timeout := max(200, p.num("timeoutMs", 3000))
	limit := int(max(10, p.num("maxElements", 400)))
	locked := h.desk.Locked()
	s := h.space()
	done := func(o Obj, x *snap) (any, error) {
		o["id"] = h.snaps.put(x)
		o["takenAt"] = wallMs()
		o["screenLocked"] = locked
		o["elapsedMs"] = nowMs() - begun
		return o, nil
	}
	empty := Obj{"app": nil, "window": nil, "elements": []Obj{}, "truncated": false, "secureFocus": false}
	// Behind a lock screen or a system prompt there is nothing for Bungee to describe.
	if locked {
		return done(empty, &snap{})
	}
	secret, _ := h.secretFocus()
	empty["secureFocus"] = secret
	win, ok := h.chosenWindow(p)
	if !ok {
		return done(empty, &snap{})
	}
	empty["app"] = h.appOf(win)
	if h.own.has(win.PID) {
		// Bungee never describes its own windows to a model.
		return done(empty, &snap{pid: win.PID})
	}
	h.lastPID = win.PID
	front, _ := h.frontWindow()
	empty["window"] = h.windowJSON(win, s, win.ID == front.ID)
	if isSystemPrompt(win.names()...) {
		return done(empty, &snap{pid: win.PID, window: win.ID})
	}
	w, open := h.read(win, s, begun+timeout, limit)
	o := empty
	if slices.ContainsFunc(win.names(), func(n string) bool { return slices.Contains(settingsApps, n) }) {
		o["window"].(Obj)["title"] = settingsTitle(win.Title, w)
	}
	if w.out != nil {
		o["elements"] = w.out
	}
	o["truncated"], o["offscreen"] = w.truncated, w.offscreen
	if open != "" {
		o["openList"] = open
	}
	return done(o, &snap{pid: win.PID, window: win.ID, class: win.Class, kept: w.kept, known: w.known(), limit: limit, trying: h.trying})
}

// found is a control that was looked up again and is what the engine expects it to be.
type found struct {
	node Node
	info Info
	pid  int
	win  Handle
	role string
}

// resolve finds a target from an earlier look. Anything but a clear match is a refusal.
func (h *Helper) resolve(t Params) (found, *Receipt) {
	gone := bad("target-gone", "That element is no longer on the screen.")
	x := h.snaps.get(t.str("snapshotId"))
	ref := t.str("ref")
	if x == nil || !strings.HasPrefix(ref, "e") {
		return found{}, &gone
	}
	if h.own.has(x.pid) {
		r := bad("own-window", "Bungee does not act on its own windows.")
		return found{}, &r
	}
	at := 0
	for _, c := range ref[1:] {
		if c < '0' || c > '9' || at > maxVisits {
			return found{}, &gone
		}
		at = at*10 + int(c-'0')
	}
	if at < 1 || at > len(x.kept) {
		return found{}, &gone
	}
	h.trying = x.trying
	if h.trying == nil {
		h.trying = map[string]bool{}
	}
	n := x.kept[at-1].node
	i, ok := n.Fresh()
	if !ok {
		if n = h.findAgain(x, at-1); n == nil {
			return found{}, &gone
		}
		if i, ok = n.Fresh(); !ok {
			return found{}, &gone
		}
	}
	role := roleIn(i, x.class)
	// The whole of a command line that says nothing of its inside (walker.whole) is known by its place in the list.
	whole := x.kept[at-1].role == "terminal" && role != "terminal"
	if whole {
		role = "terminal"
	}
	if want := t.obj("expect"); want != nil && !whole {
		if r := want.str("role"); r != "" && r != role {
			c := bad("target-changed", "It is now a "+role+", not a "+r+".")
			return found{}, &c
		}
		if name := want.str("name"); name != "" {
			if now := clip(h.nameNow(n, i, role), h.nameMax()); now != name {
				c := bad("target-changed", "It is now called \""+clip(now, 60)+"\".")
				return found{}, &c
			}
		}
	}
	return found{n, i, x.pid, x.window, role}, nil
}

func (h *Helper) nameNow(n Node, i Info, role string) string {
	var up *Info
	if i.Type == ctButton && frameButtons[i.ID] != "" {
		if p := n.Parent(); p != nil {
			u := p.Info()
			up = &u
			p.Release()
		}
	}
	name := nameOf(i, up)
	if name == "" && slices.Contains(actionable, role) && !isField(role) {
		name = innerText(n, 0)
	}
	return name
}

// findAgain is for a window that was drawn anew, so that the control Bungee saw is no more. It is the same
// one in the same window as it is now, or nil if there is any doubt.
func (h *Helper) findAgain(x *snap, at int) Node {
	if !h.trying["find-again"] || len(x.known) == 0 {
		return nil
	}
	win, ok := h.window(x.window)
	if !ok || win.PID != x.pid {
		return nil
	}
	w, _ := h.read(win, h.space(), nowMs()+1500, x.limit)
	i := -1
	if !w.truncated {
		i = sameOne(at, x.known, w.known())
	}
	var n Node
	for j, k := range w.kept {
		if j == i {
			n = k.node
		} else {
			k.node.Release()
		}
	}
	if n != nil {
		// It takes the place of the one that went, so it is let go of with the rest of that look.
		x.kept[at].node.Release()
		x.kept[at].node = n
	}
	return n
}

func (h *Helper) readState(p Params) (any, error) {
	f, no := h.resolve(p.obj("target"))
	if no != nil {
		return nil, nil
	}
	o := Obj{"enabled": f.info.Enabled, "focused": f.info.Focused}
	if f.role == "securefield" {
		return o, nil
	}
	if f.info.Selected != Unknown {
		o["selected"] = f.info.Selected == 1
	}
	if f.info.Expand == Collapsed || f.info.Expand == Expanded || f.info.Expand == PartlyOpen {
		o["expanded"] = f.info.Expand != Collapsed
	}
	for k, v := range stateOf(f.node, f.info, f.role) {
		o[k] = v
	}
	if s, ok := o["value"].(string); ok && (f.role == "popup" || f.role == "combobox") {
		o["selectedOption"] = s
	}
	if isField(f.role) {
		if a, b, ok := f.node.Caret(); ok {
			o["selection"] = Obj{"start": a, "end": b}
		}
	}
	return o, nil
}
