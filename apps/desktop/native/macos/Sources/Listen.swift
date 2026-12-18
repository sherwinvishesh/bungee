// A listen-only event tap on its own thread. It never blocks or changes
// input. It does two separate jobs, each switched on by its own request:
//
//   input  reports the person's real key presses, clicks and pointer moves,
//          so Bungee can stop on a double Esc and pause in Drive mode.
//   talk   watches the Option key on its own, from any app, for push-to-talk:
//          "down" when Option alone goes down, "up" when it comes back up, and
//          "cancel" once if any other key, modifier or mouse button joins it
//          (an Option chord or an Option-click, not talk). It never says which
//          other key it was, and holding Option is never reported as input.
//
// The tap runs while either job is on.

import AppKit

final class Listener: @unchecked Sendable {
    private let lock = NSLock()
    var port: CFMachPort?
    var loop: CFRunLoop?
    var lastMove = 0.0
    var lastScroll = 0.0
    private var _input = false
    private var _talk = false
    /// Option went down on its own and has not come back up.
    private var optionHeld = false
    /// Something else joined Option during this hold; "cancel" has been sent.
    private var spoiled = false

    var input: Bool {
        get { lock.lock(); defer { lock.unlock() }; return _input }
        set { lock.lock(); _input = newValue; lock.unlock() }
    }

    var talk: Bool {
        get { lock.lock(); defer { lock.unlock() }; return _talk }
        set {
            lock.lock()
            _talk = newValue
            if !newValue { optionHeld = false; spoiled = false }
            lock.unlock()
        }
    }

    /// What a flagsChanged event means for push-to-talk, if anything.
    func talkFlags(optionKey: Bool, option: Bool, others: Bool) -> String? {
        lock.lock(); defer { lock.unlock() }
        guard _talk else { return nil }
        if optionHeld {
            if !option {
                optionHeld = false
                let wasSpoiled = spoiled
                spoiled = false
                return wasSpoiled ? nil : "up"
            }
            if others && !spoiled { spoiled = true; return "cancel" }
            return nil
        }
        // Only the Option key itself going down starts a hold, never letting go of another modifier.
        if optionKey && option && !others {
            optionHeld = true
            spoiled = false
            return "down"
        }
        return nil
    }

    /// A key or mouse button joined a hold: "cancel", once.
    func talkInterrupted() -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard _talk, optionHeld, !spoiled else { return false }
        spoiled = true
        return true
    }

    /// Where the pointer came to rest. A hand on the mouse jitters a few points; only a real move counts.
    var anchor: CGPoint?
    var lastSeen = 0.0
}

/// Points the pointer must travel from where it rested before it counts as the person moving it.
let MOVE_POINTS: CGFloat = 12

/// Bungee's own bar has the keyboard: typing there is talking to Bungee, not taking over.
func ownHasKeyboard() -> Bool {
    guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier else { return false }
    return ownPids.contains(pid)
}

let listener = Listener()

/// Left and right Option.
private let OPTION_KEYS: Set<Int64> = [58, 61]
private let OTHER_MODIFIERS: CGEventFlags = [.maskCommand, .maskControl, .maskShift, .maskSecondaryFn]

private func emitTalk(_ state: String, _ at: Double) {
    emit(["ev": "talk", "state": state, "at": at])
}

private let tapCallback: CGEventTapCallBack = { _, type, event, _ in
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if let p = listener.port { CGEvent.tapEnable(tap: p, enable: true) }
        return Unmanaged.passUnretained(event)
    }
    // Bungee's own synthetic input is not the person's.
    if event.getIntegerValueField(.eventSourceUserData) == BUNGEE_TAG { return Unmanaged.passUnretained(event) }
    let at = nowMs()
    let input = listener.input
    switch type {
    case .flagsChanged:
        let f = event.flags
        let state = listener.talkFlags(optionKey: OPTION_KEYS.contains(event.getIntegerValueField(.keyboardEventKeycode)),
                                       option: f.contains(.maskAlternate),
                                       others: !f.intersection(OTHER_MODIFIERS).isEmpty)
        if let state { emitTalk(state, at) }
    case .keyDown:
        if listener.talkInterrupted() { emitTalk("cancel", at) }
        guard input else { break }
        let code = CGKeyCode(event.getIntegerValueField(.keyboardEventKeycode))
        if event.getIntegerValueField(.keyboardEventAutorepeat) != 0 { break }
        // Only the key's name is sent, and only for keys Bungee reacts to. Letters stay private.
        let name = KEY_NAMES[code]
        // Esc always counts: twice in a row stops Bungee from anywhere, its own bar included.
        if name != "escape" && ownHasKeyboard() { break }
        let reported = name.map { ["escape", "enter", "space", "tab", "backspace", "delete", "up", "down", "left", "right"].contains($0) } ?? false
        emit(["ev": "input", "kind": "key", "key": reported ? name! : "other", "at": at])
    case .leftMouseDown, .rightMouseDown, .otherMouseDown:
        if listener.talkInterrupted() { emitTalk("cancel", at) }
        guard input else { break }
        // A click on Bungee's own bar (Stop, the talk button) is not taking over the desktop.
        if isOwnAt(event.location) { break }
        emit(["ev": "input", "kind": "mouse-button", "at": at])
    case .mouseMoved, .leftMouseDragged, .rightMouseDragged:
        guard input else { break }
        let p = event.location
        let rested = at - listener.lastSeen > 400
        listener.lastSeen = at
        guard let from = listener.anchor, !rested else { listener.anchor = p; break }
        if hypot(p.x - from.x, p.y - from.y) < MOVE_POINTS { break }
        listener.anchor = p
        if at - listener.lastMove > 100 {
            listener.lastMove = at
            if !isOwnAt(p) { emit(["ev": "input", "kind": "mouse-move", "at": at]) }
        }
    case .scrollWheel:
        if input && at - listener.lastScroll > 100 {
            listener.lastScroll = at
            emit(["ev": "input", "kind": "scroll", "at": at])
        }
    default: break
    }
    return Unmanaged.passUnretained(event)
}

/// Starts the tap if it is not running. False when the system does not allow it yet; it never triggers a permission prompt.
private func startTap() -> Bool {
    if listener.port != nil { return true }
    guard CGPreflightListenEventAccess() || AXIsProcessTrusted() else { return false }
    let types: [CGEventType] = [.keyDown, .flagsChanged, .leftMouseDown, .rightMouseDown, .otherMouseDown, .mouseMoved,
                                .leftMouseDragged, .rightMouseDragged, .scrollWheel]
    let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << CGEventMask($1.rawValue)) }
    guard let port = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .tailAppendEventTap, options: .listenOnly,
                                       eventsOfInterest: mask, callback: tapCallback, userInfo: nil) else { return false }
    listener.port = port
    let ready = DispatchSemaphore(value: 0)
    let t = Thread {
        let src = CFMachPortCreateRunLoopSource(nil, port, 0)
        CFRunLoopAddSource(CFRunLoopGetCurrent(), src, .commonModes)
        CGEvent.tapEnable(tap: port, enable: true)
        listener.loop = CFRunLoopGetCurrent()
        ready.signal()
        CFRunLoopRun()
    }
    t.name = "bungee.listen"
    t.start()
    _ = ready.wait(timeout: .now() + 1)
    return true
}

private func stopTapIfIdle() {
    guard !listener.input, !listener.talk, let port = listener.port else { return }
    CGEvent.tapEnable(tap: port, enable: false)
    CFMachPortInvalidate(port)
    if let l = listener.loop { CFRunLoopStop(l) }
    listener.port = nil
    listener.loop = nil
}

/// Reports the person's input. Returns false when the system does not allow it yet.
func startListening() -> Bool {
    listener.input = true
    if startTap() { return true }
    listener.input = false
    return false
}

func stopListening() {
    listener.input = false
    stopTapIfIdle()
}

/// Watches the Option key for push-to-talk. Returns false when the system does not allow it yet.
func startTalkKey() -> Bool {
    listener.talk = true
    if startTap() { return true }
    listener.talk = false
    return false
}

func stopTalkKey() {
    listener.talk = false
    stopTapIfIdle()
}

/// Input is being reported to Bungee.
var reportingInput: Bool { listener.port != nil && listener.input }
/// The Option key is being watched for push-to-talk.
var watchingTalkKey: Bool { listener.port != nil && listener.talk }
