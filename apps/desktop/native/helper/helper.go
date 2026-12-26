// The helper's state, and answering requests.

package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const helperVersion = 1

// The Playground runs from Bungee's own program. It is reported under an identity of its own, so that
// to the engine it is simply another app.
const (
	playgroundID   = "app.bungee.playground"
	playgroundName = "Bungee Playground"
)

type pids struct {
	mu  sync.RWMutex
	set map[int]bool
}

func (p *pids) put(all []int) {
	m := map[int]bool{}
	for _, n := range all {
		m[n] = true
	}
	p.mu.Lock()
	p.set = m
	p.mu.Unlock()
}
func (p *pids) has(n int) bool {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.set[n]
}

type Helper struct {
	desk Desktop
	wire *Wire
	hear *Listener

	self       int
	own        pids
	playground pids
	// spaceNow is where the displays are, for the listener's thread.
	spaceNow atomic.Pointer[Space]

	// Used by the work queue only.
	snaps   snapshots
	trying  map[string]bool
	watch   Watch
	armed   float64
	watched int
	// lastPID is the app the last action or look was for.
	lastPID int

	// halts counts the times everything was asked to stop. It is counted as the request comes in, before
	// anything that is waiting its turn: whatever arrived earlier is not begun, and what is on its way ends.
	halts atomic.Int64
	// asked is what that count was when the request being worked on arrived. Used by the work queue only.
	asked int64
	held  atomic.Int32
}

func newHelper(desk Desktop, out io.Writer, self int, own []int) *Helper {
	h := &Helper{desk: desk, wire: &Wire{out: out}, self: self}
	h.own.put(append(own, self))
	h.hear = &Listener{
		emit: h.wire.emit, now: nowMs,
		ownFront: func() bool { return h.own.has(desk.ProcessOf(desk.Foreground())) },
		ownAt:    h.ownAt,
		held:     desk.Held,
		ownWin:   func(id Handle) bool { return h.own.has(desk.ProcessOf(id)) },
		points: func(p Pt) Pt {
			if s := h.spaceNow.Load(); s != nil {
				return s.Point(p)
			}
			return p
		},
	}
	return h
}

func (h *Helper) space() Space {
	s := newSpace(h.desk.Displays())
	h.spaceNow.Store(&s)
	return s
}

func (h *Helper) window(id Handle) (Window, bool) {
	if id == 0 {
		return Window{}, false
	}
	for _, w := range h.desk.Windows() {
		if w.ID == id {
			return w, true
		}
	}
	return Window{}, false
}

func (h *Helper) ownAt(p Pt) bool {
	pid, ok := h.desk.OwnerAt(p)
	return ok && h.own.has(pid)
}

type handler func(Params) (any, error)

func (h *Helper) handlers() (work, urgent map[string]handler) {
	yes := func(f func()) handler { return func(Params) (any, error) { f(); return true, nil } }
	no := func(msg string) handler { return func(Params) (any, error) { return nil, fail("unsupported", msg) } }
	work = map[string]handler{
		"hello": func(Params) (any, error) {
			in, talk := h.hear.on()
			return Obj{"version": helperVersion, "pid": h.self, "os": h.desk.System(), "permissions": permissions(), "listening": in, "talkKey": talk}, nil
		},
		"permissions": func(Params) (any, error) { return permissions(), nil },
		// Windows has no switch for any of this. Nothing is asked and nothing is turned on.
		"requestPermission": func(Params) (any, error) { return false, nil },
		"openSettings":      func(p Params) (any, error) { return h.desk.OpenSettings(p.str("pane")), nil },
		"capabilities": func(Params) (any, error) {
			in, talk := h.hear.on()
			return Obj{"displays": h.displays(), "listening": in, "talkKey": talk, "accessibility": true, "screenRecording": !h.desk.Limits().NoPictures, "notes": h.notes()}, nil
		},
		"setOwnPids": func(p Params) (any, error) {
			own := append(p.ints("pids"), h.self)
			h.own.put(own)
			h.playground.put(slices.DeleteFunc(p.ints("playground"), func(n int) bool { return slices.Contains(own, n) }))
			return true, nil
		},
		"apps":         func(Params) (any, error) { return h.apps(), nil },
		"installed":    func(Params) (any, error) { return h.installed(), nil },
		"browsers":     func(Params) (any, error) { return h.browsers(), nil },
		"windows":      func(Params) (any, error) { return h.windows(), nil },
		"snapshot":     h.snapshot,
		"screenshot":   h.screenshot,
		"act":          h.act,
		"readState":    h.readState,
		"clipboard":    h.clipboard,
		"waitForQuiet": func(p Params) (any, error) { return h.waitForQuiet(p), nil },
		"pointer": func(Params) (any, error) {
			p := h.space().Point(h.desk.Pointer())
			return Obj{"x": fin(p.X), "y": fin(p.Y)}, nil
		},
	}
	// Answered at once, even while a slow request is running.
	urgent = map[string]handler{
		"ping":       yes(func() {}),
		"releaseAll": yes(h.letGo),
		// The sound is left as it is: nothing was muted, so there is nothing to put back.
		"quiet":   func(Params) (any, error) { return nil, nil },
		"trash":   no("Bungee can't use the Recycle Bin yet."),
		"untrash": no("Bungee can't use the Recycle Bin yet."),
		"listen": func(p Params) (any, error) {
			on := p.flag("on", false)
			return h.listen(&on, nil) && on, nil
		},
		"talk": func(p Params) (any, error) {
			on := p.flag("on", false)
			return h.listen(nil, &on) && on, nil
		},
	}
	return work, urgent
}

func permissions() Obj {
	// The microphone is the app's own business: Electron knows its switch and this process does not.
	return Obj{"accessibility": "not-needed", "screenRecording": "not-needed", "inputMonitoring": "not-needed", "microphone": "unknown"}
}

// notes are for the person: what this desktop keeps from Bungee.
func (h *Helper) notes() []string {
	if w := h.desk.Limits().Why; w != "" {
		return []string{w}
	}
	return []string{}
}

func (h *Helper) listen(input, talk *bool) bool {
	h.space()
	either := h.hear.want(input, talk)
	if h.desk.Listen(either) {
		return true
	}
	off := false
	h.hear.want(&off, &off)
	return false
}

type job struct {
	id     any
	params Params
	do     handler
	asked  int64
	urgent bool
}

// queue does its jobs one after another on a thread of its own.
func (h *Helper) queue(jobs <-chan job, done *sync.WaitGroup) {
	runtime.LockOSThread()
	defer done.Done()
	h.desk.Enter()
	for j := range jobs {
		h.answer(j)
	}
}

func (h *Helper) answer(j job) {
	defer func() {
		// A crash in one request must not take the helper, and with it the running task, down.
		if r := recover(); r != nil {
			diag("a request failed inside the helper")
			h.wire.emit(Obj{"id": j.id, "ok": false, "e": Obj{"code": "internal", "msg": "The helper ran into a problem with that request."}})
		}
	}()
	if !j.urgent {
		h.asked = j.asked
	}
	r, err := j.do(j.params)
	if err == nil {
		h.wire.emit(Obj{"id": j.id, "ok": true, "r": r})
		return
	}
	var w *WireError
	if !errors.As(err, &w) {
		w = &WireError{"internal", err.Error()}
	}
	h.wire.emit(Obj{"id": j.id, "ok": false, "e": Obj{"code": w.Code, "msg": w.Msg}})
}

// run answers requests until stdin closes. Then it finishes what was asked, lets go of everything and
// returns, so the helper can never outlive the app that started it.
func (h *Helper) run(in io.Reader) error {
	if err := h.desk.Start(h.hear); err != nil {
		return err
	}
	work, urgent := h.handlers()
	slow, fast := make(chan job, 64), make(chan job, 64)
	var done sync.WaitGroup
	done.Add(2)
	go h.queue(slow, &done)
	go h.queue(fast, &done)
	h.wire.emit(Obj{"ev": "ready", "version": helperVersion, "pid": h.self})

	lines := bufio.NewReaderSize(in, 64*1024)
	for {
		line, err := lines.ReadString('\n')
		if s := strings.TrimSpace(line); s != "" {
			h.take(s, work, urgent, slow, fast)
		}
		if err != nil {
			break
		}
	}
	close(slow)
	close(fast)
	h.releaseAll()
	drained := make(chan struct{})
	go func() { done.Wait(); close(drained) }()
	select {
	case <-drained:
	case <-time.After(3 * time.Second):
	}
	off := false
	h.listen(&off, &off)
	h.releaseAll()
	h.desk.Stop()
	return nil
}

func (h *Helper) take(line string, work, urgent map[string]handler, slow, fast chan<- job) {
	var msg struct {
		ID any    `json:"id"`
		M  string `json:"m"`
		P  Obj    `json:"p"`
	}
	if err := json.Unmarshal([]byte(line), &msg); err != nil || msg.M == "" {
		h.wire.emit(Obj{"id": nil, "ok": false, "e": Obj{"code": "protocol", "msg": "Unreadable request."}})
		return
	}
	if msg.M == "releaseAll" {
		h.halts.Add(1)
	}
	if do, ok := urgent[msg.M]; ok {
		fast <- job{id: msg.ID, params: Params(msg.P), do: do, urgent: true}
	} else if do, ok := work[msg.M]; ok {
		slow <- job{id: msg.ID, params: Params(msg.P), do: do, asked: h.halts.Load()}
	} else {
		h.wire.emit(Obj{"id": msg.ID, "ok": false, "e": Obj{"code": "unsupported", "msg": fmt.Sprintf("Unknown method %s.", clip(msg.M, 60))}})
	}
}
