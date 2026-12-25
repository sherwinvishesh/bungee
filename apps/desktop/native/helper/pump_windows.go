// A thread with a message queue: for what Windows tells about other apps, for the clipboard, which has to
// belong to a window, and for the shell, which has to be on a thread that answers messages.

package main

import (
	"runtime"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

type pump struct {
	thread uint32
	window uintptr
	work   chan func()
}

func (p *pump) start(apartment uintptr) {
	p.work = make(chan func(), 64)
	ready := make(chan struct{})
	go func() {
		runtime.LockOSThread()
		enterCOM(apartment)
		var msg wMsg
		// A first look makes the queue, so that nothing posted to it is lost.
		pPeekMessage.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0, 0)
		const messageOnly = ^uintptr(2) // -3
		p.window, _, _ = pCreateWindow.Call(0, uintptr(unsafe.Pointer(wide("STATIC"))), 0, 0, 0, 0, 0, 0, messageOnly, 0, 0, 0)
		id, _, _ := pGetCurrentThreadID.Call()
		p.thread = uint32(id)
		close(ready)
		for {
			if r, _, _ := pGetMessage.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0); int32(r) <= 0 {
				return
			}
			if msg.Message == msgWork && msg.Window == 0 {
				select {
				case f := <-p.work:
					f()
				default:
				}
				continue
			}
			pDispatchMessage.Call(uintptr(unsafe.Pointer(&msg)))
		}
	}()
	<-ready
}

// do runs f on the pump's thread and waits for it. Never call it from that thread itself.
func (p *pump) do(f func()) {
	done := make(chan struct{})
	p.work <- func() { defer close(done); f() }
	for {
		pPostThreadMessage.Call(uintptr(p.thread), msgWork, 0, 0)
		select {
		case <-done:
			return
		case <-time.After(250 * time.Millisecond):
			// A message that comes while Windows itself runs a loop on that thread gets lost. Knock again.
		}
	}
}

const (
	eventFront                   = 0x0003
	eventFirst, eventLast        = 0x8000, 0x8015
	eventMoved                   = 0x800B
	objectCaret, objectCursor    = -8, -9
	outOfContext, notFromBungees = 0, 2
)

type watch struct {
	d      *desktop
	hook   uintptr
	mu     sync.Mutex
	events int
	last   float64
}

var (
	watching struct {
		sync.Mutex
		by map[uintptr]*watch
	}
	onChange = syscall.NewCallback(func(hook, event, window, object, child, thread, when uintptr) uintptr {
		// The pointer and the caret move by themselves, and so does anything animated.
		if o := int32(object); o == objectCaret || o == objectCursor || event&0xffffffff == eventMoved {
			return 0
		}
		watching.Lock()
		w := watching.by[hook]
		watching.Unlock()
		if w != nil {
			w.mu.Lock()
			w.events++
			w.last = nowMs()
			w.mu.Unlock()
		}
		return 0
	})
	onFront = syscall.NewCallback(func(_, _, window, _, _, _, _ uintptr) uintptr {
		hear(func(e Events) { e.Front(Handle(window)) })
		return 0
	})
)

func (d *desktop) Watch(pid int) Watch {
	w := &watch{d: d, last: nowMs()}
	d.pump.do(func() {
		watching.Lock()
		defer watching.Unlock()
		if watching.by == nil {
			watching.by = map[uintptr]*watch{}
		}
		w.hook, _, _ = pSetWinEventHook.Call(eventFirst, eventLast, 0, onChange, uintptr(uint32(pid)), 0, outOfContext)
		if w.hook != 0 {
			watching.by[w.hook] = w
		}
	})
	return w
}

func (w *watch) Seen() (int, float64) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.events, w.last
}

func (w *watch) Stop() {
	if w.hook == 0 {
		return
	}
	w.d.pump.do(func() {
		pUnhookWinEvent.Call(w.hook)
		watching.Lock()
		delete(watching.by, w.hook)
		watching.Unlock()
	})
}

// watchFront hears of every window that comes to the front, from now until the helper ends.
func watchFront(events Events) {
	pSetWinEventHook.Call(eventFront, eventFront, 0, onFront, 0, 0, outOfContext|notFromBungees)
	h, _, _ := pGetForegroundWindow.Call()
	events.Front(Handle(h))
}
