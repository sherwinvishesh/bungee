// Knowing a control again after the app has drawn it anew. The same rules as the Mac helper's
// (apps/desktop/native/macos/Sources/Again.swift).

package main

// Known is what is remembered of a control: what it is, what it is called, the texts just before and
// just after it, whether it sat in a dialog, and whether it is something a person presses or fills in.
type Known struct {
	Role, Name     string
	Before, After  string
	Dialog, Active bool
}

// sameScreen is whether now is the screen then was, drawn again, and not another one. A press that
// was looked at on one screen must not land on a control of the same name on the next: a dialog that
// was not there, or controls that were not there, mean a new screen. Rows that came or went with the
// same buttons as the others do not, and neither does one button whose label changed in place.
func sameScreen(then, now []Known) bool {
	dialog := func(all []Known) bool {
		for _, k := range all {
			if k.Dialog {
				return true
			}
		}
		return false
	}
	if dialog(now) && !dialog(then) {
		return false
	}
	type kind struct{ role, name string }
	old := map[kind]bool{}
	count := map[string]int{}
	for _, k := range then {
		if k.Active {
			count[k.Role]++
			if k.Name != "" {
				old[kind{k.Role, k.Name}] = true
			}
		}
	}
	fresh := map[kind]bool{}
	for _, k := range now {
		if k.Active {
			count[k.Role]--
			if k.Name != "" && !old[kind{k.Role, k.Name}] {
				fresh[kind{k.Role, k.Name}] = true
			}
		}
	}
	if len(fresh) == 0 {
		return true
	}
	for _, n := range count {
		if n != 0 {
			return false
		}
	}
	return len(fresh) == 1
}

// sameOne is the one control in now that is the control at i in then, or -1 if there is any doubt.
// Counting only what is there now is not enough: of two "Delete" buttons, the one that is left may be
// the other row's.
func sameOne(i int, then, now []Known) int {
	if i < 0 || i >= len(then) || then[i].Name == "" || !sameScreen(then, now) {
		return -1
	}
	was := then[i]
	only := func(alike func(Known) bool) (at int, crowded bool) {
		before, after := 0, 0
		at = -1
		for _, k := range then {
			if alike(k) {
				before++
			}
		}
		for j, k := range now {
			if alike(k) {
				after++
				at = j
			}
		}
		if before != 1 || after != 1 {
			at = -1
		}
		return at, before > 1 || after > 1
	}
	at, crowded := only(func(k Known) bool { return k.Role == was.Role && k.Name == was.Name })
	// Of several with one name, the texts on both sides must be the same: a button may come before its
	// row's text or after it, and the text on one side alone may be the next row's.
	if at < 0 && crowded && (was.Before != "" || was.After != "") {
		at, _ = only(func(k Known) bool { return k == was })
	}
	if at < 0 || now[at].Dialog != was.Dialog {
		return -1
	}
	return at
}
