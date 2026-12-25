// Key names, as the engine writes them, and Windows' numbers for them.

package main

import (
	"slices"
	"strings"
)

const (
	vkBack    = 0x08
	vkTab     = 0x09
	vkReturn  = 0x0D
	vkShift   = 0x10
	vkControl = 0x11
	vkMenu    = 0x12
	vkEscape  = 0x1B
	vkLWin    = 0x5B
	vkRWin    = 0x5C
	vkLShift  = 0xA0
	vkRShift  = 0xA1
	vkLCtrl   = 0xA2
	vkRCtrl   = 0xA3
	vkLAlt    = 0xA4
	vkRAlt    = 0xA5
)

// Letters and digits have the number of their capital in ASCII and are added below.
var keyCodes = map[string]uint16{
	"backspace": vkBack, "tab": vkTab, "enter": vkReturn, "escape": vkEscape, "space": 0x20,
	"pageup": 0x21, "pagedown": 0x22, "end": 0x23, "home": 0x24, "left": 0x25, "up": 0x26, "right": 0x27, "down": 0x28,
	"printscreen": 0x2C, "insert": 0x2D, "delete": 0x2E, "contextmenu": 0x5D,
	";": 0xBA, "=": 0xBB, ",": 0xBC, "-": 0xBD, ".": 0xBE, "/": 0xBF, "`": 0xC0, "[": 0xDB, "\\": 0xDC, "]": 0xDD, "'": 0xDE,
}

// The keys for sound and media belong to the computer, not to an app.
var mediaKeys = map[string]uint16{
	"mute": 0xAD, "volumedown": 0xAE, "volumeup": 0xAF, "nexttrack": 0xB0, "previoustrack": 0xB1, "playpause": 0xB3,
}

var keyNames = map[uint16]string{}

func init() {
	for c := 'a'; c <= 'z'; c++ {
		keyCodes[string(c)] = uint16(c - 'a' + 'A')
	}
	for c := '0'; c <= '9'; c++ {
		keyCodes[string(c)] = uint16(c)
	}
	for i := range 20 {
		keyCodes["f"+itoa(i+1)] = uint16(0x70 + i)
	}
	for n, c := range keyCodes {
		keyNames[c] = n
	}
}

var modifiers = map[string]uint16{"ctrl": vkControl, "alt": vkMenu, "shift": vkShift, "cmd": vkLWin}

// The engine calls the Windows key "cmd", as it does the Mac's.
var keyAliases = map[string]string{
	"command": "cmd", "⌘": "cmd", "meta": "cmd", "super": "cmd", "win": "cmd", "windows": "cmd", "control": "ctrl", "⌃": "ctrl",
	"option": "alt", "opt": "alt", "⌥": "alt", "⇧": "shift", "return": "enter", "esc": "escape", "del": "delete", "ins": "insert",
	"spacebar": "space", "arrowup": "up", "arrowdown": "down", "arrowleft": "left", "arrowright": "right",
	"prtsc": "printscreen", "prtscn": "printscreen", "print": "printscreen", "plus": "=",
}

// Chords that lock the screen, end the session or force apps to quit. Refused here as well as in the gate.
var forbiddenChords = []string{"cmd+l", "alt+ctrl+delete", "ctrl+shift+escape"}

// Shortcuts that Windows takes for itself, whatever app is in front: they open a menu, a list of windows or
// another app, and what is typed next goes there. Only the ones that place the window in front are let through.
var windowPlacing = []string{"cmd+up", "cmd+down", "cmd+left", "cmd+right"}
var switching = []string{"alt+tab", "alt+shift+tab", "alt+ctrl+tab", "alt+escape", "alt+shift+escape", "ctrl+escape"}

func belongsToWindows(c Combo) bool {
	return (c.has("cmd") && !slices.Contains(windowPlacing, c.Canonical)) || slices.Contains(switching, c.Canonical)
}

// extended keys share a scan code with the number pad, and Windows tells them apart by a mark.
var extended = []uint16{0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2C, 0x2D, 0x2E, vkLWin, vkRWin, 0x5D, vkRCtrl, vkRAlt}

type Combo struct {
	Mods      []string
	Key       string
	VK        uint16
	Canonical string
}

func (c Combo) has(mod string) bool { return slices.Contains(c.Mods, mod) }

func parseKeys(raw string) (Combo, bool) {
	s := strings.ToLower(strings.TrimSpace(raw))
	// "ctrl++": the last sign is the key itself.
	if strings.HasSuffix(s, "++") {
		s = strings.TrimSuffix(s, "+") + "plus"
	}
	var c Combo
	for _, p := range strings.FieldsFunc(s, func(r rune) bool { return r == '+' || r == ' ' }) {
		if a, ok := keyAliases[p]; ok {
			p = a
		}
		if _, ok := modifiers[p]; ok {
			if !c.has(p) {
				c.Mods = append(c.Mods, p)
			}
		} else if c.Key != "" {
			return Combo{}, false
		} else {
			c.Key = p
		}
	}
	vk, ok := keyCodes[c.Key]
	if !ok {
		return Combo{}, false
	}
	slices.Sort(c.Mods)
	c.VK = vk
	c.Canonical = strings.Join(append(slices.Clone(c.Mods), c.Key), "+")
	return c, true
}

func press(vk uint16) []Key {
	x := slices.Contains(extended, vk)
	return []Key{{VK: vk, Extended: x}, {VK: vk, Extended: x, Up: true}}
}

// chord is a whole shortcut, from the first key down to the last key up. It is sent in one go, so
// nothing the person types can land in the middle of it and no modifier stays down.
func chord(c Combo) []Key {
	var down, up []Key
	for _, m := range c.Mods {
		k := press(modifiers[m])
		down = append(down, k[0])
		up = append([]Key{k[1]}, up...)
	}
	return append(append(down, press(c.VK)...), up...)
}

// lettersOf turns text into key presses that do not depend on the keyboard's layout, one group for each character.
func lettersOf(text string) [][]Key {
	var out [][]Key
	for _, r := range breaks(text) {
		switch r {
		case '\n':
			out = append(out, press(vkReturn))
		case '\t':
			out = append(out, press(vkTab))
		default:
			var g []Key
			for _, u := range units(string(r)) {
				g = append(g, Key{Char: u}, Key{Char: u, Up: true})
			}
			out = append(out, g)
		}
	}
	return out
}

// While a password field has the focus, only keys that move on from it are sent. Everything else
// would type into it, change it, or paste into it.
var leavingKeys = []string{"tab", "shift+tab", "enter", "escape", "up", "down", "f1", "f5", "f6", "f11"}

func leavesField(c Combo) bool { return slices.Contains(leavingKeys, c.Canonical) }

// Keys that only move the page: how far, and which way. Space, Home and End are not among them: in a text
// field they do something else, and an app in the background does not say what has its cursor.
type pageMove struct {
	sign   float64
	amount int
	toEnd  bool
}

var pageKeys = map[string]pageMove{
	"pagedown": {1, 6, false}, "pageup": {-1, 6, false},
	"ctrl+end": {1, 0, true}, "ctrl+home": {-1, 0, true},
}
