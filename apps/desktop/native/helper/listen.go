// What the person's own keyboard and pointer mean to Bungee. The hooks only listen: every event
// goes on to the app it was for. Two separate jobs, each switched on by its own request:
//
//	input  reports real key presses, clicks and pointer moves, so Bungee can stop on a double Esc
//	       and pause in Drive mode.
//	talk   watches Alt on its own, from any app, for push-to-talk. It never says which other key joined.
//
// What Bungee sends itself carries its tag and is passed over.

package main

import (
	"math"
	"slices"
	"sync"
)

// movePoints is how far the pointer must travel from where it rested before the person is moving it.
// A hand on the mouse jitters a little.
const movePoints = 12

// Only these keys are named. Every other key is reported as "other": letters stay private.
var namedKeys = []string{"escape", "enter", "space", "tab", "backspace", "delete", "up", "down", "left", "right"}

type Listener struct {
	mu    sync.Mutex
	input bool
	talk  TalkKey
	// down is every key that is held, and when it last said so, to tell a press from a key that repeats.
	down    map[uint16]float64
	buttons int
	anchor  *Pt
	seen    float64
	moved   float64
	wheeled float64
	// recent is the front window of each app but Bungee, the newest first.
	recent []Handle

	emit func(Obj)
	now  func() float64
	// ownFront: Bungee's own bar has the keyboard. Typing there is talking to Bungee, not taking over.
	ownFront func() bool
	ownAt    func(Pt) bool
	ownWin   func(Handle) bool
	points   func(Pt) Pt
	// held asks the system whether a key is down now.
	held func(vk uint16) bool
}

// repeatMs is longer than the longest wait before a held key repeats.
const repeatMs = 1200

// forget drops keys that came up unheard. Their key-up went to the lock screen, or to an app above Bungee's
// reach. Left in the list, one of them would keep push-to-talk silent.
func (l *Listener) forget(but uint16) {
	for k := range l.down {
		if k != but && !l.held(k) {
			delete(l.down, k)
		}
	}
}

func (l *Listener) talking(state string, at float64) {
	if state != "" {
		l.emit(Obj{"ev": "talk", "state": state, "at": at})
	}
}

func (l *Listener) say(kind, key string, at float64) {
	o := Obj{"ev": "input", "kind": kind, "at": at}
	if key != "" {
		o["key"] = key
	}
	l.emit(o)
}

func (l *Listener) isDown(vk uint16) bool { _, ok := l.down[vk]; return ok }

func isModifier(vk uint16) bool {
	return vk == vkShift || vk == vkControl || vk == vkMenu || vk == vkLWin || vk == vkRWin || (vk >= vkLShift && vk <= vkRAlt) || vk == vkAltGr
}

func isAlt(vk uint16) bool { return vk == vkMenu || vk == vkLAlt || vk == vkRAlt }

func (l *Listener) Key(vk uint16, down, ours bool) {
	if ours {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	at := l.now()
	l.forget(vk)
	// A key that has not said anything for longer than a repeat takes was let go of unheard: this is a new press.
	// Taken for a repeat, it could be the Esc that should stop Bungee.
	last, was := l.down[vk]
	repeat := down && was && at-last < repeatMs
	if l.down == nil {
		l.down = map[uint16]float64{}
	}
	if down {
		l.down[vk] = at
	} else {
		delete(l.down, vk)
	}
	if isAlt(vk) {
		if repeat {
			return
		}
		if !down && (l.isDown(vkLAlt) || l.isDown(vkRAlt) || l.isDown(vkMenu)) {
			return
		}
		// AltGr is Ctrl and Alt to Windows, and types a character: never talk.
		blocked := l.buttons > 0
		for k := range l.down {
			if !isAlt(k) {
				blocked = true
			}
		}
		l.talking(l.talk.alt(down, blocked), at)
		return
	}
	if !down || repeat {
		return
	}
	if l.talk.joined() {
		l.talking("cancel", at)
	}
	if !l.input || isModifier(vk) {
		return
	}
	name := keyNames[vk]
	// Esc always counts: twice in a row stops Bungee from anywhere, its own bar included.
	if name != "escape" && l.ownFront() {
		return
	}
	if !slices.Contains(namedKeys, name) {
		name = "other"
	}
	l.say("key", name, at)
}

func (l *Listener) Button(down, ours bool, where Pt) {
	if ours {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if !down {
		l.buttons = max(0, l.buttons-1)
		return
	}
	l.buttons++
	at := l.now()
	if l.talk.joined() {
		l.talking("cancel", at)
	}
	// A click on Bungee's own bar (Stop, the talk button) is not taking over the desktop.
	if l.input && !l.ownAt(where) {
		l.say("mouse-button", "", at)
	}
}

func (l *Listener) Moved(ours bool, where Pt) {
	if ours {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.input {
		return
	}
	at := l.now()
	p := l.points(where)
	rested := at-l.seen > 400
	l.seen = at
	if l.anchor == nil || rested {
		l.anchor = &p
		return
	}
	if math.Hypot(p.X-l.anchor.X, p.Y-l.anchor.Y) < movePoints {
		return
	}
	l.anchor = &p
	if at-l.moved > 100 {
		l.moved = at
		if !l.ownAt(where) {
			l.say("mouse-move", "", at)
		}
	}
}

func (l *Listener) Wheel(ours bool) {
	if ours {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if at := l.now(); l.input && at-l.wheeled > 100 {
		l.wheeled = at
		l.say("scroll", "", at)
	}
}

// Front remembers the app the person was using before Bungee came to the front. Bringing up the bar
// to type makes Bungee the front app, and "this page" then means the one from just before.
func (l *Listener) Front(h Handle) {
	if h == 0 || l.ownWin(h) {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.recent = slices.DeleteFunc(l.recent, func(x Handle) bool { return x == h })
	l.recent = append([]Handle{h}, l.recent...)
	if len(l.recent) > 40 {
		l.recent = l.recent[:40]
	}
}

func (l *Listener) recentWindows() []Handle {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Clone(l.recent)
}

// want switches a job on or off and says whether either is on.
func (l *Listener) want(input, talk *bool) (either bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if input != nil {
		l.input = *input
	}
	if talk != nil && *talk != l.talk.on {
		l.talk.set(*talk)
	}
	if !l.input && !l.talk.on {
		l.down, l.buttons, l.anchor = nil, 0, nil
	}
	return l.input || l.talk.on
}

func (l *Listener) on() (input, talk bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.input, l.talk.on
}
