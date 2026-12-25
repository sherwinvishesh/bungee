// What differs between systems in what Bungee refuses. Everything else is the same rule everywhere.

package main

import (
	"slices"
	"strings"
)

type rules struct {
	// forbidden chords lock the screen, end the session or force apps to quit. The gate refuses them too.
	forbidden []string
	// The system takes nearly every shortcut with the Windows or Super key for itself, and those in taken: they
	// open a menu, a list of windows or another app, and what is typed next goes there. Only the ones in placing
	// are let through. They move the window in front.
	placing, taken []string
	folder         func(string) bool
}

var switching = []string{"alt+tab", "alt+shift+tab", "alt+ctrl+tab", "alt+escape", "alt+shift+escape"}

var rulesFor = map[string]rules{
	"windows": {
		forbidden: []string{"cmd+l", "alt+ctrl+delete", "ctrl+shift+escape"},
		placing:   []string{"cmd+up", "cmd+down", "cmd+left", "cmd+right"},
		taken:     append([]string{"ctrl+escape"}, switching...),
		folder:    windowsFolder,
	},
	"linux": {
		forbidden: append([]string{"cmd+l", "alt+ctrl+l", "alt+ctrl+delete", "alt+ctrl+backspace", "alt+ctrl+escape"}, consoles()...),
		placing:   []string{"cmd+up", "cmd+down", "cmd+left", "cmd+right", "cmd+h"},
		taken:     append([]string{"alt+f1", "alt+f2", "alt+`"}, switching...),
		folder:    linuxFolder,
	},
}

// consoles are Ctrl+Alt with a function key, which leaves the desktop for a text console.
func consoles() []string {
	var out []string
	for i := range 12 {
		out = append(out, "alt+ctrl+f"+itoa(i+1))
	}
	return out
}

func (h *Helper) rules() rules { return rulesFor[h.desk.Kind()] }

func (r rules) takes(c Combo) bool {
	return (c.has("cmd") && !slices.Contains(r.placing, c.Canonical)) || slices.Contains(r.taken, c.Canonical)
}

// windowsFolder is a full path on a drive of this computer. A network path would send the person's sign-in
// to whatever computer it names, and a name with a class id in it opens a part of Windows, not a folder.
func windowsFolder(path string) bool {
	if len(path) < 3 || path[1] != ':' || (path[2] != '\\' && path[2] != '/') {
		return false
	}
	c := path[0] | 0x20
	if c < 'a' || c > 'z' {
		return false
	}
	return !strings.ContainsAny(path[2:], ":*?\"<>|") && !strings.Contains(path, "{") && !strings.ContainsFunc(path, func(r rune) bool { return r < ' ' })
}

func linuxFolder(path string) bool {
	return strings.HasPrefix(path, "/") && !strings.HasPrefix(path, "//") && !strings.ContainsFunc(path, func(r rune) bool { return r < ' ' })
}

// Limits is what a desktop does not let Bungee do, whatever the app. Said plainly, not tried and failed.
type Limits struct {
	NoKeys, NoPointer, NoPictures, NoMoving, NoListening bool
	// Why is one sentence for the person and for the model.
	Why string
}

func (l Limits) refuse() Receipt { return bad("not-supported", l.Why) }
