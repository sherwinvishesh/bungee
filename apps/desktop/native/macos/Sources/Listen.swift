// A listen-only event tap on its own thread. It never blocks or changes
// input: it only reports the person's real key presses, clicks and pointer
// moves, so Bungee can stop on a double Esc and pause in Drive mode.

import AppKit

final class Listener: @unchecked Sendable {
    var port: CFMachPort?
    var loop: CFRunLoop?
    var lastMove = 0.0
    var lastScroll = 0.0
}

let listener = Listener()

private let tapCallback: CGEventTapCallBack = { _, type, event, _ in
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if let p = listener.port { CGEvent.tapEnable(tap: p, enable: true) }
        return Unmanaged.passUnretained(event)
    }
    // Bungee's own synthetic input is not the person's.
    if event.getIntegerValueField(.eventSourceUserData) == BUNGEE_TAG { return Unmanaged.passUnretained(event) }
    let at = nowMs()
    switch type {
    case .keyDown:
        let code = CGKeyCode(event.getIntegerValueField(.keyboardEventKeycode))
        if event.getIntegerValueField(.keyboardEventAutorepeat) != 0 { break }
        // Only the key's name is sent, and only for keys Bungee reacts to. Letters stay private.
        let name = KEY_NAMES[code]
        let reported = name.map { ["escape", "enter", "space", "tab", "backspace", "delete", "up", "down", "left", "right"].contains($0) } ?? false
        emit(["ev": "input", "kind": "key", "key": reported ? name! : "other", "at": at])
    case .leftMouseDown, .rightMouseDown, .otherMouseDown:
        emit(["ev": "input", "kind": "mouse-button", "at": at])
    case .mouseMoved, .leftMouseDragged, .rightMouseDragged:
        if at - listener.lastMove > 100 {
            listener.lastMove = at
            emit(["ev": "input", "kind": "mouse-move", "at": at])
        }
    case .scrollWheel:
        if at - listener.lastScroll > 100 {
            listener.lastScroll = at
            emit(["ev": "input", "kind": "scroll", "at": at])
        }
    default: break
    }
    return Unmanaged.passUnretained(event)
}

/// Starts listening. Returns false when the system does not allow it yet; it never triggers a permission prompt.
func startListening() -> Bool {
    if listener.port != nil { return true }
    guard CGPreflightListenEventAccess() || AXIsProcessTrusted() else { return false }
    let types: [CGEventType] = [.keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown, .mouseMoved,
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

func stopListening() {
    guard let port = listener.port else { return }
    CGEvent.tapEnable(tap: port, enable: false)
    CFMachPortInvalidate(port)
    if let l = listener.loop { CFRunLoopStop(l) }
    listener.port = nil
    listener.loop = nil
}
