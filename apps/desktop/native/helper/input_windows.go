// Sending keys and pointer moves, and hearing the person's.

package main

import (
	"math"
	"runtime"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"
)

// bungeeTag is "BUNG" in ASCII. Every event Bungee sends carries it.
const bungeeTag = 0x42554E47

const (
	kindMouse, kindKey = 0, 1

	keyExtended, keyUp, keyUnicode = 1, 2, 4

	mouseMoves    = 0x0001
	mouseAbsolute = 0x8000
	mouseWhole    = 0x4000
)

var cutShort atomic.Bool

func (d *desktop) Keys(ks []Key) bool {
	if len(ks) == 0 {
		return true
	}
	in := make([]keyInput, len(ks))
	for i, k := range ks {
		in[i] = keyInput{kind: kindKey, extra: bungeeTag}
		if k.Char != 0 {
			in[i].scan, in[i].flags = k.Char, keyUnicode
		} else {
			scan, _, _ := pMapVirtualKey.Call(uintptr(k.VK), 0)
			in[i].vk, in[i].scan = k.VK, uint16(scan)
			if k.Extended {
				in[i].flags |= keyExtended
			}
		}
		if k.Up {
			in[i].flags |= keyUp
		}
	}
	n, _, _ := pSendInput.Call(uintptr(len(in)), uintptr(unsafe.Pointer(&in[0])), inputSize)
	if int(n) != len(in) {
		cutShort.Store(true)
		return false
	}
	return true
}

// LetGo undoes a chord that Windows took only a part of.
func (d *desktop) LetGo() {
	if !cutShort.Swap(false) {
		return
	}
	for _, vk := range []uint16{vkControl, vkShift, vkMenu, vkLWin} {
		d.Keys(press(vk)[1:])
	}
}

func metric(n uintptr) int32 {
	v, _, _ := pGetSystemMetrics.Call(n)
	return int32(v)
}

func (d *desktop) Point(ms []Mouse) bool {
	const left, top, width, height, swapped = 76, 77, 78, 79, 23
	x0, y0, w, h := metric(left), metric(top), metric(width), metric(height)
	if w <= 0 || h <= 0 {
		return false
	}
	// Windows takes places in 65536ths of all screens together, and rounds down on the way back.
	place := func(v float64, from, size int32) int32 {
		return int32(math.Ceil((math.Round(v) - float64(from)) * 65536 / float64(size)))
	}
	flags := map[MouseKind]uint32{MouseMove: 0, LeftDown: 0x0002, LeftUp: 0x0004, RightDown: 0x0008, RightUp: 0x0010, WheelV: 0x0800, WheelH: 0x1000}
	// For someone who swapped the buttons, the right one is the one that presses.
	if metric(swapped) != 0 {
		flags[LeftDown], flags[LeftUp], flags[RightDown], flags[RightUp] = flags[RightDown], flags[RightUp], flags[LeftDown], flags[LeftUp]
	}
	in := make([]mouseInput, len(ms))
	for i, m := range ms {
		in[i] = mouseInput{kind: kindMouse, dx: place(m.At.X, x0, w), dy: place(m.At.Y, y0, h), flags: flags[m.Kind] | mouseMoves | mouseAbsolute | mouseWhole, extra: bungeeTag}
		if m.Kind == WheelV || m.Kind == WheelH {
			in[i].data = int32(m.Lines) * 120
		}
	}
	if len(in) == 0 {
		return true
	}
	n, _, _ := pSendInput.Call(uintptr(len(in)), uintptr(unsafe.Pointer(&in[0])), inputSize)
	return int(n) == len(in)
}

func (d *desktop) Pointer() Pt {
	var p wPoint
	pGetCursorPos.Call(uintptr(unsafe.Pointer(&p)))
	return Pt{float64(p.X), float64(p.Y)}
}

// ears are the two hooks. They have a thread of their own that does nothing but pass events on: Windows
// drops a hook that takes its time, and the whole computer's input waits for it.
type ears struct {
	mu     sync.Mutex
	thread uint32
	heard  chan func(Events)
	// last is when Windows says the newest event any hook heard was made.
	last atomic.Uint32
}

var (
	hearing    ears
	onKeyHook  = syscall.NewCallback(keyHooked)
	onMouseAct = syscall.NewCallback(mouseHooked)
)

func hear(f func(Events)) {
	select {
	case hearing.heard <- f:
	default:
		// Full: the reader is stuck. Losing a report is better than holding up the person's keyboard.
	}
}

// Both hooks always pass the event on. Neither can change it or hold it back.
func keyHooked(code, what, info uintptr) uintptr {
	if int32(code) >= 0 {
		k := at[keyHook](info)
		const goesUp, injected = 0x80, 0x10
		ours := k.extra == bungeeTag && k.flags&injected != 0
		hearing.last.Store(k.time)
		vk, down := uint16(k.vk), k.flags&goesUp == 0
		hear(func(e Events) { e.Key(vk, down, ours) })
	}
	r, _, _ := pCallNextHook.Call(0, code, what, info)
	return r
}

func mouseHooked(code, what, info uintptr) uintptr {
	if int32(code) >= 0 {
		m := at[mouseHook](info)
		const injected = 0x01
		ours := m.extra == bungeeTag && m.flags&injected != 0
		hearing.last.Store(m.time)
		p := Pt{float64(m.at.X), float64(m.at.Y)}
		switch what {
		case 0x0200:
			hear(func(e Events) { e.Moved(ours, p) })
		case 0x0201, 0x0204, 0x0207, 0x020B:
			hear(func(e Events) { e.Button(true, ours, p) })
		case 0x0202, 0x0205, 0x0208, 0x020C:
			hear(func(e Events) { e.Button(false, ours, p) })
		case 0x020A, 0x020E:
			hear(func(e Events) { e.Wheel(ours) })
		}
	}
	r, _, _ := pCallNextHook.Call(0, code, what, info)
	return r
}

const (
	msgQuit = 0x0012
	msgWork = 0x8001
)

// Held asks for the key as it is now. A hook must not ask: there the answer is one event old.
// Taken: Windows lets no program take the whole keyboard. Its own prompts have a screen of their own, which Locked sees.
func (d *desktop) Taken() bool { return false }

func (d *desktop) Held(vk uint16) bool {
	v, _, _ := pGetAsyncKeyState.Call(uintptr(vk))
	return v&0x8000 != 0
}

// Listen starts, renews or ends the hooks. Windows takes a hook away without a word when its thread was too
// slow once, and then Esc twice would stop nothing. So each time it is asked, which is at the start of every
// task, new hooks take over from the old ones.
func (d *desktop) Listen(on bool) bool {
	hearing.mu.Lock()
	defer hearing.mu.Unlock()
	if on {
		return renewHooks()
	}
	if hearing.thread != 0 {
		pPostThreadMessage.Call(uintptr(hearing.thread), msgQuit, 0, 0)
		hearing.thread = 0
	}
	return true
}

// renewHooks is called with the lock held. The old hooks go only once the new ones are there.
func renewHooks() bool {
	old, fresh := hearing.thread, startHooks()
	if fresh == 0 {
		return old != 0
	}
	hearing.thread = fresh
	if old != 0 {
		pPostThreadMessage.Call(uintptr(old), msgQuit, 0, 0)
	}
	return true
}

type lastInput struct{ size, tick uint32 }

// watchHooks looks every two seconds whether the hooks still hear. When Windows has had input that they did
// not, they are deaf, and new ones are made. In front of an app that runs as administrator they never hear
// anything; there this does no harm and no good.
func (d *desktop) watchHooks() {
	for range time.Tick(2 * time.Second) {
		i := lastInput{size: 8}
		if !yes(pGetLastInputInfo.Call(uintptr(unsafe.Pointer(&i)))) {
			continue
		}
		now, _, _ := pGetTickCount.Call()
		// Ticks start again after 49 days, so only their distance counts.
		missed, age := int32(i.tick-hearing.last.Load()), int32(uint32(now)-i.tick)
		hearing.mu.Lock()
		if hearing.thread != 0 && missed > 1500 && age > 200 {
			renewHooks()
			hearing.last.Store(i.tick)
		}
		hearing.mu.Unlock()
	}
}

// startHooks gives the hooks a thread of their own and returns it, or 0 when Windows did not take them.
func startHooks() uint32 {
	ready := make(chan uint32)
	go func() {
		runtime.LockOSThread()
		// The thread ends with this function, and takes anything left of the hooks with it.
		const keyboardHook, pointerHook = 13, 14
		me, _, _ := pGetModuleHandle.Call(0)
		k, _, _ := pSetWindowsHook.Call(keyboardHook, onKeyHook, me, 0)
		m, _, _ := pSetWindowsHook.Call(pointerHook, onMouseAct, me, 0)
		if k == 0 || m == 0 {
			for _, h := range []uintptr{k, m} {
				if h != 0 {
					pUnhookWindowsHook.Call(h)
				}
			}
			ready <- 0
			return
		}
		id, _, _ := pGetCurrentThreadID.Call()
		ready <- uint32(id)
		var msg wMsg
		for {
			if r, _, _ := pGetMessage.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0); int32(r) <= 0 {
				break
			}
		}
		pUnhookWindowsHook.Call(k)
		pUnhookWindowsHook.Call(m)
	}()
	return <-ready
}
