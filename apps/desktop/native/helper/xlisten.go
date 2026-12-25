//go:build linux || onmac

// The listener's own connection to the X server. It only hears: nothing here can hold an event back. The X
// library reads every event as 32 bytes, and the ones that say which device they come from are longer, so
// this speaks the few requests it needs by itself.

package main

import (
	"encoding/binary"
	"errors"
	"io"
	"net"
	"os"
	"strings"
	"sync"
)

type rawListener struct {
	x *xserver

	mu   sync.Mutex
	conn net.Conn
}

var order = binary.NativeEndian

// cookie finds the password for a display in the X authority file.
func cookie(display string) (name string, data []byte) {
	path := os.Getenv("XAUTHORITY")
	if path == "" {
		path = os.Getenv("HOME") + "/.Xauthority"
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return "", nil
	}
	host, _ := os.Hostname()
	field := func() []byte {
		if len(b) < 2 {
			b = nil
			return nil
		}
		n := int(binary.BigEndian.Uint16(b))
		if len(b) < 2+n {
			b = nil
			return nil
		}
		f := b[2 : 2+n]
		b = b[2+n:]
		return f
	}
	const local, wild = 256, 65535
	for len(b) >= 2 {
		family := binary.BigEndian.Uint16(b)
		b = b[2:]
		address, number, kind, secret := field(), field(), field(), field()
		here := family == wild || (family == local && string(address) == host)
		if here && (len(number) == 0 || string(number) == display) && string(kind) == "MIT-MAGIC-COOKIE-1" {
			return string(kind), secret
		}
	}
	return "", nil
}

// dialServer reaches the X server of this computer. The test puts its own way here.
var dialServer = func(number string) (net.Conn, error) {
	c, err := net.Dial("unix", "/tmp/.X11-unix/X"+number)
	if err != nil {
		c, err = net.Dial("unix", "@/tmp/.X11-unix/X"+number)
	}
	return c, err
}

func dialX() (net.Conn, error) {
	d := os.Getenv("DISPLAY")
	host, rest, ok := strings.Cut(d, ":")
	number, _, _ := strings.Cut(rest, ".")
	// Only this computer's own server: a person sits at the screen Bungee works on.
	if !ok || number == "" || (host != "" && host != "unix" && host != "localhost") {
		return nil, errNo
	}
	c, err := dialServer(number)
	if err != nil {
		return nil, err
	}
	name, secret := cookie(number)
	pad := func(n int) int { return (4 - n%4) % 4 }
	b := make([]byte, 12, 64)
	b[0] = 'B'
	if order.Uint16([]byte{1, 0}) == 1 {
		b[0] = 'l'
	}
	order.PutUint16(b[2:], 11)
	order.PutUint16(b[6:], uint16(len(name)))
	order.PutUint16(b[8:], uint16(len(secret)))
	b = append(append(b, name...), make([]byte, pad(len(name)))...)
	b = append(append(b, secret...), make([]byte, pad(len(secret)))...)
	head := make([]byte, 8)
	if _, err := c.Write(b); err == nil {
		_, err = io.ReadFull(c, head)
	}
	if err != nil || head[0] != 1 {
		c.Close()
		return nil, errors.New("the X server did not let the listener in")
	}
	if _, err := io.CopyN(io.Discard, c, int64(order.Uint16(head[6:]))*4); err != nil {
		c.Close()
		return nil, err
	}
	return c, nil
}

// next reads one message, whatever its length.
func next(c net.Conn) ([]byte, error) {
	b := make([]byte, 32)
	if _, err := io.ReadFull(c, b); err != nil {
		return nil, err
	}
	const reply, generic = 1, 35
	if k := b[0] & 0x7f; k == reply || k == generic {
		n := int(order.Uint32(b[4:])) * 4
		if n < 0 || n > 1<<22 {
			return nil, errNo
		}
		b = append(b, make([]byte, n)...)
		if _, err := io.ReadFull(c, b[32:]); err != nil {
			return nil, err
		}
	}
	return b, nil
}

// request sends one and, when an answer is due, waits for it.
func request(c net.Conn, op, minor byte, answer bool, body []byte) ([]byte, error) {
	b := make([]byte, 4, 4+len(body))
	b[0], b[1] = op, minor
	order.PutUint16(b[2:], uint16((4+len(body))/4))
	if _, err := c.Write(append(b, body...)); err != nil || !answer {
		return nil, err
	}
	for {
		m, err := next(c)
		if err != nil {
			return nil, err
		}
		switch m[0] {
		case 1:
			return m, nil
		case 0:
			return nil, errNo
		}
	}
}

// on starts hearing. False when the server can't tell where an event comes from: then Bungee could not
// tell its own keys from the person's, and says that it does not listen.
func (l *rawListener) on(events Events) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.conn != nil {
		return true
	}
	c, err := dialX()
	if err != nil {
		return false
	}
	name := "XInputExtension"
	body := make([]byte, 4, 24)
	order.PutUint16(body, uint16(len(name)))
	body = append(append(body, name...), 0)
	const queryExtension = 98
	r, err := request(c, queryExtension, 0, true, body)
	if err != nil || r[8] == 0 {
		c.Close()
		return false
	}
	xi := r[9]
	const queryVersion, queryDevice, selectEvents = 47, 48, 46
	v := make([]byte, 4)
	order.PutUint16(v, 2)
	order.PutUint16(v[2:], 2)
	if r, err = request(c, xi, queryVersion, true, v); err != nil || order.Uint16(r[8:]) < 2 {
		c.Close()
		return false
	}
	if r, err = request(c, xi, queryDevice, true, make([]byte, 4)); err != nil {
		c.Close()
		return false
	}
	test := testDevices(int(order.Uint16(r[8:])), r[32:])
	const allMasters = 1
	m := make([]byte, 16)
	order.PutUint32(m, uint32(l.x.root))
	order.PutUint16(m[4:], 1)
	order.PutUint16(m[8:], allMasters)
	order.PutUint16(m[10:], 1)
	order.PutUint32(m[12:], 1<<rawKeyPress|1<<rawKeyRelease|1<<rawButtonPress|1<<rawButtonRelease|1<<rawMotion)
	if _, err = request(c, xi, selectEvents, false, m); err != nil || len(test) == 0 {
		c.Close()
		return false
	}
	l.conn = c
	go l.hear(c, test, events)
	return true
}

func (l *rawListener) off() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.conn != nil {
		l.conn.Close()
		l.conn = nil
	}
}

func (l *rawListener) hear(c net.Conn, test map[uint16]bool, events Events) {
	for {
		b, err := next(c)
		if err != nil {
			break
		}
		e, ok := parseRaw(b)
		if !ok || (e.Kind == rawKeyPress && e.Flags&rawRepeat != 0) {
			continue
		}
		ours := l.x.sent.ours(e, test[e.Source], nowMs())
		switch e.Kind {
		case rawKeyPress, rawKeyRelease:
			events.Key(l.x.vkOf(e.Detail), e.Kind == rawKeyPress, ours)
		case rawButtonPress, rawButtonRelease:
			// Four to seven are the wheel.
			if e.Detail >= 4 && e.Detail <= 7 {
				if e.Kind == rawButtonPress {
					events.Wheel(ours)
				}
				continue
			}
			events.Button(e.Kind == rawButtonPress, ours, l.x.pointer())
		case rawMotion:
			if !ours {
				events.Moved(false, l.x.pointer())
			}
		}
	}
	// The server went away or was told to stop.
	l.mu.Lock()
	if l.conn == c {
		l.conn = nil
	}
	l.mu.Unlock()
}

// vkOf is the key by its first symbol, in the layout as it was last read.
func (x *xserver) vkOf(code uint32) uint16 {
	x.keyLock.Lock()
	defer x.keyLock.Unlock()
	k := (int(code) - x.first) * x.per
	if k < 0 || k+x.per > len(x.syms) {
		return unknownKey
	}
	for _, s := range x.syms[k : k+x.per] {
		if vk, ok := vkOfSym[keysym(s)]; ok {
			return vk
		}
	}
	return unknownKey
}

// unknownKey is a number no key has, for one that has no name here.
const unknownKey = 0xFFFF
