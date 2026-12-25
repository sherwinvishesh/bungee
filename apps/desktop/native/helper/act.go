// Carrying out one action. What a control offers through UI Automation comes first: it works on apps
// in the background and never moves the pointer. Keys go only to an app that is in front, and the
// pointer is used in Drive mode only.

package main

import (
	"math"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

type Receipt struct {
	ok      bool
	via     string
	reason  string
	detail  string
	created Obj
}

func good(via string) Receipt             { return Receipt{ok: true, via: via} }
func bad(reason, why string) Receipt      { return Receipt{via: "none", reason: reason, detail: why} }
func (r Receipt) saying(s string) Receipt { r.detail = s; return r }

func (r Receipt) json(begun float64) Obj {
	o := Obj{"ok": r.ok, "delivered": r.via, "elapsedMs": nowMs() - begun}
	if r.reason != "" {
		o["reason"] = r.reason
	}
	if r.detail != "" {
		o["detail"] = r.detail
	}
	if r.created != nil {
		o["created"] = r.created
	}
	return o
}

const (
	viaControl = "accessibility"
	// viaApp: keys that were sent when the app was seen to be in front.
	viaApp    = "event-to-app"
	viaScreen = "event-global"
	viaSystem = "system"
)

var (
	ownWindow   = bad("own-window", "Bungee does not act on its own windows.")
	ownInTheWay = bad("own-window", "A Bungee window is in the way.")
	secretField = bad("secure-field", "Bungee does not type into password fields.")
	stopped     = bad("paused", "Bungee was stopped on the way.")
	greyed      = bad("not-supported", "This control is greyed out.")
	noPlace     = bad("target-gone", "The control has no place on the screen to click.")
)

func (h *Helper) act(p Params) (any, error) {
	begun := nowMs()
	h.tryOut(p)
	// Keys sent while the screen is locked would land in the password box. Checked here as well as in the engine.
	if h.desk.Locked() {
		return bad("screen-locked", "The screen is locked, or a system prompt is in front.").json(begun), nil
	}
	a := p.obj("action")
	if a == nil || a.str("kind") == "" {
		return nil, fail("protocol", "act needs an action")
	}
	d := &doing{Helper: h, a: a, drive: p.str("mode") == "drive", space: h.space(), halt: h.asked}
	if ms := p.num("timeoutMs", 0); ms > 0 {
		d.deadline = begun + ms
	}
	if d.halted() {
		return d.ended().json(begun), nil
	}
	r := d.run()
	if !r.ok {
		h.arm(0)
	}
	return r.json(begun), nil
}

// doing is one action on its way.
type doing struct {
	*Helper
	a     Params
	drive bool
	space Space
	halt  int64
	// deadline is when the engine stops waiting. What is done after that is done behind its back, and then
	// done again when it tries once more.
	deadline float64
}

// halted is looked at straight before anything is done to the screen.
func (d *doing) halted() bool {
	return d.halts.Load() != d.halt || (d.deadline > 0 && nowMs() > d.deadline)
}

func (d *doing) ended() Receipt {
	if d.halts.Load() != d.halt {
		return stopped
	}
	return bad("timeout", "Time ran out on the way. A part of it may be done: look before trying again.")
}

// left is how long there is to wait for something, at most `most`.
func (d *doing) left(most float64) float64 {
	if d.deadline == 0 {
		return most
	}
	return min(most, max(0, d.deadline-nowMs()-300))
}

// allowed is the last word on an app before anything is done to it, whatever the engine decided.
func (d *doing) allowed(pid int) *Receipt {
	var no Receipt
	app, _ := d.desk.AppOf(pid)
	switch {
	case pid <= 0:
		// Without knowing whose it is, none of the questions below has an answer.
		no = bad("not-supported", "Bungee could not tell which app this window belongs to, so it left it alone.")
	case d.own.has(pid):
		no = ownWindow
	case isSystemPrompt(append([]string{app.Exe}, app.Also...)...):
		no = bad("not-supported", "That is a system security prompt. Only you can answer it.")
	case d.desk.Elevated(pid):
		no = bad("permission-missing", "That app runs as administrator, and Bungee can't use it. Open it the normal way, or do this step yourself.")
	default:
		return nil
	}
	return &no
}

// begin is called once it is known which app an action is for.
func (d *doing) begin(pid int) *Receipt {
	if d.halted() {
		no := d.ended()
		return &no
	}
	if no := d.allowed(pid); no != nil {
		return no
	}
	// The window may know more names of the app than its process does.
	for _, w := range d.desk.Windows() {
		if w.PID == pid && isSystemPrompt(w.names()...) {
			no := bad("not-supported", "That is a system security prompt. Only you can answer it.")
			return &no
		}
	}
	d.lastPID = pid
	d.arm(pid)
	return nil
}

// withTarget looks the target up and does something with it, once. While a window is being drawn anew the
// looking up is tried again, but never the doing: a control may go away because it was pressed.
func (d *doing) withTarget(do func(found) Receipt) Receipt {
	f, no := d.resolve(d.a.obj("target"))
	for i := 0; i < 2 && no != nil && no.reason == "target-gone" && d.trying["find-again"] && !d.halted(); i++ {
		sleepMs(60)
		f, no = d.resolve(d.a.obj("target"))
	}
	if no != nil {
		return *no
	}
	if no := d.begin(f.pid); no != nil {
		return *no
	}
	return do(f)
}

// app is the window an action without a target is for: the app it names, or the one Bungee looked at
// last. A named app that is gone gets nothing; the keys are not sent to some other app instead.
func (d *doing) app() (Window, *Receipt) {
	gone := bad("target-gone", "That app is not running any more.")
	if id := d.a.str("appId"); id != "" {
		w, ok := d.chosenWindow(Params{"appId": id})
		if !ok {
			return Window{}, &gone
		}
		return w, d.begin(w.PID)
	}
	front, ok := d.frontWindow()
	if d.lastPID != 0 && (!ok || front.PID != d.lastPID) {
		for _, w := range d.desk.Windows() {
			if w.PID == d.lastPID && !w.Popup {
				return w, d.begin(w.PID)
			}
		}
		return Window{}, &gone
	}
	if !ok {
		none := bad("target-gone", "No app is in front.")
		return Window{}, &none
	}
	return front, d.begin(front.PID)
}

func (d *doing) inFront(pid int) bool { return d.desk.ProcessOf(d.desk.Foreground()) == pid }

// bring puts an app in front. False when Windows did not allow it: then nothing may be typed or clicked.
func (d *doing) bring(pid int, win Handle) bool {
	there := func() bool { return d.inFront(pid) || (win != 0 && d.desk.Foreground() == win) }
	if there() {
		return true
	}
	if d.halted() {
		return false
	}
	if w, ok := d.window(win); !ok || w.PID != pid {
		win = 0
		for _, w := range d.desk.Windows() {
			if w.PID == pid && !w.Popup {
				win = w.ID
				break
			}
		}
	}
	if win == 0 || !d.desk.Activate(win) {
		return false
	}
	for end := nowMs() + 600; nowMs() < end; sleepMs(20) {
		if there() {
			return true
		}
	}
	return there()
}

var notInFront = bad("driver-error", "The app did not come to the front, so nothing was sent to it.")

func (d *doing) run() Receipt {
	switch kind := d.a.str("kind"); kind {
	case "press":
		return d.withTarget(func(f found) Receipt { return d.press(f, 1) })
	case "click":
		return d.click()
	case "focus":
		return d.withTarget(d.focus)
	case "setValue":
		return d.withTarget(func(f found) Receipt { return d.setValue(f, breaks(d.a.str("value"))) })
	case "type":
		return d.typing(breaks(d.a.str("text")))
	case "key":
		return d.key()
	case "scroll":
		return d.scroll()
	case "setChecked":
		return d.withTarget(func(f found) Receipt { return d.setChecked(f, d.a.flag("checked", true)) })
	case "select":
		return d.withTarget(func(f found) Receipt { return d.selectOption(f, strings.TrimSpace(d.a.str("option"))) })
	case "drag":
		return d.drag()
	case "openApp":
		return d.openApp(d.a.str("name"))
	case "openPath":
		return d.openPath(d.a.str("path"))
	case "openUrl":
		return d.openURL(d.a.str("url"), d.a.str("appId"))
	case "activateApp", "quitApp":
		return d.wholeApp(kind == "quitApp")
	case "closeWindow", "moveWindow", "restoreWindow":
		return d.windowAction(kind)
	case "setClipboard":
		if d.desk.SetClipboard(d.a.str("text")) != nil {
			return bad("driver-error", "The clipboard did not accept the text.")
		}
		return good(viaSystem)
	default:
		return bad("not-supported", "Unknown action "+clip(kind, 40)+".")
	}
}

// ---------------------------------------------------------------------------
// Pressing

// pressed turns an app's answer to a press into a receipt. Only a plain "that is not done here" leads to
// another way of pressing. No answer in time counts as pressed: an app that puts up a dialog does not answer
// until the dialog is gone. So does a control that is gone now: many go because they were pressed.
func pressed(err error) (Receipt, bool) {
	switch err {
	case errGone:
		return good(viaControl).saying("The control went away as it was pressed."), true
	case errUnsure:
		return bad("driver-error", "The app answered with an error. It may have been pressed all the same: look before pressing it again."), true
	}
	return told(err)
}

// told is the same for what can be asked for again without harm.
func told(err error) (Receipt, bool) {
	switch err {
	case nil, errSlow:
		return good(viaControl), true
	case errGone:
		return bad("target-gone", "That element is no longer on the screen."), true
	case errGreyed:
		return greyed, true
	case errSecret:
		return secretField, true
	}
	return Receipt{}, false
}

// ways is how a control is pressed without the pointer, the most fitting way first. A row or a tab is
// chosen, as one click does; opening what a row stands for takes two.
func ways(f found, count int) []func() error {
	n, can := f.node, f.info.Can
	var out []func() error
	add := func(c Can, do func() error) {
		if can.Has(c) {
			out = append(out, do)
		}
	}
	toggleOpen := func() error {
		if f.info.Expand == Expanded {
			return n.Collapse()
		}
		return n.Expand()
	}
	if count == 2 {
		// Two clicks open what a row stands for. On anything else they are two clicks, and only the pointer has those.
		if slices.Contains([]string{"listitem", "row", "cell"}, f.role) {
			add(CanInvoke, n.Invoke)
		}
		return out
	}
	switch f.role {
	case "listitem", "row", "cell":
		add(CanSelect, n.Select)
		add(CanToggle, n.Toggle)
		if !can.Has(CanSelect) {
			add(CanInvoke, n.Invoke)
		}
		add(CanExpand, toggleOpen)
	case "tab", "radio":
		add(CanSelect, n.Select)
		add(CanInvoke, n.Invoke)
	case "checkbox", "switch":
		add(CanToggle, n.Toggle)
		add(CanInvoke, n.Invoke)
	case "popup", "combobox":
		add(CanExpand, toggleOpen)
		add(CanInvoke, n.Invoke)
	case "menuitem":
		if f.info.Expand != Unknown && f.info.Expand != NothingToOpen {
			add(CanExpand, toggleOpen)
		}
		add(CanInvoke, n.Invoke)
		add(CanToggle, n.Toggle)
		add(CanSelect, n.Select)
	default:
		add(CanInvoke, n.Invoke)
		add(CanToggle, n.Toggle)
		add(CanSelect, n.Select)
		if f.info.Expand != NothingToOpen {
			add(CanExpand, toggleOpen)
		}
	}
	return out
}

func (d *doing) press(f found, count int) Receipt {
	if !f.info.Enabled {
		return greyed
	}
	if isField(f.role) && !d.drive {
		return d.focus(f)
	}
	if !isField(f.role) {
		for _, way := range ways(f, count) {
			if d.halted() {
				return d.ended()
			}
			if r, over := pressed(way()); over {
				return r
			}
		}
	}
	return d.pointerPress(f, false, count)
}

// focus gives a control the keyboard, inside an app that has it already. Asking for it in an app that is
// not in front would bring that app up over what the person is doing.
func (d *doing) focus(f found) Receipt {
	if !d.inFront(f.pid) {
		if !d.drive {
			return bad("background-not-possible", "This can only get the cursor while its app is in front. Text can still be put into a field directly.")
		}
		if !d.bring(f.pid, f.win) {
			return notInFront
		}
	}
	if r, over := told(f.node.Focus()); over {
		return r
	}
	return bad("not-supported", "This element cannot take focus.")
}

// resting is the middle of a control once it has stopped moving: a panel sliding into place, a list
// settling after a scroll. Its place is read until two readings a moment apart agree, for at most 0.6 s.
func (d *doing) resting(n Node) (Rect, bool) {
	i, ok := n.Fresh()
	if !ok || i.Rect.Empty() {
		return Rect{}, false
	}
	for end := nowMs() + 600; d.trying["still-first"] && nowMs() < end; {
		sleepMs(60)
		next, ok := n.Fresh()
		if !ok || next.Rect.Empty() {
			return Rect{}, false
		}
		a, b := i.Rect.Middle(), next.Rect.Middle()
		i = next
		if math.Abs(a.X-b.X) <= 1 && math.Abs(a.Y-b.Y) <= 1 {
			break
		}
	}
	return i.Rect, true
}

// belongs refuses a place where a click would reach Bungee itself or an app the action is not for.
func (d *doing) belongs(p Pt, pid int) *Receipt {
	if d.halted() {
		no := d.ended()
		return &no
	}
	owner, ok := d.desk.OwnerAt(p)
	no := bad("target-changed", "Another app's window is over that point.")
	switch {
	case !ok:
		no = bad("target-changed", "Bungee could not tell which app is at that point.")
	case d.own.has(owner):
		no = ownInTheWay
	case owner == pid:
		return nil
	}
	return &no
}

func (d *doing) pointerPress(f found, right bool, count int) Receipt {
	if _, ok := d.resting(f.node); !ok {
		return noPlace
	}
	if l := d.desk.Limits(); l.NoPointer {
		return l.refuse()
	}
	if !d.drive {
		return bad("background-not-possible", "This control needs the real pointer.")
	}
	if !d.bring(f.pid, f.win) {
		return notInFront
	}
	// The window may have moved on its way to the front, or drawn something else in that place.
	i, ok := f.node.Fresh()
	if !ok || i.Rect.Empty() {
		return noPlace
	}
	if i.Type != f.info.Type || i.Name != f.info.Name {
		return bad("target-changed", "It changed while its app came to the front.")
	}
	return d.clickAt(i.Rect.Middle(), f.pid, right, count)
}

func (d *doing) clickAt(p Pt, pid int, right bool, count int) Receipt {
	if no := d.belongs(p, pid); no != nil {
		return *no
	}
	if d.halted() {
		return d.ended()
	}
	down, up := LeftDown, LeftUp
	if right {
		down, up = RightDown, RightUp
	}
	d.desk.Point([]Mouse{{Kind: MouseMove, At: p}})
	sleepMs(15)
	for range min(2, max(1, count)) {
		// Before each one: the first click may have brought up a window of another app under the pointer.
		if no := d.belongs(p, pid); no != nil {
			return *no
		}
		d.held.Store(int32(up))
		sent := d.desk.Point([]Mouse{{Kind: down, At: p}})
		sleepMs(20)
		d.desk.Point([]Mouse{{Kind: up, At: p}})
		d.held.Store(0)
		if !sent {
			return bad("driver-error", "The system did not take the click.")
		}
		sleepMs(30)
	}
	return good(viaScreen)
}

func (d *doing) click() Receipt {
	right := d.a.str("button") == "right"
	count := int(d.a.num("count", 1))
	if d.a.obj("target") != nil {
		return d.withTarget(func(f found) Receipt {
			if !right {
				return d.press(f, count)
			}
			return d.pointerPress(f, true, count)
		})
	}
	at := d.a.obj("point")
	if at == nil || !at.has("x") || !at.has("y") {
		return bad("not-supported", "A click needs a target or a point.")
	}
	if l := d.desk.Limits(); l.NoPointer {
		return l.refuse()
	}
	p := d.space.Pixel(Pt{at.num("x", 0), at.num("y", 0)})
	if d.ownAt(p) {
		return ownInTheWay
	}
	w, no := d.app()
	if no != nil {
		return *no
	}
	if d.drive {
		if !d.bring(w.PID, w.ID) {
			return notInFront
		}
		return d.clickAt(p, w.PID, right, count)
	}
	if no := d.belongs(p, w.PID); no != nil {
		return *no
	}
	if n := d.desk.NodeAt(p); n != nil && count == 1 && !right {
		defer n.Release()
		i := n.Info()
		if role := roleIn(i, w.Class); i.PID == w.PID && i.Enabled && !isField(role) {
			for _, way := range ways(found{n, i, w.PID, w.ID, role}, 1) {
				if d.halted() {
					return d.ended()
				}
				if r, over := pressed(way()); over {
					return r
				}
			}
		}
	}
	return bad("background-not-possible", "Clicking at a point needs the real pointer.")
}

func (d *doing) setChecked(f found, want bool) Receipt {
	if !f.info.Enabled {
		return greyed
	}
	if f.role == "radio" && f.info.Can.Has(CanSelect) {
		if f.info.Selected == 1 && want {
			return good(viaControl)
		}
		if !want {
			return bad("not-supported", "One of these is always chosen. Choose another one instead.")
		}
		if r, over := told(f.node.Select()); over {
			return r
		}
	}
	goal := 0
	if want {
		goal = 1
	}
	if f.info.Toggle == goal {
		return good(viaControl)
	}
	if f.info.Toggle == Unknown {
		return bad("not-supported", "Bungee can't see whether this is on or off, so it left it alone.")
	}
	if !f.info.Can.Has(CanToggle) {
		return d.pointerPress(f, false, 1)
	}
	// A box with a middle state may need two presses to get there. Each one is read back before the next.
	now := f.info.Toggle
	for range 2 {
		if d.halted() {
			return d.ended()
		}
		err := f.node.Toggle()
		r, over := pressed(err)
		if !over {
			return bad("not-supported", "This switch cannot be pressed through accessibility.")
		}
		if !r.ok || err == errSlow {
			return r
		}
		was := now
		for end := nowMs() + 300; now == was && nowMs() < end; sleepMs(15) {
			i, ok := f.node.Fresh()
			if !ok {
				return good(viaControl)
			}
			now = i.Toggle
		}
		if now == goal || now == was {
			return good(viaControl)
		}
	}
	return good(viaControl)
}

// ---------------------------------------------------------------------------
// Text and keys

// blocked is why nothing may be typed now. On Windows only the control that has the keyboard can say
// that it is a password field, so when that can't be read, nothing is typed.
func (d *doing) blocked() *Receipt {
	secret, sure := d.secretFocus()
	if !sure {
		no := bad("secure-field", "Bungee could not tell what has the keyboard, and it could be a password field. It did not type.")
		return &no
	}
	if secret {
		no := bad("secure-field", "A password field has the keyboard. Bungee will not type now.")
		return &no
	}
	return nil
}

// write sends text. A Tab, a Return or the app itself can move on to a password field half way, so what has
// the keyboard is looked at again before every batch, and a batch ends with a key that may move it.
func (d *doing) write(pid int, groups [][]Key) Receipt { return d.send(pid, groups, true) }

// handsOff waits until the person holds none of Ctrl, Alt, Shift and the Windows key. Windows adds a key
// that is held to whatever Bungee sends: with Alt down to talk, a letter would be a menu command.
func (d *doing) handsOff() *Receipt {
	for end := nowMs() + 2000; ; sleepMs(20) {
		held := false
		for _, vk := range []uint16{vkControl, vkMenu, vkShift, vkLWin, vkRWin} {
			held = held || d.desk.Held(vk)
		}
		if !held {
			return nil
		}
		if d.halted() {
			no := d.ended()
			return &no
		}
		if nowMs() > end {
			no := bad("paused", "The person is holding Ctrl, Alt, Shift or the Windows key, which would change what Bungee types.")
			return &no
		}
	}
}

// taken is why keys sent now would not reach the app in front: something else took the whole keyboard. A menu
// of the app itself does that too, and keys are meant for it.
func (d *doing) taken(pid int) *Receipt {
	for end := nowMs() + 400; d.desk.Taken(); sleepMs(40) {
		for _, w := range d.desk.Windows() {
			if w.Popup && w.PID == pid {
				return nil
			}
		}
		if d.halted() {
			no := d.ended()
			return &no
		}
		if nowMs() > end {
			no := bad("driver-error", "Something else has the keyboard, such as a menu or a question of the desktop itself. Bungee did not type into it.")
			return &no
		}
	}
	return nil
}

// send sends keys group by group and looks before each batch that they still reach the app they are for.
func (d *doing) send(pid int, groups [][]Key, text bool) Receipt {
	via := viaApp
	if d.drive {
		via = viaScreen
	}
	const most = 16
	for len(groups) > 0 {
		if no := d.handsOff(); no != nil {
			return *no
		}
		if d.halted() {
			return d.ended()
		}
		if d.desk.Locked() {
			return bad("screen-locked", "The screen was locked on the way.")
		}
		if !d.inFront(pid) {
			return bad("driver-error", "Another app came to the front on the way, so Bungee stopped typing. Look at what was typed before going on.")
		}
		if no := d.taken(pid); no != nil {
			return *no
		}
		// `real-keys`: one key at a time, as a hand does. Short text only. Letters that may not be on the
		// keyboard take longer, and a stop is heard between batches only.
		n := 1
		for work := 0; (!d.trying["real-keys"] || len(groups) > 200) && n < min(most, len(groups)); n++ {
			if g := groups[n]; len(g) > 0 && g[0].Char > 0x7f {
				work += 4
			}
			if work += 1; work >= most {
				break
			}
		}
		if text {
			if no := d.blocked(); no != nil {
				no.detail += " What was typed before that is still there."
				return *no
			}
		}
		// Where the app can't say whether the field hides its text, the first character has to show it.
		var blank *Info
		if text && groups[0][0].VK != vkTab && groups[0][0].VK != vkReturn {
			if i, ok := d.focusNow(); ok && i.MayHide {
				blank, n = &i, 1
			}
		}
		var batch []Key
		moves := uint16(0)
		for i, g := range groups[:n] {
			batch = append(batch, g...)
			if text && (g[0].VK == vkTab || g[0].VK == vkReturn) {
				moves, n = g[0].VK, i+1
				break
			}
		}
		more := len(groups) > n
		var before Info
		if moves != 0 && more {
			before, _ = d.focusNow()
		}
		if !d.desk.Keys(batch) {
			d.desk.LetGo()
			return bad("driver-error", "The system did not take the keys.")
		}
		groups = groups[n:]
		if blank != nil {
			if no := d.showed(*blank, press(vkBack)); no != nil {
				return *no
			}
		}
		if moves != 0 && more {
			if no := d.movedOn(before, moves); no != nil {
				return *no
			}
		}
		sleepMs(4)
	}
	return good(via)
}

// showed looks at a field that was empty after something was put into it. If the field hides it, it is taken
// back and nothing more is typed.
func (d *doing) showed(blank Info, back []Key) *Receipt {
	for end := nowMs() + 300; nowMs() < end; sleepMs(15) {
		now, ok := d.focusNow()
		if !ok || !sameControl(blank, now) {
			// The keyboard has moved on. The next look before typing decides.
			return nil
		}
		if now.Password {
			d.desk.Keys(back)
			no := secretField
			return &no
		}
		if !now.MayHide {
			return nil
		}
	}
	return nil
}

func (d *doing) focusNow() (Info, bool) {
	n := d.desk.Focused()
	if n == nil {
		return Info{}, false
	}
	defer n.Release()
	return n.Info(), true
}

func sameControl(a, b Info) bool {
	return a.PID == b.PID && a.Window == b.Window && a.Type == b.Type && a.Name == b.Name && a.ID == b.ID && a.Rect == b.Rect
}

// movedOn waits for the keyboard to go where a Tab or a Return sends it, and to stay there. The app takes the
// key in its own time, and what is typed meanwhile lands wherever it goes: that may be a password field.
func (d *doing) movedOn(from Info, key uint16) *Receipt {
	role := roleOf(from)
	long := role == "textarea" || from.Can.Has(CanText) && from.Type == ctDocument
	wait := 600.0
	if key == vkReturn {
		// In a long text it is a line break. In a field it may send the form or, in some, break the line as well.
		if long {
			sleepMs(60)
			return nil
		}
		wait = 350
	}
	for end := nowMs() + wait; nowMs() < end && !d.halted(); sleepMs(20) {
		now, ok := d.focusNow()
		if !ok || sameControl(from, now) {
			continue
		}
		for range 10 {
			sleepMs(60)
			next, ok := d.focusNow()
			if ok && sameControl(now, next) {
				return nil
			}
			now = next
		}
		break
	}
	if d.halted() {
		no := d.ended()
		return &no
	}
	if key == vkReturn || long {
		return nil
	}
	no := bad("driver-error", "After the Tab the cursor stayed where it was, so the rest was not typed. Fill the fields one by one.")
	return &no
}

// ready brings an app to where keys sent now reach it, and one field of it when there is one.
func (d *doing) ready(pid int, win Handle, field Node) *Receipt {
	if l := d.desk.Limits(); l.NoKeys {
		no := l.refuse()
		return &no
	}
	if !d.inFront(pid) {
		if !d.drive {
			no := bad("background-not-possible", "This app takes keys only while it is in front.")
			return &no
		}
		if !d.bring(pid, win) {
			return &notInFront
		}
	}
	if field != nil {
		if d.halted() {
			no := d.ended()
			return &no
		}
		_ = field.Focus()
		has := false
		for end := nowMs() + 400; !has && nowMs() < end; sleepMs(20) {
			i, ok := field.Fresh()
			has = ok && i.Focused
		}
		if !has {
			no := bad("not-supported", "The field did not take the cursor, so nothing was typed.")
			return &no
		}
	}
	return d.blocked()
}

func valueOf(n Node) (string, bool) {
	s, ok := n.Value()
	return breaks(s), ok
}

// changed waits briefly for a field to read differently. Apps update what they tell a little after the change.
func changed(n Node, before string) bool {
	for end := nowMs() + 300; nowMs() < end; sleepMs(15) {
		if now, ok := valueOf(n); ok && now != before {
			return true
		}
	}
	return false
}

// put sets a whole value and looks whether the field took it. Asked is not done.
func put(n Node, i Info, value string) (Receipt, bool) {
	if !i.Can.Has(CanValue) || i.ReadOnly {
		return Receipt{}, false
	}
	before, readable := valueOf(n)
	switch err := n.SetValue(value); err {
	case errUnsure:
		if readable && before != value && changed(n, before) {
			return good(viaControl), true
		}
		return Receipt{}, false
	case nil, errSlow:
		if readable && before != value && !changed(n, before) {
			return Receipt{}, false
		}
		return good(viaControl), true
	default:
		return told(err)
	}
}

func (d *doing) setValue(f found, value string) Receipt {
	if f.role == "securefield" {
		return secretField
	}
	if !f.info.Enabled {
		return greyed
	}
	if f.role == "slider" || f.role == "stepper" {
		return d.setRange(f, value)
	}
	if f.info.ReadOnly {
		return bad("not-supported", "This field can only be read.")
	}
	// The cursor first, as a click would, so a key pressed next (Enter in an address bar) reaches this field.
	if d.inFront(f.pid) {
		_ = f.node.Focus()
	}
	if r, over := put(f.node, f.info, value); over {
		return r
	}
	if no := d.ready(f.pid, f.win, f.node); no != nil {
		return *no
	}
	all, _ := parseKeys("ctrl+a")
	keys := [][]Key{chord(all)}
	if value == "" {
		keys = append(keys, press(keyCodes["delete"]))
	}
	return d.write(f.pid, append(keys, lettersOf(value)...))
}

func (d *doing) typing(text string) Receipt {
	if d.a.obj("target") != nil {
		return d.withTarget(func(f found) Receipt {
			if f.role == "securefield" {
				return secretField
			}
			if !f.info.Enabled {
				return greyed
			}
			if f.info.ReadOnly && isField(f.role) {
				return bad("not-supported", "This field can only be read.")
			}
			return d.typeInto(f, text)
		})
	}
	w, no := d.app()
	if no != nil {
		return *no
	}
	// Without a field named, the text is for whatever has the cursor, and only the app in front has one.
	if no := d.ready(w.PID, w.ID, nil); no != nil {
		return *no
	}
	return d.write(w.PID, lettersOf(text))
}

func (d *doing) typeInto(f found, text string) Receipt {
	n := f.node
	before, readable := valueOf(n)
	// A native edit box takes text at its caret as if it were typed, wherever its app is.
	if readable && !d.halted() {
		a, b, known := n.Caret()
		switch err := n.ReplaceSelection(text); {
		case err == errSlow:
			return good(viaControl)
		case err == nil && ((known && splice(before, a, b, text) == before) || changed(n, before)):
			return good(viaControl)
		}
	}
	// In the background, the whole value with the selection replaced. In Drive mode real keys come next
	// instead, so the app's own undo knows about the typing. A line break or a Tab goes by key, except into
	// a text of many lines: in a field with one line it does something of its own.
	if !d.drive && readable && (f.role == "textarea" || !strings.ContainsAny(text, "\n\t")) {
		start, end, known := n.Caret()
		if !known && before == "" {
			known = true
		}
		if known {
			if r, over := put(n, f.info, splice(before, start, end, text)); over {
				return r
			}
		}
	}
	if no := d.ready(f.pid, f.win, n); no != nil {
		return *no
	}
	return d.write(f.pid, lettersOf(text))
}

func (d *doing) key() Receipt {
	raw := strings.ToLower(strings.TrimSpace(d.a.str("combo")))
	limits := d.desk.Limits()
	if vk, ok := mediaKeys[raw]; ok {
		if limits.NoKeys {
			return limits.refuse()
		}
		if d.desk.Keys(press(vk)) {
			return good(viaScreen)
		}
		return bad("not-supported", "That key could not be pressed.")
	}
	c, ok := parseKeys(raw)
	if !ok {
		return bad("not-supported", "Unknown key \""+clip(d.a.str("combo"), 40)+"\".")
	}
	if slices.Contains(d.rules().forbidden, c.Canonical) {
		return bad("not-supported", "Bungee never sends that key combination.")
	}
	if d.rules().takes(c) {
		return bad("not-supported", "That shortcut goes to the system and not to the app. Open or switch to an app by its name instead.")
	}
	w, no := d.app()
	if no != nil {
		return *no
	}
	if (!d.inFront(w.PID) && !d.drive) || limits.NoKeys {
		// Keys that only move the page have another way there.
		if m, ok := pageKeys[c.Canonical]; ok {
			if r := d.scrollWindow(w, true, m.sign, m.amount, m.toEnd); r != nil {
				return *r
			}
		}
		if limits.NoKeys {
			return limits.refuse()
		}
		return bad("background-not-possible", "This app takes keys only while it is in front.")
	}
	if !d.bring(w.PID, w.ID) {
		return notInFront
	}
	if leavesField(c) {
		return d.send(w.PID, [][]Key{chord(c)}, false)
	}
	if no := d.blocked(); no != nil {
		return *no
	}
	blank, _ := d.focusNow()
	r := d.send(w.PID, [][]Key{chord(c)}, false)
	if r.ok && blank.MayHide && fillsField(c) {
		all, _ := parseKeys("ctrl+a")
		if no := d.showed(blank, append(chord(all), press(vkBack)...)); no != nil {
			return *no
		}
	}
	return r
}

// fillsField is a key that puts something into a field: a character, or what is on the clipboard.
func fillsField(c Combo) bool {
	return slices.Contains([]string{"ctrl+v", "ctrl+shift+v", "shift+insert", "space"}, c.Canonical) || len([]rune(strings.TrimPrefix(c.Canonical, "shift+"))) == 1
}

// ---------------------------------------------------------------------------
// Scrolling

// scrollStep is where a page goes: `amount` times 15 % of what shows at once.
func scrollStep(at, view, sign float64, amount int, toEnd bool) float64 {
	if toEnd {
		if sign > 0 {
			return 100
		}
		return 0
	}
	hidden := max(1, 100-view)
	return min(100, max(0, fin(at+sign*0.15*float64(amount)*view/hidden*100)))
}

func moveScroll(n Node, down bool, sign float64, amount int, toEnd bool) bool {
	s, ok := n.Scroll()
	if !ok || (down && !s.CanV) || (!down && !s.CanH) {
		return false
	}
	var err error
	if down {
		err = n.ScrollTo(-1, scrollStep(s.V, s.ViewV, sign, amount, toEnd))
	} else {
		err = n.ScrollTo(scrollStep(s.H, s.ViewH, sign, amount, toEnd), -1)
	}
	// Not sure counts as moved: trying the box around it as well could move the page twice.
	return err == nil || err == errSlow || err == errUnsure
}

// scrollAround moves the nearest box around a control that can move that way.
func scrollAround(n Node, down bool, sign float64, amount int, toEnd bool) bool {
	if moveScroll(n, down, sign, amount, toEnd) {
		return true
	}
	at := n.Parent()
	for range 14 {
		if at == nil {
			return false
		}
		if moveScroll(at, down, sign, amount, toEnd) {
			at.Release()
			return true
		}
		up := at.Parent()
		at.Release()
		at = up
	}
	if at != nil {
		at.Release()
	}
	return false
}

// scrollWindow moves what has the cursor, or else the biggest part of the window that can move. Nil when nothing can.
func (d *doing) scrollWindow(w Window, down bool, sign float64, amount int, toEnd bool) *Receipt {
	ok := good(viaControl)
	if d.inFront(w.PID) {
		if n := d.desk.Focused(); n != nil {
			moved := n.Info().PID == w.PID && scrollAround(n, down, sign, amount, toEnd)
			n.Release()
			if moved {
				return &ok
			}
		}
	}
	root := d.desk.Root(w.ID)
	if root == nil {
		return nil
	}
	var best Node
	size := 0.0
	queue := []Node{root}
	for seen := 0; len(queue) > 0 && seen < 600; seen++ {
		n := queue[0]
		queue = queue[1:]
		i := n.Info()
		if i.Can.Has(CanScroll) && ((down && i.ScrollsV) || (!down && i.ScrollsH)) && !i.Offscreen {
			if in := i.Rect.Cut(w.Rect); in.W*in.H > size {
				if best != nil {
					best.Release()
				}
				best, size = n, in.W*in.H
				continue
			}
		}
		if role := roleOf(i); !slices.Contains(leafRoles, role) && !i.Offscreen {
			queue = append(queue, n.Children()...)
		}
		n.Release()
	}
	for _, n := range queue {
		n.Release()
	}
	if best == nil {
		return nil
	}
	defer best.Release()
	if !moveScroll(best, down, sign, amount, toEnd) {
		return nil
	}
	return &ok
}

func (d *doing) scroll() Receipt {
	dir := d.a.str("direction")
	amount := int(min(20, max(1, d.a.num("amount", 3))))
	down := dir != "left" && dir != "right"
	sign := 1.0
	if dir == "up" || dir == "left" {
		sign = -1
	}
	wheel := func(p Pt, pid int, win Handle) Receipt {
		if l := d.desk.Limits(); l.NoPointer {
			return l.refuse()
		}
		if !d.bring(pid, win) {
			return notInFront
		}
		if no := d.belongs(p, pid); no != nil {
			return *no
		}
		m := Mouse{Kind: WheelV, At: p, Lines: int(-sign) * amount}
		if !down {
			m = Mouse{Kind: WheelH, At: p, Lines: int(sign) * amount}
		}
		d.desk.Point([]Mouse{{Kind: MouseMove, At: p}})
		sleepMs(15)
		if no := d.belongs(p, pid); no != nil {
			return *no
		}
		if !d.desk.Point([]Mouse{m}) {
			return bad("driver-error", "The system did not take the scroll.")
		}
		return good(viaScreen)
	}
	if d.a.obj("target") != nil {
		return d.withTarget(func(f found) Receipt {
			if scrollAround(f.node, down, sign, amount, false) {
				return good(viaControl)
			}
			if !d.drive {
				return bad("background-not-possible", "Scrolling here needs the real pointer.")
			}
			r, ok := d.resting(f.node)
			if !ok {
				return noPlace
			}
			return wheel(r.Middle(), f.pid, f.win)
		})
	}
	w, no := d.app()
	if no != nil {
		return *no
	}
	if r := d.scrollWindow(w, down, sign, amount, false); r != nil {
		return *r
	}
	if !d.drive {
		return bad("background-not-possible", "This window has nothing further to scroll to that Bungee can reach from the background.")
	}
	// Over the app's own window, never wherever the pointer happens to be.
	return wheel(w.Rect.Middle(), w.PID, w.ID)
}

// setRange puts a slider or stepper at a number: the value itself, then, in Drive mode, a click at that
// place along the bar. Each way is read back before it counts.
func (d *doing) setRange(f found, text string) Receipt {
	want, err := strconv.ParseFloat(strings.TrimSpace(text), 64)
	if err != nil || math.IsNaN(want) || math.IsInf(want, 0) {
		return bad("not-supported", "A slider takes a number.")
	}
	_, lo, hi, ok := f.node.Range()
	if !ok {
		if r, over := put(f.node, f.info, strings.TrimSpace(text)); over {
			return r
		}
		return bad("not-supported", "This control does not say what values it takes.")
	}
	if hi > lo {
		want = min(hi, max(lo, want))
	}
	near := max(0.5, math.Abs(hi-lo)*0.015)
	landed := func() bool {
		for end := nowMs() + 250; nowMs() < end; sleepMs(20) {
			if now, _, _, ok := f.node.Range(); ok && math.Abs(now-want) <= near {
				return true
			}
		}
		return false
	}
	if landed() {
		return good(viaControl)
	}
	if _ = f.node.SetRange(want); landed() {
		return good(viaControl)
	}
	r, placed := d.resting(f.node)
	if d.drive && placed && hi > lo {
		part := (want - lo) / (hi - lo)
		p := Pt{r.X + 1 + part*(r.W-2), r.Middle().Y}
		if r.H > r.W*2 {
			p = Pt{r.Middle().X, r.Bottom() - 1 - part*(r.H-2)}
		}
		if !d.bring(f.pid, f.win) {
			return notInFront
		}
		if c := d.clickAt(p, f.pid, false, 1); !c.ok {
			return c
		}
		if landed() {
			return good(viaScreen)
		}
	}
	return bad("not-supported", "The control did not go to that value.")
}

// ---------------------------------------------------------------------------
// Choosing and dragging

// optionIn looks for an option by its name, a few levels down. Everything else it looked at is let go of.
func optionIn(n Node, want string, depth int) Node {
	if depth > 5 {
		return nil
	}
	var hit Node
	for _, c := range n.Children() {
		if hit != nil {
			c.Release()
			continue
		}
		i := c.Info()
		role := roleOf(i)
		if !i.Password && slices.Contains([]string{"listitem", "menuitem", "row", "cell", "tab", "radio", "button"}, role) && same(firstOf(i.Name, innerText(c, 1)), want) {
			hit = c
			continue
		}
		hit = optionIn(c, want, depth+1)
		c.Release()
	}
	return hit
}

func (d *doing) selectOption(f found, option string) Receipt {
	if !f.info.Enabled {
		return greyed
	}
	drops := f.role == "popup" || f.role == "combobox"
	if drops {
		if now, ok := valueOf(f.node); ok && same(now, option) {
			return good(viaControl)
		}
	}
	look := func() Node {
		if n := optionIn(f.node, option, 0); n != nil {
			return n
		}
		if !drops {
			return nil
		}
		w, ok := d.window(f.win)
		if !ok {
			return nil
		}
		for _, l := range d.openLists(w) {
			if root := d.desk.Root(l.ID); root != nil {
				n := optionIn(root, option, 0)
				root.Release()
				if n != nil {
					return n
				}
			}
		}
		return nil
	}
	item, opened := look(), false
	if item == nil && drops {
		if f.info.Can.Has(CanExpand) {
			if r, over := told(f.node.Expand()); over && !r.ok {
				return r
			}
		} else if r := d.press(f, 1); !r.ok {
			return r
		}
		opened = true
		for end := nowMs() + 1000; item == nil && nowMs() < end && !d.halted(); sleepMs(40) {
			item = look()
		}
	}
	shut := func() {
		if i, ok := f.node.Fresh(); opened && ok && i.Expand == Expanded {
			_ = f.node.Collapse()
		}
	}
	if item == nil {
		if d.halted() {
			shut()
			return d.ended()
		}
		shut()
		if f.role == "combobox" {
			if r, over := put(f.node, f.info, option); over && r.ok {
				return r
			}
		}
		return bad("target-changed", "There is no option called \""+clip(option, 60)+"\".")
	}
	defer item.Release()
	i := item.Info()
	if !i.Enabled {
		shut()
		return greyed
	}
	g := found{item, i, f.pid, f.win, roleOf(i)}
	for _, way := range ways(g, 1) {
		if d.halted() {
			shut()
			return d.ended()
		}
		if r, over := pressed(way()); over {
			// A list that stays open hides the page from the next look.
			shut()
			return r
		}
	}
	if d.drive {
		return d.pointerPress(g, false, 1)
	}
	shut()
	return bad("not-supported", "The option could not be chosen.")
}

func (d *doing) drag() Receipt {
	if l := d.desk.Limits(); l.NoPointer {
		return l.refuse()
	}
	if !d.drive {
		return bad("background-not-possible", "A drag needs the real pointer.")
	}
	end, no := d.resolve(d.a.obj("onto"))
	if no != nil {
		if no.reason == "target-gone" {
			return bad("target-gone", "The place to drop it is no longer on the screen.")
		}
		return *no
	}
	return d.withTarget(func(f found) Receipt {
		if end.pid != f.pid {
			return bad("not-supported", "Both ends of a drag must be in the same app.")
		}
		if !d.bring(f.pid, f.win) {
			return notInFront
		}
		a, ok := d.resting(f.node)
		b, there := d.resting(end.node)
		if !ok || !there {
			return bad("target-gone", "One end of the drag has no place on the screen.")
		}
		// An edge is a place between two things: just inside the target, on that side.
		from, to := a.Middle(), b.Middle()
		k := d.space.of(b).Scale
		inX, inY := min(4*k, b.W/5), min(4*k, b.H/5)
		switch d.a.str("edge") {
		case "top":
			to.Y = b.Y + inY
		case "bottom":
			to.Y = b.Bottom() - inY
		case "left":
			to.X = b.X + inX
		case "right":
			to.X = b.Right() - inX
		}
		// Nothing is picked up or dropped where another app's window lies on top.
		for _, p := range []Pt{from, to} {
			if no := d.belongs(p, f.pid); no != nil {
				return *no
			}
		}
		if !d.carry(from, to, f.pid) {
			return bad("driver-error", "The drag was stopped on the way. What was being carried may have been let go where the pointer was: look before doing anything else.")
		}
		return good(viaScreen)
	})
}

// carry takes something from one point to another with the left button held: down, a wait so that no app
// takes it for a click, the way there in small steps, a pause over the place, and up.
func (d *doing) carry(a, b Pt, pid int) bool {
	// Stopped or not, no button stays down.
	defer d.drop()
	d.desk.Point([]Mouse{{Kind: MouseMove, At: a}})
	sleepMs(40)
	if d.halted() {
		return false
	}
	d.held.Store(int32(LeftUp) | dragging)
	d.desk.Point([]Mouse{{Kind: LeftDown, At: a}})
	sleepMs(140)
	steps := min(40, max(12, int(math.Hypot(b.X-a.X, b.Y-a.Y)/12)))
	for i := 1; i <= steps; i++ {
		if d.halted() {
			return false
		}
		// Slow at both ends, as a hand is.
		t := float64(i) / float64(steps)
		k := t * t * (3 - 2*t)
		d.desk.Point([]Mouse{{Kind: MouseMove, At: Pt{a.X + (b.X-a.X)*k, a.Y + (b.Y-a.Y)*k}}})
		sleepMs(12)
	}
	// An app decides where a drop goes from the last moves over the place.
	for i := range 3 {
		if d.halted() {
			return false
		}
		d.desk.Point([]Mouse{{Kind: MouseMove, At: Pt{b.X, b.Y + float64(i%2)}}})
		sleepMs(45)
	}
	// What lies under the pointer now is where it would land: a window may have come up since.
	if d.belongs(b, pid) != nil || !d.held.CompareAndSwap(int32(LeftUp)|dragging, 0) {
		return false
	}
	d.desk.Point([]Mouse{{Kind: LeftUp, At: b}})
	sleepMs(60)
	return true
}

// dragging marks a button that is held to carry something.
const dragging = 1 << 8

// releaseAll lets go of anything Bungee might be holding down, and stops typing and dragging on their way.
func (h *Helper) releaseAll() {
	h.halts.Add(1)
	h.letGo()
}

func (h *Helper) letGo() {
	h.drop()
	// Chords go out in one piece with their own key-ups. This is for one that Windows cut short.
	h.desk.LetGo()
}

// drop lets go of a mouse button that is still down.
func (h *Helper) drop() {
	if held := h.held.Swap(0); held != 0 {
		// Letting go in the middle of a carry would drop the thing wherever the pointer is, a place nobody
		// chose. Escape first: an app that follows the system's rules puts it back.
		if held&dragging != 0 {
			h.desk.Keys(press(vkEscape))
			sleepMs(30)
		}
		h.desk.Point([]Mouse{{Kind: MouseKind(held &^ dragging), At: h.desk.Pointer()}})
	}
}

// ---------------------------------------------------------------------------
// Apps, windows, folders and addresses

func (d *doing) openApp(name string) Receipt {
	name = strings.TrimSpace(name)
	var hit *App
	for _, a := range d.desk.Installed() {
		if same(a.Name, name) || (a.Exe != "" && (same(a.Exe, name) || same(a.Exe, name+".exe"))) {
			hit = &a
			break
		}
	}
	if name == "" || hit == nil {
		return bad("target-gone", "No app called \""+clip(name, 60)+"\" was found.")
	}
	before := d.see()
	if d.desk.Open(*hit) != nil {
		return bad("driver-error", "The app could not be opened.")
	}
	return d.opened(before, func(w Window) bool {
		return same(w.App, hit.Name) || same(w.Title, hit.Name) || (hit.Exe != "" && w.Exe == hit.Exe)
	})
}

type seen struct {
	windows []Window
	front   Handle
}

func (d *doing) see() seen { return seen{d.desk.Windows(), d.desk.Foreground()} }

// opened waits for the window that opening something brings up, so the next step has something to act on.
// Only a window of the app that was asked for counts. Another app may come up at the same moment, and what
// this names as opened by Bungee is closed again by snap back.
func (d *doing) opened(before seen, mine func(Window) bool) Receipt {
	was := func(w Window) bool {
		return slices.ContainsFunc(before.windows, func(b Window) bool { return b.ID == w.ID })
	}
	ran := func(w Window) bool {
		return slices.ContainsFunc(before.windows, func(b Window) bool { return b.Exe == w.Exe })
	}
	begun, stranger := nowMs(), ""
	done := func(w Window) Receipt {
		d.lastPID = w.PID
		r := good(viaSystem)
		if !ran(w) {
			r.created = Obj{"apps": []string{d.idOf(w)}}
		}
		return r
	}
	for end := begun + d.left(20_000); nowMs() < end; sleepMs(50) {
		if d.halted() {
			return d.ended()
		}
		front, waited := d.desk.Foreground(), nowMs()-begun
		var old *Window
		for _, w := range d.desk.Windows() {
			switch {
			case d.own.has(w.PID) || w.Popup:
			case !mine(w):
				if !was(w) && w.ID == front {
					stranger = firstOf(w.App, w.Title, w.Exe)
				}
			case !was(w):
				return done(w)
			case w.ID == front && (front != before.front || waited > 800):
				return done(w)
			case old == nil:
				old = &w
			}
		}
		// The app was open already and Windows kept it in the back. It took the request all the same.
		if old != nil && waited > 2500 {
			d.bring(old.PID, old.ID)
			return done(*old)
		}
		if stranger != "" && waited > 4000 {
			return good(viaSystem).saying("It was asked to open. The new window in front belongs to \"" + clip(stranger, 60) + "\": look before going on.")
		}
	}
	return bad("timeout", "It was asked to open, and no window came up in time.")
}

func (d *doing) openURL(url, appID string) Receipt {
	if !webAddress(url) {
		return bad("not-supported", "Only http and https addresses can be opened.")
	}
	i := slices.IndexFunc(d.desk.Browsers(), func(b Browser) bool { return same(b.Exe, appID) || same(b.Name, appID) })
	if i < 0 {
		return bad("target-gone", "That browser was not found.")
	}
	b := d.desk.Browsers()[i]
	before := d.see()
	if d.desk.OpenURL(b.Exe, url) != nil {
		return bad("driver-error", "The browser could not open that address.")
	}
	return d.opened(before, func(w Window) bool { return w.Exe == b.Exe })
}

// webAddress accepts plain web addresses only. The address becomes an argument of the browser's command
// line, so anything that could end the argument or start a new one is refused, not escaped.
func webAddress(s string) bool {
	l := strings.ToLower(s)
	rest, ok := strings.CutPrefix(l, "https://")
	if !ok {
		rest, ok = strings.CutPrefix(l, "http://")
	}
	if !ok || rest == "" || strings.ContainsAny(rest[:1], "/?#:") || len(s) > 8000 {
		return false
	}
	return !strings.ContainsFunc(s, func(r rune) bool {
		return r <= ' ' || r == '"' || r == '\\' || r == '<' || r == '>' || r == 0x7f
	})
}

func (d *doing) openPath(path string) Receipt {
	if !d.rules().folder(path) {
		return bad("not-supported", "Only full paths to folders on this computer can be opened.")
	}
	// Opening a file runs whatever opens it, and opening a program runs the program. Neither is a folder.
	switch err := d.desk.OpenFolder(filepath.Clean(path)); err {
	case nil:
		return good(viaSystem)
	case errGone:
		return bad("target-gone", "There is no folder at that path.")
	case errNo:
		return bad("not-supported", "That is a file or a link, not a folder. Only folders are opened this way.")
	default:
		return bad("driver-error", "That folder could not be opened.")
	}
}

func (d *doing) wholeApp(quit bool) Receipt {
	all := d.windowsOf(d.a.str("appId"))
	if len(all) == 0 {
		if quit {
			return good(viaSystem)
		}
		return bad("target-gone", "That app is not running.")
	}
	if no := d.begin(all[0].PID); no != nil {
		return *no
	}
	if !quit {
		w, _ := d.chosenWindow(Params{"appId": d.a.str("appId")})
		if !d.bring(w.PID, w.ID) {
			return bad("driver-error", "The app did not come to the front.")
		}
		return good(viaSystem)
	}
	// Asked, the way the person would with the close button. Never ended from outside, so an app with
	// unsaved work can still ask about it.
	asked := false
	for _, w := range all {
		if !w.Popup && d.allowed(w.PID) == nil {
			asked = d.desk.Close(w.ID) || asked
		}
	}
	if !asked {
		return bad("driver-error", "The app did not accept the request to quit.")
	}
	return good(viaSystem)
}

func (d *doing) windowAction(kind string) Receipt {
	w, ok := d.findWindow(d.a.str("window"))
	if !ok {
		return bad("target-gone", "That window is gone.")
	}
	if no := d.begin(w.PID); no != nil {
		return *no
	}
	if l := d.desk.Limits(); l.NoMoving && kind != "closeWindow" {
		return l.refuse()
	}
	to, sized := rectFrom(d.a.obj("bounds"))
	switch kind {
	case "closeWindow":
		if !d.desk.Close(w.ID) {
			return bad("not-supported", "The window did not take the request to close.")
		}
		return good(viaSystem)
	case "moveWindow":
		if !sized || to.Empty() {
			return bad("not-supported", "moveWindow needs bounds.")
		}
		if !d.desk.Move(w.ID, d.space.Pixels(to)) {
			return bad("not-supported", "The window cannot be moved.")
		}
		return good(viaSystem)
	}
	// Snap back only: undo a minimise, then put the window where it was.
	least := d.a.flag("minimized", false)
	if w.Minimized && !least {
		d.desk.Minimize(w.ID, false)
		for end := nowMs() + 2500; nowMs() < end; sleepMs(50) {
			if w, ok = d.window(w.ID); !ok || !w.Minimized {
				break
			}
		}
		if !ok {
			return bad("target-gone", "That window is gone.")
		}
		if w.Minimized {
			return bad("not-supported", "The window did not come back out of the taskbar.")
		}
		if d.halted() {
			return d.ended()
		}
	}
	full := d.a.flag("fullScreen", false)
	if w.FullScreen != full && !least && !d.desk.SetFullScreen(w.ID, full) {
		return bad("not-supported", "Only the app itself can enter or leave full screen here.")
	}
	if !full && sized && !to.Empty() && !w.Minimized && !d.desk.Move(w.ID, d.space.Pixels(to)) {
		return bad("not-supported", "The window cannot be moved.")
	}
	if least && !w.Minimized && !d.desk.Minimize(w.ID, true) {
		return bad("not-supported", "The window cannot be minimised.")
	}
	return good(viaSystem)
}
