// Push-to-talk on the Alt key: what each report from the keyboard hook means. The same rules as the
// Mac helper has for Option (apps/desktop/native/macos/Sources/TalkKey.swift).
//
//	"down"    Alt alone went down, and this hold may be talk.
//	"up"      it came back up with nothing else joining in: send what was heard.
//	"cancel"  once, when another key, modifier or mouse button joined the hold: drop it.
//
// A hold that can't be talk from the start sends nothing at all.

package main

type TalkKey struct {
	on bool
	// held: Alt went down on its own and has not come back up.
	held bool
	// spoiled: this hold is not talk. Something joined it ("cancel" was sent), or it began blocked (nothing was sent).
	spoiled bool
}

func (t *TalkKey) set(on bool) { *t = TalkKey{on: on} }

// alt is the Alt key itself going down or up. blocked means this hold can't be talk however it goes
// on: another modifier or a mouse button is down already.
func (t *TalkKey) alt(down, blocked bool) string {
	if !t.on {
		return ""
	}
	if t.held {
		if down {
			return ""
		}
		was := t.spoiled
		t.held, t.spoiled = false, false
		if was {
			return ""
		}
		return "up"
	}
	if !down || blocked {
		// A blocked hold is still a hold: letting go of the other key does not turn it into talk.
		t.held, t.spoiled = down, down
		return ""
	}
	t.held = true
	return "down"
}

// joined: another key, modifier or mouse button. True once for a hold, for "cancel".
func (t *TalkKey) joined() bool {
	if !t.on || !t.held || t.spoiled {
		return false
	}
	t.spoiled = true
	return true
}
