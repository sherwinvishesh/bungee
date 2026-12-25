// Hearing the person on X11: raw events of the X Input Extension 2, and telling them from Bungee's own.

package main

import (
	"encoding/binary"
	"strings"
	"sync"
)

const (
	rawKeyPress      = 13
	rawKeyRelease    = 14
	rawButtonPress   = 15
	rawButtonRelease = 16
	rawMotion        = 17
	rawRepeat        = 1 << 16
)

// rawEvent is one event as the server sends it: 32 bytes and more, in this computer's order.
type rawEvent struct {
	Kind   uint16
	Detail uint32
	Source uint16
	Flags  uint32
}

func parseRaw(b []byte) (rawEvent, bool) {
	const generic = 35
	if len(b) < 32 || b[0]&0x7f != generic {
		return rawEvent{}, false
	}
	n := binary.NativeEndian
	e := rawEvent{Kind: n.Uint16(b[8:]), Detail: n.Uint32(b[16:]), Source: n.Uint16(b[20:]), Flags: n.Uint32(b[24:])}
	return e, e.Kind >= rawKeyPress && e.Kind <= rawMotion
}

// testDevices finds the devices that programs type with, in the answer to XIQueryDevice.
func testDevices(count int, b []byte) map[uint16]bool {
	n := binary.NativeEndian
	out := map[uint16]bool{}
	for ; count > 0 && len(b) >= 12; count-- {
		id, classes, length := n.Uint16(b), int(n.Uint16(b[6:])), int(n.Uint16(b[8:]))
		at := 12 + length
		if at > len(b) {
			break
		}
		if strings.Contains(strings.ToUpper(string(b[12:at])), "XTEST") {
			out[id] = true
		}
		at = (at + 3) &^ 3
		for ; classes > 0 && at+4 <= len(b); classes-- {
			size := int(n.Uint16(b[at+2:])) * 4
			if size == 0 {
				return out
			}
			at += size
		}
		if at > len(b) {
			break
		}
		b = b[at:]
	}
	return out
}

// Sent remembers what Bungee has just sent. Every program types through the same test devices, a person's
// voice control or on-screen keyboard among them, so the device alone does not make an event Bungee's own.
type Sent struct {
	mu    sync.Mutex
	keys  map[[2]uint32]int
	moved float64
	until float64
}

// expect is called just before sending.
func (s *Sent) expect(kind uint16, detail uint32, now float64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.keys == nil || now > s.until {
		s.keys = map[[2]uint32]int{}
	}
	s.until = now + 1500
	if kind == rawMotion {
		s.moved = now
		return
	}
	s.keys[[2]uint32{uint32(kind), detail}]++
}

// ours is whether an event is one that Bungee sent. Each sent event answers for one that comes in.
func (s *Sent) ours(e rawEvent, fromTest bool, now float64) bool {
	if !fromTest {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if now > s.until {
		return false
	}
	if e.Kind == rawMotion {
		return now-s.moved < 250
	}
	k := [2]uint32{uint32(e.Kind), e.Detail}
	if s.keys[k] == 0 {
		return false
	}
	s.keys[k]--
	return true
}
