// X11's numbers for keys (X11/keysymdef.h), by the ones the rest of the helper uses.

package main

import "unicode"

// Keysym has the same shape as the X library's own, so this file needs no Linux.
type keysym = uint32

const symShift = 0xffe1

func symTable() map[uint16]keysym {
	m := map[uint16]keysym{
		vkBack: 0xff08, vkTab: 0xff09, vkReturn: 0xff0d, vkEscape: 0xff1b, 0x20: 0x20,
		0x21: 0xff55, 0x22: 0xff56, 0x23: 0xff57, 0x24: 0xff50, 0x25: 0xff51, 0x26: 0xff52, 0x27: 0xff53, 0x28: 0xff54,
		0x2C: 0xff61, 0x2D: 0xff63, 0x2E: 0xffff, 0x5D: 0xff67,
		vkShift: symShift, vkControl: 0xffe3, vkMenu: 0xffe9, vkLWin: 0xffeb, vkRWin: 0xffec,
		0xBA: ';', 0xBB: '=', 0xBC: ',', 0xBD: '-', 0xBE: '.', 0xBF: '/', 0xC0: '`', 0xDB: '[', 0xDC: '\\', 0xDD: ']', 0xDE: '\'',
		0xAD: 0x1008ff12, 0xAE: 0x1008ff11, 0xAF: 0x1008ff13, 0xB0: 0x1008ff17, 0xB1: 0x1008ff16, 0xB3: 0x1008ff14,
	}
	for c := uint16('A'); c <= 'Z'; c++ {
		m[c] = keysym(c - 'A' + 'a')
	}
	for c := uint16('0'); c <= '9'; c++ {
		m[c] = keysym(c)
	}
	for i := range uint16(20) {
		m[0x70+i] = 0xffbe + keysym(i)
	}
	return m
}

var symCodes = symTable()

// vkOfSym is the way back, for hearing the person: the left and the right key of a pair are one.
var vkOfSym = func() map[keysym]uint16 {
	m := map[keysym]uint16{0xffe2: vkRShift, 0xffe4: vkRCtrl, 0xffea: vkRAlt, 0xffe7: vkLAlt, 0xff8d: vkReturn}
	for vk, s := range symCodes {
		m[s] = vk
	}
	m[symShift], m[0xffe3], m[0xffe9] = vkLShift, vkLCtrl, vkLAlt
	// AltGr writes @ and € on many keyboards. It is not the Alt that is held to talk.
	m[0xfe03] = vkAltGr
	return m
}()

// symOfRune is the symbol for a character. The old Western letters have their own numbers, and all others
// are their Unicode number with a mark.
func symOfRune(r rune) keysym {
	if (r >= 0x20 && r <= 0x7e) || (r >= 0xa0 && r <= 0xff) {
		return keysym(r)
	}
	return 0x01000000 | keysym(r)
}

func isLetter(r rune) bool { return unicode.IsLetter(r) && unicode.ToUpper(r) != unicode.ToLower(r) }
