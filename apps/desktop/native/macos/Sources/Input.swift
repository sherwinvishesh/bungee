// Synthetic keyboard and mouse events. Every one carries Bungee's tag so the
// listener can tell them from the person's own input.

import AppKit
import Carbon.HIToolbox

/// "BUNG" in ASCII. Written into each event's source user-data field.
let BUNGEE_TAG: Int64 = 0x4255_4E47

let KEYCODES: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14,
    "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27,
    "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "enter": 36, "l": 37, "j": 38, "'": 39,
    "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "tab": 48, "space": 49, "`": 50,
    "backspace": 51, "escape": 53, "f17": 64, "f18": 79, "f19": 80, "f20": 90, "f5": 96, "f6": 97, "f7": 98, "f3": 99,
    "f8": 100, "f9": 101, "f11": 103, "f13": 105, "f16": 106, "f14": 107, "f10": 109, "f12": 111, "f15": 113,
    "home": 115, "pageup": 116, "delete": 117, "f4": 118, "end": 119, "f2": 120, "pagedown": 121, "f1": 122,
    "left": 123, "right": 124, "down": 125, "up": 126,
]

let KEY_NAMES: [CGKeyCode: String] = Dictionary(uniqueKeysWithValues: KEYCODES.map { ($0.value, $0.key) })

let MOD_FLAGS: [String: CGEventFlags] = [
    "cmd": .maskCommand, "shift": .maskShift, "alt": .maskAlternate, "ctrl": .maskControl, "fn": .maskSecondaryFn,
]

/// Chords that end the session or force-quit apps. Refused here as well as in the gate.
let FORBIDDEN_CHORDS: Set<String> = ["cmd+ctrl+q", "cmd+shift+q", "alt+cmd+shift+q", "alt+cmd+escape", "cmd+ctrl+power", "alt+cmd+power", "cmd+ctrl+alt+power"]

struct Combo {
    let flags: CGEventFlags
    let key: CGKeyCode
    let canonical: String
}

/// The keys for sound and media, by the numbers macOS gives them (NX_KEYTYPE in IOKit's ev_keymap.h).
let MEDIA_KEYS: [String: Int] = ["volumeup": 0, "volumedown": 1, "mute": 7, "playpause": 16, "nexttrack": 17, "previoustrack": 18]

/// These belong to the Mac, not to an app, so they work whatever is in front.
func pressMediaKey(_ code: Int) -> Bool {
    for down in [true, false] {
        let state = down ? 0xA : 0xB
        guard let e = NSEvent.otherEvent(with: .systemDefined, location: .zero, modifierFlags: NSEvent.ModifierFlags(rawValue: UInt(state << 8)),
                                         timestamp: 0, windowNumber: 0, context: nil, subtype: 8, data1: (code << 16) | (state << 8), data2: -1)?.cgEvent else { return false }
        post(e, pid: nil)
    }
    return true
}

func parseKeys(_ raw: String) -> Combo? {
    let aliases = ["command": "cmd", "⌘": "cmd", "meta": "cmd", "super": "cmd", "win": "cmd", "control": "ctrl", "⌃": "ctrl",
                   "option": "alt", "opt": "alt", "⌥": "alt", "⇧": "shift", "return": "enter", "esc": "escape",
                   "del": "delete", "spacebar": "space", "arrowup": "up", "arrowdown": "down", "arrowleft": "left", "arrowright": "right"]
    let parts = raw.lowercased().split(whereSeparator: { $0 == "+" || $0 == " " }).map { aliases[String($0)] ?? String($0) }
    var flags: CGEventFlags = []
    var mods: [String] = []
    var key: String?
    for p in parts {
        if let f = MOD_FLAGS[p] { flags.insert(f); mods.append(p) } else { key = p }
    }
    guard let k = key, let code = KEYCODES[k] else { return nil }
    return Combo(flags: flags, key: code, canonical: (mods.sorted() + [k]).joined(separator: "+"))
}

let eventSource: CGEventSource? = {
    let s = CGEventSource(stateID: .privateState)
    s?.userData = BUNGEE_TAG
    return s
}()

var mouseHeld: CGMouseButton?
var lastPostPid: pid_t?

/// Delivers an event: to one process when `pid` is set (the pointer and focus stay where they are), otherwise as if from the hardware.
func post(_ e: CGEvent, pid: pid_t?) {
    e.setIntegerValueField(.eventSourceUserData, value: BUNGEE_TAG)
    if let pid { e.postToPid(pid) } else { e.post(tap: .cghidEventTap) }
}

func pressKey(_ c: Combo, pid: pid_t?) {
    guard let down = CGEvent(keyboardEventSource: eventSource, virtualKey: c.key, keyDown: true),
          let up = CGEvent(keyboardEventSource: eventSource, virtualKey: c.key, keyDown: false) else { return }
    down.flags = c.flags
    up.flags = c.flags
    post(down, pid: pid)
    usleep(8_000)
    post(up, pid: pid)
}

/// `real-keys`: text up to this long goes out one key press per character. A page may take one character per key.
let ONE_BY_ONE_MAX = 200

/// Types text with Unicode key events, which do not depend on the keyboard layout.
func typeText(_ text: String, pid: pid_t?) {
    var chunk: [UniChar] = []
    let single = trying.contains("real-keys") && text.count <= ONE_BY_ONE_MAX
    func flush() {
        guard !chunk.isEmpty,
              let down = CGEvent(keyboardEventSource: eventSource, virtualKey: 0, keyDown: true),
              let up = CGEvent(keyboardEventSource: eventSource, virtualKey: 0, keyDown: false) else { chunk = []; return }
        down.flags = []
        up.flags = []
        chunk.withUnsafeBufferPointer { b in
            down.keyboardSetUnicodeString(stringLength: b.count, unicodeString: b.baseAddress)
            up.keyboardSetUnicodeString(stringLength: b.count, unicodeString: b.baseAddress)
        }
        post(down, pid: pid)
        post(up, pid: pid)
        chunk = []
        usleep(4_000)
    }
    for ch in text {
        if ch == "\n" || ch == "\r\n" || ch == "\r" {
            flush(); pressKey(Combo(flags: [], key: 36, canonical: "enter"), pid: pid)
        } else if ch == "\t" {
            flush(); pressKey(Combo(flags: [], key: 48, canonical: "tab"), pid: pid)
        } else {
            let units = Array(String(ch).utf16)
            if chunk.count + units.count > 16 { flush() }
            chunk.append(contentsOf: units)
            if single { flush() }
        }
    }
    flush()
}

func clickAt(_ p: CGPoint, right: Bool, count: Int) {
    let downType: CGEventType = right ? .rightMouseDown : .leftMouseDown
    let upType: CGEventType = right ? .rightMouseUp : .leftMouseUp
    let button: CGMouseButton = right ? .right : .left
    if let move = CGEvent(mouseEventSource: eventSource, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: button) {
        post(move, pid: nil)
        usleep(15_000)
    }
    for i in 1...max(1, min(2, count)) {
        guard let d = CGEvent(mouseEventSource: eventSource, mouseType: downType, mouseCursorPosition: p, mouseButton: button),
              let u = CGEvent(mouseEventSource: eventSource, mouseType: upType, mouseCursorPosition: p, mouseButton: button) else { return }
        d.setIntegerValueField(.mouseEventClickState, value: Int64(i))
        u.setIntegerValueField(.mouseEventClickState, value: Int64(i))
        mouseHeld = button
        post(d, pid: nil)
        usleep(20_000)
        post(u, pid: nil)
        mouseHeld = nil
        usleep(30_000)
    }
}

/// Carries something from one point to another with the left button held: down, a wait so that no app
/// takes it for a click, the way there in small steps, a pause over the place, and up. Stops at once,
/// and says so, when the button is let go from outside (releaseAll).
func dragFrom(_ a: CGPoint, to b: CGPoint) -> Bool {
    func send(_ type: CGEventType, _ p: CGPoint) {
        guard let e = CGEvent(mouseEventSource: eventSource, mouseType: type, mouseCursorPosition: p, mouseButton: .left) else { return }
        if type != .mouseMoved { e.setIntegerValueField(.mouseEventClickState, value: 1) }
        post(e, pid: nil)
    }
    send(.mouseMoved, a)
    usleep(40_000)
    mouseHeld = .left
    dragging = true
    defer { dragging = false }
    send(.leftMouseDown, a)
    usleep(140_000)
    let steps = max(12, min(40, Int(hypot(b.x - a.x, b.y - a.y) / 12)))
    for i in 1...steps {
        guard mouseHeld != nil else { return false }
        // Slow at both ends, as a hand is.
        let t = Double(i) / Double(steps)
        let k = CGFloat(t * t * (3 - 2 * t))
        send(.leftMouseDragged, CGPoint(x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k))
        usleep(12_000)
    }
    // An app decides where a drop goes from the last moves over the place.
    for _ in 0..<3 {
        guard mouseHeld != nil else { return false }
        send(.leftMouseDragged, b)
        usleep(45_000)
    }
    guard mouseHeld != nil else { return false }
    send(.leftMouseUp, b)
    mouseHeld = nil
    usleep(60_000)
    return true
}

func scrollAt(_ p: CGPoint?, dx: Int32, dy: Int32) {
    if let p, let move = CGEvent(mouseEventSource: eventSource, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left) {
        post(move, pid: nil)
        usleep(15_000)
    }
    if let e = CGEvent(scrollWheelEvent2Source: eventSource, units: .line, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) {
        post(e, pid: nil)
    }
}

/// Something is being carried with the button held.
var dragging = false

/// Lets go of anything Bungee might be holding down.
func releaseAll() {
    let pos = CGEvent(source: nil)?.location ?? .zero
    if let b = mouseHeld {
        // Letting go in the middle of a carry would drop the thing wherever the pointer is, a place
        // nobody chose. Escape first: an app that follows the system's rules puts it back.
        if dragging, let down = CGEvent(keyboardEventSource: eventSource, virtualKey: 53, keyDown: true), let up = CGEvent(keyboardEventSource: eventSource, virtualKey: 53, keyDown: false) {
            post(down, pid: nil)
            post(up, pid: nil)
            usleep(30_000)
        }
        let t: CGEventType = b == .right ? .rightMouseUp : .leftMouseUp
        if let u = CGEvent(mouseEventSource: eventSource, mouseType: t, mouseCursorPosition: pos, mouseButton: b) { post(u, pid: nil) }
        mouseHeld = nil
    }
    for code: CGKeyCode in [55, 56, 58, 59, 63] {
        if let up = CGEvent(keyboardEventSource: eventSource, virtualKey: code, keyDown: false) {
            up.flags = []
            post(up, pid: nil)
            if let pid = lastPostPid { post(up, pid: pid) }
        }
    }
}
