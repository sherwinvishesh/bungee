// JSON lines on stdin and stdout, the same as the Mac helper's (apps/desktop/native/macos/Sources/Wire.swift).
//
//	Request:  {"id": 7, "m": "snapshot", "p": {...}}
//	Reply:    {"id": 7, "ok": true, "r": ...}  or  {"id": 7, "ok": false, "e": {"code": "...", "msg": "..."}}
//	Event:    {"ev": "input", ...}
//
// Nothing else is ever written to stdout. Diagnostics go to stderr and never contain screen text,
// field values or clipboard contents.

package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"sync"
	"time"
	"unicode/utf8"
)

type Obj = map[string]any

type Wire struct {
	mu  sync.Mutex
	out io.Writer
}

func (w *Wire) emit(o Obj) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	// Encode ends the line itself.
	if err := enc.Encode(o); err != nil {
		diag("dropped a message that could not be encoded")
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	_, _ = w.out.Write(b.Bytes())
}

func diag(s string) { fmt.Fprintln(os.Stderr, "bungee-helper: "+s) }

// WireError is a failure the caller sees as a DriverError, not as an action receipt.
type WireError struct {
	// Code is one of: timeout, protocol, permission, unsupported, internal.
	Code string
	Msg  string
}

func (e *WireError) Error() string { return e.Msg }

func fail(code, msg string) error { return &WireError{code, msg} }

type Params Obj

func (p Params) str(k string) string { s, _ := p[k].(string); return s }
func (p Params) has(k string) bool   { v, ok := p[k]; return ok && v != nil }
func (p Params) num(k string, or float64) float64 {
	if n, ok := p[k].(float64); ok {
		return n
	}
	return or
}
func (p Params) flag(k string, or bool) bool {
	if b, ok := p[k].(bool); ok {
		return b
	}
	return or
}
func (p Params) obj(k string) Params {
	if o, ok := p[k].(Obj); ok {
		return Params(o)
	}
	return nil
}
func (p Params) list(k string) []any { l, _ := p[k].([]any); return l }
func (p Params) ints(k string) []int {
	var out []int
	for _, v := range p.list(k) {
		if n, ok := v.(float64); ok {
			out = append(out, int(n))
		}
	}
	return out
}

func rectFrom(p Params) (Rect, bool) {
	if p == nil {
		return Rect{}, false
	}
	for _, k := range []string{"x", "y", "width", "height"} {
		if _, ok := p[k].(float64); !ok {
			return Rect{}, false
		}
	}
	return Rect{p.num("x", 0), p.num("y", 0), p.num("width", 0), p.num("height", 0)}, true
}

// fin keeps numbers finite, because JSON has no other, and to two decimals.
func fin(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return math.Round(v*100) / 100
}

func rectJSON(r Rect) Obj {
	return Obj{"x": fin(r.X), "y": fin(r.Y), "width": fin(r.W), "height": fin(r.H)}
}

func clip(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	i := 0
	for at := range s {
		if i == n {
			return s[:at] + "…"
		}
		i++
	}
	return s
}

var started = time.Now()

// nowMs only ever goes forward, whatever is done to the clock.
func nowMs() float64 { return float64(time.Since(started).Microseconds()) / 1000 }

func wallMs() float64 { return float64(time.Now().UnixMilli()) }

func sleepMs(n float64) { time.Sleep(time.Duration(n * float64(time.Millisecond))) }
