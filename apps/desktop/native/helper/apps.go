// Apps, windows, displays, browsers, the clipboard, and waiting for an app to settle.

package main

import (
	"slices"
	"strings"
)

func (h *Helper) displays() []Obj {
	out := []Obj{}
	for _, d := range h.space() {
		out = append(out, Obj{"id": d.ID, "bounds": rectJSON(d.Points), "scale": d.Scale, "primary": d.Primary})
	}
	return out
}

// appID is what the engine knows an app by: its program's file name, or its process when that can't be read.
func (h *Helper) appID(pid int, exe string) string {
	if h.playground.has(pid) {
		return playgroundID
	}
	if exe == "" {
		return "pid:" + itoa(pid)
	}
	return exe
}

// frameHost holds the windows of Store apps. While such an app sleeps in the taskbar nothing else says whose
// window it is, and all of them would seem to be one app: closing one would close the others.
const frameHost = "applicationframehost.exe"

func (h *Helper) idOf(w Window) string {
	if w.Exe == frameHost && !h.playground.has(w.PID) {
		return windowID(w.ID)
	}
	return h.appID(w.PID, w.Exe)
}

func (h *Helper) appJSON(pid int, exe, name string) Obj {
	if h.playground.has(pid) {
		name = playgroundName
	}
	return Obj{
		"name": firstOf(name, strings.TrimSuffix(exe, ".exe"), "pid "+itoa(pid)), "appId": h.appID(pid, exe), "pid": pid,
		"frontmost": h.desk.ProcessOf(h.desk.Foreground()) == pid, "isOwn": h.own.has(pid),
	}
}

func (h *Helper) appOf(w Window) Obj {
	o := h.appJSON(w.PID, w.Exe, w.App)
	o["appId"] = h.idOf(w)
	if len(w.Also) > 0 && !h.playground.has(w.PID) {
		o["aliases"] = w.Also
	}
	return o
}

// apps are the programs with a window a person can use.
func (h *Helper) apps() []Obj {
	out := []Obj{}
	seen := map[int]bool{}
	for _, w := range h.desk.Windows() {
		if w.Popup || (seen[w.PID] && w.Exe != frameHost) {
			continue
		}
		seen[w.PID] = true
		out = append(out, h.appOf(w))
	}
	return out
}

// of is the windows of one app, the one on top first. An app may run as several processes, each with
// windows of its own; to a person it is one app.
func (h *Helper) windowsOf(appID string) []Window {
	id := strings.ToLower(strings.TrimSpace(appID))
	if id == "" {
		return nil
	}
	pick := func(match func(Window) bool) []Window {
		var out []Window
		for _, w := range h.desk.Windows() {
			if match(w) {
				out = append(out, w)
			}
		}
		return out
	}
	if id == playgroundID || id == strings.ToLower(playgroundName) {
		return pick(func(w Window) bool { return h.playground.has(w.PID) })
	}
	other := func(w Window) bool { return !h.playground.has(w.PID) }
	if out := pick(func(w Window) bool { return other(w) && strings.ToLower(h.idOf(w)) == id }); len(out) > 0 {
		return out
	}
	return pick(func(w Window) bool { return other(w) && same(w.App, id) })
}

// frontWindow is the window the person is working in. Bungee's own bar can hold the keyboard without
// being that, so then it is the last other window that was in front.
func (h *Helper) frontWindow() (Window, bool) {
	all := h.desk.Windows()
	at := func(id Handle) (Window, bool) {
		i := slices.IndexFunc(all, func(w Window) bool { return w.ID == id && !h.own.has(w.PID) })
		if id == 0 || i < 0 {
			return Window{}, false
		}
		return all[i], true
	}
	front := h.desk.Foreground()
	if w, ok := at(front); ok {
		return w, true
	}
	// Something that is not a window of an app has the keyboard, such as the desktop itself: then nothing is in front.
	if front != 0 && !h.own.has(h.desk.ProcessOf(front)) {
		return Window{}, false
	}
	for _, id := range h.hear.recentWindows() {
		if w, ok := at(id); ok && !w.Minimized {
			return w, true
		}
	}
	for _, w := range all {
		if !h.own.has(w.PID) && !w.Popup && !w.Minimized {
			return w, true
		}
	}
	return Window{}, false
}

const windowPrefix = "hw:"

func windowID(id Handle) string { return windowPrefix + itoa(int(id)) }

func (h *Helper) findWindow(id string) (Window, bool) {
	if !strings.HasPrefix(id, windowPrefix) {
		return Window{}, false
	}
	for _, w := range h.desk.Windows() {
		if windowID(w.ID) == id {
			return w, true
		}
	}
	return Window{}, false
}

func (h *Helper) windowJSON(w Window, s Space, focused bool) Obj {
	o := Obj{
		"id": windowID(w.ID), "app": h.appOf(w), "title": w.Title, "bounds": rectJSON(s.Points(w.Rect)),
		"focused": focused, "minimized": w.Minimized, "fullScreen": w.FullScreen,
	}
	if w.Popup {
		o["popup"] = true
	}
	if privateTitle(w.Title) {
		o["isPrivate"] = true
	}
	if isSystemPrompt(w.names()...) {
		o["isSystemPrompt"] = true
	}
	// Windows does not say whether a window has unsaved work, so nothing is said about it either: the
	// engine takes that for "maybe".
	return o
}

func (h *Helper) windows() []Obj {
	s := h.space()
	front, _ := h.frontWindow()
	out := []Obj{}
	for _, w := range h.desk.Windows() {
		if w.Rect.W <= 1 || w.Rect.H <= 1 {
			continue
		}
		out = append(out, h.windowJSON(w, s, w.ID == front.ID))
	}
	return out
}

func (h *Helper) installed() []string {
	out := []string{}
	for _, a := range h.desk.Installed() {
		if a.Name != "" && !slices.Contains(out, a.Name) {
			out = append(out, a.Name)
		}
	}
	slices.SortFunc(out, func(a, b string) int { return strings.Compare(strings.ToLower(a), strings.ToLower(b)) })
	return out
}

// browsers lists the one used last first, then others that are running, then the default one, then the rest.
func (h *Helper) browsers() []Obj {
	type found struct {
		rank int
		json Obj
	}
	var all []found
	recent := h.hear.recentWindows()
	for _, b := range h.desk.Browsers() {
		rank, running := 201, false
		if b.Default {
			rank = 200
		}
		for _, w := range h.desk.Windows() {
			if w.Exe != b.Exe || h.own.has(w.PID) {
				continue
			}
			if !running {
				running = true
				rank -= 100
			}
			if at := slices.Index(recent, w.ID); at >= 0 {
				rank = min(rank, at)
			}
		}
		all = append(all, found{rank, Obj{"appId": b.Exe, "name": b.Name, "running": running, "isDefault": b.Default}})
	}
	slices.SortStableFunc(all, func(a, b found) int { return a.rank - b.rank })
	out := []Obj{}
	for _, f := range all {
		out = append(out, f.json)
	}
	return out
}

func (h *Helper) clipboard(Params) (any, error) {
	c, err := h.desk.Clipboard()
	if err != nil {
		return nil, fail("internal", "The clipboard is in use by another app.")
	}
	o := Obj{"stamp": c.Stamp, "otherTypes": append([]string{}, c.Other...)}
	if c.Text != nil {
		o["text"] = breaks(*c.Text)
	}
	return o, nil
}

// arm starts counting an app's changes just before an action on it, so one it makes at once is not missed.
func (h *Helper) arm(pid int) {
	if h.watch != nil {
		h.watch.Stop()
		h.watch = nil
	}
	if pid > 0 {
		h.watch, h.watched, h.armed = h.desk.Watch(pid), pid, nowMs()
	}
}

func (h *Helper) waitForQuiet(p Params) Obj {
	least := max(0, p.num("minMs", 60))
	most := max(least, p.num("maxMs", 1500))
	pid := h.lastPID
	if w := h.windowsOf(p.str("appId")); len(w) > 0 {
		pid = w[0].PID
	}
	start := nowMs()
	if h.watch == nil || h.watched != pid || start-h.armed > 10_000 {
		h.arm(pid)
	}
	defer h.arm(0)
	for {
		now := nowMs()
		events, last := 0, start
		if h.watch != nil {
			events, last = h.watch.Seen()
		}
		if now-start >= least && now-max(last, start) >= least {
			return Obj{"settled": true, "waitedMs": now - start, "events": events}
		}
		if now-start >= most {
			return Obj{"settled": false, "waitedMs": now - start, "events": events}
		}
		sleepMs(10)
	}
}
