// Carrying out one action. Accessibility actions come first: they work on
// apps in the background and never move the pointer. Events are the fallback,
// sent to the app's process in Background mode and as hardware input in Drive mode.

import AppKit
import ApplicationServices
import Carbon.HIToolbox

struct Receipt {
    var ok: Bool
    var delivered: String
    var reason: String?
    var detail: String?
    var created: [String: Any]?

    static func good(_ via: String) -> Receipt { Receipt(ok: true, delivered: via) }
    static func bad(_ reason: String, _ detail: String) -> Receipt { Receipt(ok: false, delivered: "none", reason: reason, detail: detail) }
}

func receiptJSON(_ r: Receipt, started: Double) -> [String: Any] {
    var d: [String: Any] = ["ok": r.ok, "delivered": r.delivered, "elapsedMs": nowMs() - started]
    if let x = r.reason { d["reason"] = x }
    if let x = r.detail { d["detail"] = x }
    if let x = r.created { d["created"] = x }
    return d
}

func center(_ el: AXUIElement) -> CGPoint? {
    guard let f = axFrame(el), f.width > 0, f.height > 0 else { return nil }
    return CGPoint(x: f.midX, y: f.midY)
}

/// Where to click something that may still be moving: a panel sliding into place, a list settling
/// after a scroll. Its place is read until two readings a moment apart agree, for at most 0.6 s.
/// Without the switch, its place right now.
func restingCenter(_ el: AXUIElement) -> CGPoint? {
    guard var c = center(el) else { return nil }
    guard trying.contains("still-first") else { return c }
    let end = nowMs() + 600
    while nowMs() < end {
        usleep(60_000)
        guard let next = center(el) else { return nil }
        if abs(next.x - c.x) <= 1 && abs(next.y - c.y) <= 1 { return next }
        c = next
    }
    return c
}

func isOwnAt(_ p: CGPoint) -> Bool {
    var hit: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &hit) == .success,
          let el = hit, let pid = axPid(el) else { return false }
    return ownPids.contains(pid)
}

/// The app whose window is on top at a point: by accessibility, then by the window list.
func ownerAt(_ p: CGPoint) -> pid_t? {
    var hit: AXUIElement?
    if AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &hit) == .success,
       let el = hit, let pid = axPid(el) { return pid }
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
    for w in list {
        guard (w[kCGWindowLayer as String] as? NSNumber)?.intValue ?? -1 >= 0,
              ((w[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1) > 0,
              let b = w[kCGWindowBounds as String] as? NSDictionary,
              let r = CGRect(dictionaryRepresentation: b), r.contains(p) else { continue }
        return (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value
    }
    return nil
}

/// A click at a point is for one app. Nothing is sent if another app's window is on top there.
func pointBelongs(_ p: CGPoint, to pid: pid_t?) -> Receipt? {
    guard let pid else { return nil }
    guard let owner = ownerAt(p) else { return .bad("target-changed", "Bungee could not tell which app is at that point.") }
    return owner == pid ? nil : .bad("target-changed", "Another app's window is over that point.")
}

func perform(_ el: AXUIElement, _ action: String) -> AXError { AXUIElementPerformAction(el, action as CFString) }

/// Whether a press reached the control. An app that puts up a dialog, or is slow, does not answer in
/// time although it took the press. Pressing again would do it twice, so no answer counts as pressed,
/// and the next look at the screen shows what came of it.
func pressReached(_ e: AXError) -> Bool { e == .success || e == .cannotComplete }
/// A control that was there a moment ago and is gone at the press was taken away by it, like the Delete of a row.
/// That counts as pressed too: looking for it again would find, and press, whatever moved into its place.
func pressed(_ el: AXUIElement) -> Bool { let there = axStr(el, "AXRole") != nil, e = perform(el, "AXPress"); return pressReached(e) || (there && e == .invalidUIElement) }

/// The app that has the keyboard right now, Bungee included. Unlike frontApp(), this never
/// stands in the app the person was using for Bungee, so "already in front" means it.
func activePid() -> pid_t? {
    if AXIsProcessTrusted(), let el = axEl(AXUIElementCreateSystemWide(), "AXFocusedApplication"), let pid = axPid(el) { return pid }
    return NSWorkspace.shared.frontmostApplication?.processIdentifier
}

/// Brings an app to the front: through accessibility first, then by asking the workspace.
func activate(pid: pid_t) -> Bool {
    if activePid() == pid { return true }
    let appEl = AXUIElementCreateApplication(pid)
    _ = AXUIElementSetAttributeValue(appEl, "AXFrontmost" as CFString, kCFBooleanTrue)
    for _ in 0..<15 {
        if activePid() == pid { return true }
        usleep(20_000)
    }
    guard let app = NSRunningApplication(processIdentifier: pid) else { return false }
    _ = app.activate(options: [])
    for _ in 0..<15 {
        if activePid() == pid { return true }
        usleep(20_000)
    }
    if let url = app.bundleURL {
        let sem = DispatchSemaphore(value: 0)
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.activates = true
        NSWorkspace.shared.openApplication(at: url, configuration: cfg) { _, _ in sem.signal() }
        _ = sem.wait(timeout: .now() + 2)
        // Moving to another desktop is animated, and the app is in front only at the end of it.
        for _ in 0..<50 {
            if activePid() == pid { return true }
            usleep(20_000)
        }
    }
    return activePid() == pid
}

/// Why an app did not get the keyboard, in words the model can act on. With the keyboard in Bungee's own bar
/// the app has not stopped answering: the person is using the bar, and waiting is the thing to do.
func notInFront(_ done: String) -> Receipt {
    if let has = activePid(), ownPids.contains(has) {
        return .bad("target-changed", "Bungee's own bar has the keyboard because the person is using it, so \(done). The app is working: wait a moment and try again.")
    }
    return .bad("target-changed", "The app did not come to the front, so \(done).")
}

/// Keys that put something into a field or take it out, as typing does. Enter, Tab, Esc, the arrows and shortcuts do not.
func entersText(_ c: Combo) -> Bool {
    if c.flags.contains(.maskCommand) || c.flags.contains(.maskControl) { return false }
    let key = c.canonical.split(separator: "+").last.map(String.init) ?? ""
    return key.count == 1 || ["space", "backspace", "delete"].contains(key)
}

func typingBlocked(_ el: AXUIElement?) -> Bool {
    if IsSecureEventInputEnabled() { return true }
    if let el, axStr(el, "AXSubrole") == "AXSecureTextField" || axStr(el, "AXRole") == "AXSecureTextField" { return true }
    return false
}

/// Some apps answer "done" to a press on a control that never said it could be pressed, and nothing happens.
func offersPress(_ el: AXUIElement, pid: pid_t, drive: Bool) -> Bool { !trying.contains("true-press") || canPress(el, pid: pid, drive: drive) }

/// Whether a control can be pressed without the real pointer. In an app that was just asked to describe its
/// pages in full, it may say so only a moment from now. With the pointer allowed there is no need to wait.
func canPress(_ el: AXUIElement, pid: pid_t, drive: Bool) -> Bool {
    if axActions(el).contains("AXPress") { return true }
    if drive { return false }
    while woken.stillWaking(pid) > 0 {
        usleep(60_000)
        if axActions(el).contains("AXPress") { return true }
    }
    return false
}

/// A click in a text field puts the caret there, and that needs no pointer. True when the field says it has it.
func focusInstead(_ el: AXUIElement, role: String) -> Bool {
    guard ["textfield", "textarea", "searchfield"].contains(role), axSettable(el, "AXFocused"),
          AXUIElementSetAttributeValue(el, "AXFocused" as CFString, kCFBooleanTrue) == .success else { return false }
    for _ in 0..<10 {
        if axBoolean(el, "AXFocused") == true { return true }
        usleep(20_000)
    }
    return false
}

/// A click on a row of a list, or on what is written in it, chooses that row and no other. A list whose
/// rows can be chosen by name needs no pointer for it. True when the row says it is chosen.
func chooseRowInstead(_ el: AXUIElement) -> Bool {
    var at: AXUIElement? = el
    var row: AXUIElement?
    for _ in 0..<5 {
        guard let cur = at else { return false }
        let role = axStr(cur, "AXRole") ?? ""
        // Something in the row that does a thing of its own is not the row.
        if row == nil, axActions(cur).contains("AXPress") { return false }
        if row == nil, role == "AXRow" { row = cur }
        if let row, role == "AXTable" || role == "AXOutline" || role == "AXList" {
            guard axSettable(cur, "AXSelectedRows"),
                  AXUIElementSetAttributeValue(cur, "AXSelectedRows" as CFString, [row] as CFArray) == .success else { return false }
            for _ in 0..<15 {
                if axBoolean(row, "AXSelected") == true { return true }
                usleep(20_000)
            }
            return false
        }
        at = axEl(cur, "AXParent")
    }
    return false
}

/// Presses with the real pointer what can't be pressed through accessibility.
func pointerPress(_ el: AXUIElement, pid: pid_t, drive: Bool) -> Receipt {
    // A control that has gone has no place. Saying so comes before asking for the real pointer.
    guard let c = restingCenter(el) else { return .bad("target-gone", "The control has no place on the screen to click.") }
    guard drive else { return .bad("background-not-possible", "This control needs the real pointer.") }
    if isOwnAt(c) { return .bad("own-window", "A Bungee window is in the way.") }
    _ = activate(pid: pid)
    // Nothing is clicked where another app's window lies on top.
    if let covered = pointBelongs(c, to: pid) { return covered }
    return clickAt(c, right: false, count: 1, for: pid) ?? .good("event-global")
}

func act(_ p: Params) throws -> [String: Any] {
    let started = nowMs()
    takeTrying(p)
    guard AXIsProcessTrusted() else { return receiptJSON(.bad("permission-missing", "Accessibility permission is not granted."), started: started) }
    // Keys sent while the screen is locked would land in the password field. Checked here as well as in the engine.
    if screenLocked() { return receiptJSON(.bad("screen-locked", "The screen is locked."), started: started) }
    // Stopped after this was asked for and before its turn came.
    actionStops = p[STOPS_AT_READ] as? Int ?? stops.count
    if stops.count != actionStops { return receiptJSON(.bad("paused", "Stopped before it was done."), started: started) }
    guard let a = p.obj("action"), let kind = a.str("kind") else { throw HelperError(code: "protocol", msg: "act needs an action") }
    let drive = p.str("mode") == "drive"
    armQuietWatch(pid: actionPid(a))
    // A menu stays listed only until something else is done.
    let shown = menuShown
    menuShown = nil
    let r = doAct(kind, a, drive: drive)
    if !r.ok, menuShown == nil { menuShown = shown }
    if !r.ok { armQuietWatch(pid: nil) }
    return receiptJSON(r, started: started)
}

/// Actions that do one thing. If the control went away before it happened, trying again can't do it twice.
let ONE_THING: Set<String> = ["press", "click", "setChecked", "focus"]

func withTarget(_ a: Params, _ body: (AXUIElement, pid_t, String) -> Receipt) -> Receipt {
    var r = withTargetOnce(a, body)
    guard trying.contains("find-again"), ONE_THING.contains(a.str("kind") ?? "") else { return r }
    for _ in 0..<2 where r.reason == "target-gone" { r = withTargetOnce(a, body) }
    return r
}

private func withTargetOnce(_ a: Params, _ body: (AXUIElement, pid_t, String) -> Receipt) -> Receipt {
    switch resolve(a.obj("target")) {
    case .gone: return .bad("target-gone", "That element is no longer on the screen.")
    case .changed(let why): return .bad("target-changed", why)
    case .own: return .bad("own-window", "Bungee does not act on its own windows.")
    case .ok(let el, let pid, let role):
        lastPostPid = pid
        return body(el, pid, role)
    }
}

/// The app an action will reach, as far as can be told before acting.
func actionPid(_ a: Params) -> pid_t? {
    if let t = a.obj("target"), let sid = t.str("snapshotId"), let snap = snapshots.get(sid) { return snap.pid }
    switch a.str("kind") ?? "" {
    case "openApp", "openPath", "openUrl", "setClipboard": return nil
    case "activateApp", "quitApp": return runningApp(a.str("appId") ?? "")?.processIdentifier
    case "closeWindow", "moveWindow", "restoreWindow": return a.str("window").flatMap { findWindow($0)?.1 }
    default: return implicitPid(a.str("appId"))
    }
}

/// The app an action without a target is meant for: the one Bungee looked at last.
func implicitPid(_ appId: String?) -> pid_t? {
    // A named app that is gone gets nothing: the keys are not sent to some other app instead.
    if let id = appId { return runningApp(id)?.processIdentifier }
    if let pid = snapshots.lastPid, pid > 0 { return pid }
    return frontApp()?.processIdentifier
}

func doAct(_ kind: String, _ a: Params, drive: Bool) -> Receipt {
    switch kind {
    case "press":
        return withTarget(a) { el, pid, role in
            if let listed = showMenu(el, pid: pid) { return listed }
            willChoose(el, pid: pid)
            if !drive && (focusInstead(el, role: role) || chooseRowInstead(el)) { return .good("accessibility") }
            if offersPress(el, pid: pid, drive: drive) && pressed(el) { return .good("accessibility") }
            return pointerPress(el, pid: pid, drive: drive)
        }

    case "click":
        let right = a.str("button") == "right"
        let count = a.int("count") ?? 1
        if a.obj("target") != nil {
            return withTarget(a) { el, pid, role in
                if !right, let listed = showMenu(el, pid: pid) { return listed }
                if count == 1 {
                    if !right { willChoose(el, pid: pid) }
                    if !right && !drive && (focusInstead(el, role: role) || chooseRowInstead(el)) { return .good("accessibility") }
                    if !right && canPress(el, pid: pid, drive: drive) && pressed(el) { return .good("accessibility") }
                    if right && axActions(el).contains("AXShowMenu") && perform(el, "AXShowMenu") == .success { return .good("accessibility") }
                }
                guard drive else { return .bad("background-not-possible", "This click needs the real pointer.") }
                guard let c = restingCenter(el) else { return .bad("target-gone", "The element has no position on screen.") }
                if isOwnAt(c) { return .bad("own-window", "A Bungee window is in the way.") }
                _ = activate(pid: pid)
                if let covered = pointBelongs(c, to: pid) { return covered }
                return clickAt(c, right: right, count: count, for: pid) ?? .good("event-global")
            }
        }
        guard let pt = a.obj("point"), let x = pt.num("x"), let y = pt.num("y") else { return .bad("not-supported", "A click needs a target or a point.") }
        let point = CGPoint(x: x, y: y)
        if isOwnAt(point) { return .bad("own-window", "A Bungee window is at that point.") }
        var wantPid: pid_t? = nil
        if let id = a.str("appId") {
            guard let app = runningApp(id) else { return .bad("target-gone", "That app is not running any more.") }
            wantPid = app.processIdentifier
        }
        if drive, let pid = wantPid { _ = activate(pid: pid) }
        if let refused = pointBelongs(point, to: wantPid) { return refused }
        if !drive {
            var hit: AXUIElement?
            if count == 1, !right,
               AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(x), Float(y), &hit) == .success,
               let el = hit, canPress(el, pid: axPid(el) ?? 0, drive: drive), pressed(el) {
                return .good("accessibility")
            }
            return .bad("background-not-possible", "Clicking at a point needs the real pointer.")
        }
        return clickAt(point, right: right, count: count, for: wantPid) ?? .good("event-global")

    case "focus":
        return withTarget(a) { el, _, _ in
            AXUIElementSetAttributeValue(el, "AXFocused" as CFString, kCFBooleanTrue) == .success
                ? .good("accessibility") : .bad("not-supported", "This element cannot take focus.")
        }

    case "setValue":
        let value = a.str("value") ?? ""
        return withTarget(a) { el, pid, role in
            if role == "securefield" { return .bad("secure-field", "Bungee does not type into password fields.") }
            if role == "slider" || role == "stepper" { return setRange(el, pid: pid, to: value, drive: drive) }
            // Focus first, as a click would, so a key pressed next (Enter in an address bar) reaches this field.
            // In a background app this moves that app's own focus only; nothing comes to the front.
            if axSettable(el, "AXFocused") { _ = AXUIElementSetAttributeValue(el, "AXFocused" as CFString, kCFBooleanTrue) }
            if let r = setDate(el, to: value) { return r }
            let before = trying.contains("real-keys") ? axStr(el, "AXValue") : nil
            if axSettable(el, "AXValue") && AXUIElementSetAttributeValue(el, "AXValue" as CFString, value as CFString) == .success {
                if drive, let before, ignoredValue(el, value, before: before), let typed = typeInstead(el, value, pid: pid) { return typed }
                return .good("accessibility")
            }
            guard drive else { return .bad("background-not-possible", "This field only takes typed keys.") }
            if typingBlocked(el) { return .bad("secure-field", "Secure typing is on. Bungee will not type now.") }
            _ = activate(pid: pid)
            _ = AXUIElementSetAttributeValue(el, "AXFocused" as CFString, kCFBooleanTrue)
            guard activePid() == pid else { return notInFront("nothing was typed") }
            pressKey(parseKeys("cmd+a")!, pid: nil)
            return typeText(value, pid: nil, into: pid) ?? .good("event-global")
        }

    case "type":
        let text = a.str("text") ?? ""
        func typeInto(_ el: AXUIElement?, pid: pid_t) -> Receipt {
            if typingBlocked(el) { return .bad("secure-field", "Secure typing is on, or a password field has focus. Bungee will not type now.") }
            lastPostPid = pid
            if let el, !text.contains("\n") {
                let before = axStr(el, "AXValue")
                // Asked is not done: some apps (Chromium pages among them) accept the selected text and ignore it.
                if axSettable(el, "AXSelectedText"),
                   AXUIElementSetAttributeValue(el, "AXSelectedText" as CFString, text as CFString) == .success,
                   valueChanged(el, from: before) {
                    return .good("accessibility")
                }
                // In the background, the whole value with the selection replaced. In Drive mode real keys
                // come next instead, so the app's own undo knows about the typing.
                if !drive, let before, axSettable(el, "AXValue"), let range = axRangeOf(axGet(el, "AXSelectedTextRange")) {
                    let ns = before as NSString
                    let loc = min(max(0, range.location), ns.length)
                    let len = min(max(0, range.length), ns.length - loc)
                    let next = ns.replacingCharacters(in: NSRange(location: loc, length: len), with: text)
                    if AXUIElementSetAttributeValue(el, "AXValue" as CFString, next as CFString) == .success, valueChanged(el, from: before) {
                        var caret = CFRange(location: loc + (text as NSString).length, length: 0)
                        if let v = AXValueCreate(.cfRange, &caret) { _ = AXUIElementSetAttributeValue(el, "AXSelectedTextRange" as CFString, v) }
                        return .good("accessibility")
                    }
                }
            }
            if drive {
                _ = activate(pid: pid)
                return typeText(text, pid: nil, into: pid) ?? .good("event-global")
            }
            return typeText(text, pid: pid, into: pid) ?? .good("event-to-app")
        }
        if a.obj("target") != nil {
            return withTarget(a) { el, pid, role in
                if role == "securefield" { return .bad("secure-field", "Bungee does not type into password fields.") }
                _ = AXUIElementSetAttributeValue(el, "AXFocused" as CFString, kCFBooleanTrue)
                if let r = setDate(el, to: text) { return r }
                return typeInto(el, pid: pid)
            }
        }
        guard let pid = implicitPid(a.str("appId")) else { return .bad("target-gone", "No app to type into.") }
        if ownPids.contains(pid) { return .bad("own-window", "Bungee does not type into its own windows.") }
        return typeInto(axEl(AXUIElementCreateApplication(pid), "AXFocusedUIElement"), pid: pid)

    case "key":
        if let media = MEDIA_KEYS[(a.str("combo") ?? "").lowercased()] {
            return pressMediaKey(media) ? .good("event-global") : .bad("not-supported", "That key could not be pressed.")
        }
        guard let combo = parseKeys(a.str("combo") ?? "") else { return .bad("not-supported", "Unknown key \"\(a.str("combo") ?? "")\".") }
        if FORBIDDEN_CHORDS.contains(combo.canonical) { return .bad("not-supported", "Bungee never sends that key combination.") }
        guard let pid = implicitPid(a.str("appId")) else { return .bad("target-gone", "No app to send keys to.") }
        if ownPids.contains(pid) { return .bad("own-window", "Bungee does not send keys to its own windows.") }
        lastPostPid = pid
        if entersText(combo), typingBlocked(axEl(AXUIElementCreateApplication(pid), "AXFocusedUIElement")) {
            return .bad("secure-field", "Secure typing is on, or a password field has focus. Bungee will not press that key now.")
        }
        if drive {
            // Sent to whatever has the keyboard, so the app it is for has to be in front.
            guard activate(pid: pid) else { return notInFront("no key was pressed") }
            pressKey(combo, pid: nil)
            return .good("event-global")
        }
        // An app in the background has no key window, so it may drop a posted shortcut.
        // Its own menu command for that shortcut works either way.
        if NSRunningApplication(processIdentifier: pid)?.isActive != true {
            switch pressMenuShortcut(combo, pid: pid) {
            case .pressed(let title):
                var r = Receipt.good("accessibility")
                r.detail = "Chose \(title) from the app's menu."
                return r
            case .unavailable(let title):
                // Commands for the focused document are greyed out while the app is in the background.
                return .bad("background-not-possible", "\(title.isEmpty ? "That command" : title) is greyed out while the app is in the background.")
            case .notFound:
                break
            }
        }
        // Page keys move the page. A posted key reaches only the part of the page that has focus,
        // and a window in the background drops it, but the page itself can still be moved.
        if let page = PAGE_KEYS[combo.canonical], !focusTakesKeys(pid: pid),
           let win = axEl(AXUIElementCreateApplication(pid), "AXFocusedWindow") ?? axEl(AXUIElementCreateApplication(pid), "AXMainWindow"),
           revealScroll(in: win, vertical: true, sign: page.sign, amount: page.amount, toEnd: page.toEnd) {
            return .good("accessibility")
        }
        pressKey(combo, pid: pid)
        return .good("event-to-app")

    case "scroll":
        let dir = a.str("direction") ?? "down"
        let amount = max(1, min(20, a.int("amount") ?? 3))
        let sign: Double = (dir == "down" || dir == "right") ? 1 : -1
        let vertical = dir == "up" || dir == "down"
        func viaScrollBar(_ start: AXUIElement) -> Bool {
            var el: AXUIElement? = start
            for _ in 0..<8 {
                guard let cur = el else { return false }
                if axStr(cur, "AXRole") == "AXScrollArea",
                   let bar = axEl(cur, vertical ? "AXVerticalScrollBar" : "AXHorizontalScrollBar"),
                   let v = (axGet(bar, "AXValue") as? NSNumber)?.doubleValue {
                    let next = max(0, min(1, v + sign * 0.08 * Double(amount)))
                    return AXUIElementSetAttributeValue(bar, "AXValue" as CFString, NSNumber(value: next)) == .success
                }
                el = axEl(cur, "AXParent")
            }
            return false
        }
        if a.obj("target") != nil {
            return withTarget(a) { el, pid, _ in
                if viaScrollBar(el) { return .good("accessibility") }
                if !drive, let win = axEl(el, "AXWindow"), revealScroll(in: win, vertical: vertical, sign: sign, amount: amount, toEnd: false) {
                    return .good("accessibility")
                }
                guard drive else { return .bad("background-not-possible", "Scrolling here needs the real pointer.") }
                _ = activate(pid: pid)
                let lines = Int32(amount * 3) * Int32(-sign)
                scrollAt(center(el), dx: vertical ? 0 : lines, dy: vertical ? lines : 0)
                return .good("event-global")
            }
        }
        // No target: the app's focused element, then the biggest scroll area in its window.
        guard let pid = implicitPid(a.str("appId")) else { return .bad("target-gone", "No app to scroll.") }
        if ownPids.contains(pid) { return .bad("own-window", "Bungee does not scroll its own windows.") }
        let appEl = AXUIElementCreateApplication(pid)
        let win = axEl(appEl, "AXFocusedWindow") ?? axEl(appEl, "AXMainWindow")
        if let f = axEl(appEl, "AXFocusedUIElement"), viaScrollBar(f) { return .good("accessibility") }
        if let win, let area = biggestScrollArea(in: win, vertical: vertical), viaScrollBar(area) { return .good("accessibility") }
        if !drive, let win, revealScroll(in: win, vertical: vertical, sign: sign, amount: amount, toEnd: false) { return .good("accessibility") }
        guard drive else { return .bad("background-not-possible", "This window has nothing further to scroll to that Bungee can reach from the background.") }
        // Over the app's own window, never wherever the pointer happens to be.
        guard let win, let middle = center(win) else { return .bad("target-gone", "The app has no window to scroll.") }
        _ = activate(pid: pid)
        let lines = Int32(amount * 3) * Int32(-sign)
        scrollAt(middle, dx: vertical ? 0 : lines, dy: vertical ? lines : 0)
        return .good("event-global")

    case "setChecked":
        let want = a.flag("checked") ?? true
        return withTarget(a) { el, pid, _ in
            let now = (axGet(el, "AXValue") as? NSNumber)?.intValue
            if now == (want ? 1 : 0) { return .good("accessibility") }
            if trying.contains("true-press") {
                if now == nil { return .bad("not-supported", "Bungee can't see whether this is on or off, so it left it alone.") }
                if !offersPress(el, pid: pid, drive: drive) { return pointerPress(el, pid: pid, drive: drive) }
            }
            return pressed(el) ? .good("accessibility") : .bad("not-supported", "This switch cannot be pressed through accessibility.")
        }

    case "drag":
        guard drive else { return .bad("background-not-possible", "A drag needs the real pointer.") }
        let end: (AXUIElement, pid_t)
        switch resolve(a.obj("onto")) {
        case .gone: return .bad("target-gone", "The place to drop it is no longer on the screen.")
        case .changed(let why): return .bad("target-changed", why)
        case .own: return .bad("own-window", "Bungee does not act on its own windows.")
        case .ok(let el, let pid, _): end = (el, pid)
        }
        let edge = a.str("edge") ?? ""
        return withTarget(a) { el, pid, _ in
            guard end.1 == pid else { return .bad("not-supported", "Both ends of a drag must be in the same app.") }
            guard let from = restingCenter(el), let f = axFrame(end.0), f.width > 0, f.height > 0 else { return .bad("target-gone", "One end of the drag has no place on the screen.") }
            // An edge is a place between two things: just inside the target, on that side.
            let inX = min(4, f.width / 5), inY = min(4, f.height / 5)
            var to = CGPoint(x: f.midX, y: f.midY)
            switch edge {
            case "top": to.y = f.minY + inY
            case "bottom": to.y = f.maxY - inY
            case "left": to.x = f.minX + inX
            case "right": to.x = f.maxX - inX
            default: break
            }
            if isOwnAt(from) || isOwnAt(to) { return .bad("own-window", "A Bungee window is in the way.") }
            _ = activate(pid: pid)
            // Nothing is picked up or dropped where another app's window lies on top.
            if let covered = pointBelongs(from, to: pid) ?? pointBelongs(to, to: pid) { return covered }
            return dragFrom(from, to: to) ? .good("event-global") : .bad("driver-error", "The drag was stopped on the way. What was being carried may have been let go where the pointer was: look before doing anything else.")
        }

    case "select":
        let option = (a.str("option") ?? "").trimmingCharacters(in: .whitespaces)
        return withTarget(a) { el, pid, role in selectOption(el, pid: pid, role: role, option: option, drive: drive) }

    case "openApp":
        return openApp(a.str("name") ?? "", activate: true)

    case "openPath":
        guard let path = a.str("path"), path.hasPrefix("/") else { return .bad("not-supported", "Only full paths can be opened.") }
        // Opening a file runs whatever opens it, and opening a program runs the program. Neither is a folder.
        let (folder, why) = folderAt(path)
        guard let folder else { return .bad("not-supported", why ?? "Only folders are opened this way.") }
        let ok = NSWorkspace.shared.open(URL(fileURLWithPath: folder, isDirectory: true))
        return ok ? .good("system") : .bad("target-gone", "That folder could not be opened.")

    case "openUrl":
        return openUrl(a.str("url") ?? "", appId: a.str("appId") ?? "")

    case "activateApp":
        guard let app = runningApp(a.str("appId") ?? "") else { return .bad("target-gone", "That app is not running.") }
        if ownPids.contains(app.processIdentifier) { return .bad("own-window", "Bungee does not switch to itself.") }
        if activate(pid: app.processIdentifier) { return .good("system") }
        if let has = activePid(), ownPids.contains(has) { return notInFront("the app was not brought forward") }
        return .bad("driver-error", "The app did not come to the front.")

    case "quitApp":
        guard let app = runningApp(a.str("appId") ?? "") else { return .good("system") }
        if ownPids.contains(app.processIdentifier) { return .bad("own-window", "Bungee does not quit itself this way.") }
        return app.terminate() ? .good("system") : .bad("driver-error", "The app did not accept the request to quit.")

    case "closeWindow", "moveWindow":
        guard let id = a.str("window"), let (win, pid) = findWindow(id) else { return .bad("target-gone", "That window is gone.") }
        if ownPids.contains(pid) { return .bad("own-window", "Bungee does not move or close its own windows here.") }
        if kind == "closeWindow" {
            guard let btn = axEl(win, "AXCloseButton"), pressed(btn) else { return .bad("not-supported", "The window has no close button.") }
            return .good("accessibility")
        }
        guard let r = rectFrom(a.obj("bounds")) else { return .bad("not-supported", "moveWindow needs bounds.") }
        var origin = r.origin
        var size = r.size
        let okPos = AXValueCreate(.cgPoint, &origin).map { AXUIElementSetAttributeValue(win, "AXPosition" as CFString, $0) == .success } ?? false
        let okSize = AXValueCreate(.cgSize, &size).map { AXUIElementSetAttributeValue(win, "AXSize" as CFString, $0) == .success } ?? false
        return okPos || okSize ? .good("accessibility") : .bad("not-supported", "The window cannot be moved.")

    case "restoreWindow":
        // Snap back only: undo a minimise or full screen, then put the window where it was.
        guard let id = a.str("window"), let (win, pid) = findWindow(id) else { return .bad("target-gone", "That window is gone.") }
        if ownPids.contains(pid) { return .bad("own-window", "Bungee does not move its own windows here.") }
        let wantFull = a.flag("fullScreen") ?? false
        let wantMin = a.flag("minimized") ?? false
        func settle(_ done: () -> Bool) {
            let until = nowMs() + 2500
            while !done() && nowMs() < until { usleep(50_000) }
        }
        if (axBoolean(win, "AXFullScreen") ?? false) != wantFull {
            _ = AXUIElementSetAttributeValue(win, "AXFullScreen" as CFString, (wantFull ? kCFBooleanTrue : kCFBooleanFalse) as CFTypeRef)
            settle { (axBoolean(win, "AXFullScreen") ?? false) == wantFull }
            // The space animation runs a little after the attribute flips.
            usleep(400_000)
        }
        if !wantMin && (axBoolean(win, "AXMinimized") ?? false) {
            _ = AXUIElementSetAttributeValue(win, "AXMinimized" as CFString, kCFBooleanFalse)
            settle { !(axBoolean(win, "AXMinimized") ?? true) }
        }
        if !wantFull, let r = rectFrom(a.obj("bounds")) {
            var origin = r.origin
            var size = r.size
            if let v = AXValueCreate(.cgSize, &size) { _ = AXUIElementSetAttributeValue(win, "AXSize" as CFString, v) }
            if let v = AXValueCreate(.cgPoint, &origin) { _ = AXUIElementSetAttributeValue(win, "AXPosition" as CFString, v) }
        }
        if wantMin && !(axBoolean(win, "AXMinimized") ?? false) {
            _ = AXUIElementSetAttributeValue(win, "AXMinimized" as CFString, kCFBooleanTrue)
        }
        return .good("accessibility")

    case "setClipboard":
        let pb = NSPasteboard.general
        pb.clearContents()
        return pb.setString(a.str("text") ?? "", forType: .string) ? .good("system") : .bad("driver-error", "The clipboard did not accept the text.")

    default:
        return .bad("not-supported", "Unknown action \(kind).")
    }
}

func selectOption(_ el: AXUIElement, pid: pid_t, role: String, option: String, drive: Bool) -> Receipt {
    func same(_ s: String?) -> Bool { (s ?? "").trimmingCharacters(in: .whitespaces).caseInsensitiveCompare(option) == .orderedSame }
    switch role {
    case "popup":
        if same(axStr(el, "AXValue")) { return .good("accessibility") }
        let appEl = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(appEl, 0.75)
        var menu = trying.contains("open-list") ? ownListOrNone(el, appEl, pid: pid) : nil
        if menu == nil {
            if offersPress(el, pid: pid, drive: drive) {
                guard pressed(el) else { return .bad("not-supported", "The menu did not open.") }
            } else {
                let r = pointerPress(el, pid: pid, drive: drive)
                if !r.ok { return r }
            }
        }
        var unread = false
        let waitUntil = nowMs() + 800
        while menu == nil && nowMs() < waitUntil {
            menu = menuOf(el)
            if menu == nil, trying.contains("open-list") {
                switch openList(appEl, pid: pid) {
                case .none: unread = false
                case .listed(let l, _): menu = l
                case .unlisted: unread = true
                }
            }
            if menu != nil { break }
            usleep(20_000)
        }
        guard let menu else {
            // A press that is really heard can bring up a list this way of looking does not find. It must
            // not stay up: it hides the page from the next look. Only with the switches that make it happen.
            if trying.contains("true-press") || trying.contains("full-tree"), !openListFrames(pid: pid).isEmpty {
                if case .listed(let l, _) = openList(appEl, pid: pid) { _ = perform(l, "AXCancel") }
                return .bad("not-supported", "A list opened, but what is in it can't be read.")
            }
            return .bad("not-supported", unread ? "The list is open, but what is in it can't be read." : "The menu did not open.")
        }
        // A list may be on the screen a moment before its rows are.
        let rowsBy = nowMs() + 400
        repeat {
            let rows = axEls(menu, "AXChildren")
            if let item = rows.first(where: { same(axStr($0, "AXTitle")) || same(axStr($0, "AXValue")) || same(axStr($0, "AXDescription")) }) {
                guard pressed(item) else { return .bad("not-supported", "The option could not be chosen.") }
                // A list that is still closing swallows the next press. Wait until it has gone.
                if trying.contains("open-list") {
                    let gone = nowMs() + 600
                    while nowMs() < gone, menuOf(el) != nil || !openListFrames(pid: pid).isEmpty { usleep(20_000) }
                }
                return .good("accessibility")
            }
            if !rows.isEmpty && rows.contains(where: { !(axStr($0, "AXTitle") ?? "").isEmpty }) { break }
            usleep(40_000)
        } while nowMs() < rowsBy
        _ = perform(menu, "AXCancel")
        return .bad("target-changed", "There is no option called \"\(clip(option, 60))\".")
    case "combobox":
        return AXUIElementSetAttributeValue(el, "AXValue" as CFString, option as CFString) == .success
            ? .good("accessibility") : .bad("not-supported", "The combo box did not take the value.")
    default:
        for row in axEls(el, "AXRows") + axEls(el, "AXChildren") {
            let name = axStr(row, "AXTitle") ?? axStr(row, "AXDescription") ?? innerText(row)
            if same(name) {
                if AXUIElementSetAttributeValue(row, "AXSelected" as CFString, kCFBooleanTrue) == .success { return .good("accessibility") }
                if pressed(row) { return .good("accessibility") }
            }
        }
        return .bad("not-supported", "Could not choose \"\(clip(option, 60))\" here.")
    }
}

func findWindow(_ id: String) -> (AXUIElement, pid_t)? {
    var pids: [pid_t] = []
    if id.hasPrefix("cg:"), let n = Int(id.dropFirst(3)),
       let list = CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(n)) as? [[String: Any]],
       let pid = (list.first?[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value {
        pids = [pid]
    } else if id.hasPrefix("ax:"), let pid = Int32(id.dropFirst(3).split(separator: ":").first ?? "") {
        pids = [pid]
    }
    for pid in pids {
        for w in axEls(AXUIElementCreateApplication(pid), "AXWindows") where windowIdOf(w, pid: pid) == id { return (w, pid) }
    }
    return nil
}

let APP_FOLDERS = ["/Applications", "/System/Applications", "/System/Applications/Utilities", "/Applications/Utilities",
                   NSHomeDirectory() + "/Applications"]

func appURL(_ name: String) -> URL? {
    if name.contains("."), let u = NSWorkspace.shared.urlForApplication(withBundleIdentifier: name) { return u }
    let want = name.lowercased().hasSuffix(".app") ? name.lowercased() : name.lowercased() + ".app"
    let fm = FileManager.default
    for dir in APP_FOLDERS {
        guard let items = try? fm.contentsOfDirectory(atPath: dir) else { continue }
        if let hit = items.first(where: { $0.lowercased() == want }) { return URL(fileURLWithPath: dir).appendingPathComponent(hit) }
    }
    // Some suites install each app in its own folder ("/Applications/Adobe Photoshop 2025/").
    guard let top = try? fm.contentsOfDirectory(atPath: APP_FOLDERS[0]) else { return nil }
    for sub in top where !sub.lowercased().hasSuffix(".app") && !sub.hasPrefix(".") {
        let dir = APP_FOLDERS[0] + "/" + sub
        guard let items = try? fm.contentsOfDirectory(atPath: dir) else { continue }
        if let hit = items.first(where: { $0.lowercased() == want }) { return URL(fileURLWithPath: dir).appendingPathComponent(hit) }
    }
    return nil
}

func openApp(_ name: String, activate: Bool) -> Receipt {
    guard !name.isEmpty, let url = appURL(name) else { return .bad("target-gone", "No app called \"\(clip(name, 60))\" was found.") }
    let bundleId = Bundle(url: url)?.bundleIdentifier
    let wasRunning = bundleId.map { id in NSWorkspace.shared.runningApplications.contains { $0.bundleIdentifier == id } } ?? false
    let sem = DispatchSemaphore(value: 0)
    final class Box: @unchecked Sendable { var app: NSRunningApplication?; var err: Error? }
    let box = Box()
    let cfg = NSWorkspace.OpenConfiguration()
    cfg.activates = activate
    NSWorkspace.shared.openApplication(at: url, configuration: cfg) { app, err in
        box.app = app
        box.err = err
        sem.signal()
    }
    // Large apps can take a while to start; the engine allows 30 seconds for this step.
    if sem.wait(timeout: .now() + 25) == .timedOut { return .bad("timeout", "The app took too long to open.") }
    guard let app = box.app else { return .bad("driver-error", "The app could not be opened.") }
    // Wait for a window, so the next step has something to act on.
    let appEl = AXUIElementCreateApplication(app.processIdentifier)
    for _ in 0..<60 {
        if !axEls(appEl, "AXWindows").isEmpty { break }
        usleep(50_000)
    }
    var r = Receipt.good("system")
    if !wasRunning, let id = app.bundleIdentifier { r.created = ["apps": [id]] }
    return r
}

/// Waits briefly for a field's value to differ from what it was. Apps update their accessibility
/// values a little after the change, so one read straight away is not enough.
/// `native-date`: sets a native date field to the date `text` stands for. Nil when `el` is no such field.
func setDate(_ el: AXUIElement, to text: String) -> Receipt? {
    guard dateValue(el) != nil, let now = axGet(el, "AXValue") as? Date else { return nil }
    let parts = datePartsOf(el)
    guard let want = dateFrom(text, now: now, parts) else { return .bad("not-supported", "This is a date field. Write it as \(parts.form).") }
    if let lo = axGet(el, "AXMinValue") as? Date, want < lo { return .bad("not-supported", "The earliest this field takes is \(dateText(lo, parts)).") }
    if let hi = axGet(el, "AXMaxValue") as? Date, want > hi { return .bad("not-supported", "The latest this field takes is \(dateText(hi, parts)).") }
    guard AXUIElementSetAttributeValue(el, "AXValue" as CFString, want as CFDate) == .success else { return .bad("not-supported", "This date could not be set.") }
    return .good("accessibility")
}

/// `real-keys`: the field was given a value and still reads as it did. It may only listen to keys.
func ignoredValue(_ el: AXUIElement, _ value: String, before: String) -> Bool {
    guard !value.isEmpty, value != before, value.count <= ONE_BY_ONE_MAX, !value.contains(where: { $0.isNewline || $0 == "\t" }) else { return false }
    return !valueChanged(el, from: before)
}

/// Types `value` over what the field holds, if the keys are sure to reach that field. Nil when they are not, and nothing was typed.
func typeInstead(_ el: AXUIElement, _ value: String, pid: pid_t) -> Receipt? {
    guard !typingBlocked(el) else { return nil }
    _ = activate(pid: pid)
    _ = AXUIElementSetAttributeValue(el, "AXFocused" as CFString, kCFBooleanTrue)
    usleep(40_000)
    guard axBoolean(el, "AXFocused") == true, frontApp()?.processIdentifier == pid else { return nil }
    pressKey(parseKeys("cmd+a")!, pid: nil)
    return typeText(value, pid: nil, into: pid) ?? .good("event-global")
}

func valueChanged(_ el: AXUIElement, from before: String?) -> Bool {
    guard let before else { return true }
    for _ in 0..<20 {
        if let now = axStr(el, "AXValue"), now != before { return true }
        usleep(15_000)
    }
    return false
}


/// Keys that only move the page: how far, and which way.
let PAGE_KEYS: [String: (sign: Double, amount: Int, toEnd: Bool)] = [
    "pagedown": (1, 6, false), "pageup": (-1, 6, false), "space": (1, 6, false), "shift+space": (-1, 6, false),
    "cmd+down": (1, 0, true), "cmd+up": (-1, 0, true), "end": (1, 0, true), "home": (-1, 0, true),
]

/// True when the app's focused element would take a page key itself (a text field moves its caret).
func focusTakesKeys(pid: pid_t) -> Bool {
    guard let f = axEl(AXUIElementCreateApplication(pid), "AXFocusedUIElement") else { return false }
    let role = axStr(f, "AXRole") ?? ""
    return ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(role)
}

/// Moves a page that has no scroll bar Bungee can set, such as a web page, without the pointer or the
/// keyboard: it asks the app to bring into view an element lying past the edge, then checks that it came.
/// Chromium gives no position for anything scrolled out of view, so the element is chosen by its place
/// among its siblings: in a list, about `amount` × 15 % of the window past the last item in view (at
/// least half a window); in a row, the next item past the edge. toEnd goes to the first or last item.
func revealScroll(in win: AXUIElement, vertical: Bool, sign: Double, amount: Int, toEnd: Bool) -> Bool {
    guard let view = axFrame(win), view.width > 0, view.height > 0 else { return false }
    struct Node { let el: AXUIElement; let frame: CGRect?; let parent: Int; var kids: [Int] = [] }
    func walk() -> [Node] {
        var nodes: [Node] = []
        // Depth first, so the order is the document's.
        var stack: [(AXUIElement, Int, Int)] = [(win, -1, 0)]
        let deadline = nowMs() + 300
        while let (el, parent, depth) = stack.popLast(), nodes.count < 4000, nowMs() < deadline {
            guard let a = axMany(el, ["AXRole", "AXPosition", "AXSize"]) else { continue }
            if SKIP_SUBTREE.contains(a["AXRole"] as? String ?? "") { continue }
            var frame: CGRect?
            if let p = axPointOf(a["AXPosition"]), let s = axSizeOf(a["AXSize"]), s.width > 0, s.height > 0 { frame = CGRect(origin: p, size: s) }
            let i = nodes.count
            nodes.append(Node(el: el, frame: frame, parent: parent))
            if parent >= 0 { nodes[parent].kids.append(i) }
            if depth < 60 { stack += axEls(el, "AXChildren").reversed().map { ($0, i, depth + 1) } }
        }
        return nodes
    }
    let span = vertical ? view.height : view.width
    let want = max(span * CGFloat(0.15 * Double(amount)), span / 2)
    /// The element to bring into view, and a sibling in view now to see the page move by.
    func pick(_ nodes: [Node], edge: Bool) -> (target: Int, ref: Int)? {
        // Chromium clips an item scrolled out of its pane to a sliver at the pane's edge.
        func shown(_ i: Int) -> Bool { nodes[i].frame.map { $0.intersects(view) && (vertical ? $0.height : $0.width) >= 3 } ?? false }
        var best: (target: Int, ref: Int)?
        var bestSize = 0
        for n in nodes where n.kids.count >= 2 {
            let seen = n.kids.indices.filter { shown(n.kids[$0]) }
            guard let first = seen.first, let last = seen.last else {
                // A row in view whose items are all scrolled out of it sideways: bring back the one at the wanted end.
                guard !vertical, !edge, bestSize == 0, let f = n.frame, f.intersects(view), f.height >= 3, f.width > f.height * 2 else { continue }
                let t = n.kids[sign > 0 ? n.kids.count - 1 : 0]
                best = (t, t)
                bestSize = 1
                continue
            }
            // Lists run down the page, rows across it: judged from the items in view, or the parent's shape.
            let frames = seen.compactMap { nodes[n.kids[$0]].frame }
            // Items in a list, not the panes of a window.
            guard frames.allSatisfy({ (vertical ? $0.height : $0.width) < span * 0.9 }) else { continue }
            let runsDown: Bool
            if frames.count >= 2 {
                runsDown = abs(frames.last!.minY - frames.first!.minY) > abs(frames.last!.minX - frames.first!.minX)
            } else if let f = n.frame { runsDown = f.height >= f.width } else { continue }
            guard runsDown == vertical, n.kids.count > bestSize else { continue }
            let t: Int
            if edge {
                // Nothing past the edge that Bungee can tell: the item at the far end, which may only look in view.
                t = sign > 0 ? n.kids.count - 1 : 0
            } else {
                guard sign > 0 ? last + 1 < n.kids.count : first > 0 else { continue }
                let pitch: CGFloat
                if frames.count >= 2, last > first {
                    pitch = max(4, (vertical ? frames.last!.minY - frames.first!.minY : frames.last!.minX - frames.first!.minX) / CGFloat(last - first))
                } else { pitch = span }
                let step = max(1, Int((want / pitch).rounded()))
                t = toEnd ? (sign > 0 ? n.kids.count - 1 : 0) : (sign > 0 ? min(n.kids.count - 1, last + step) : max(0, first - step))
                if shown(n.kids[t]) { continue }
            }
            let ref = n.kids[sign > 0 ? first : last]
            best = (n.kids[t], ref == n.kids[t] ? n.kids[sign > 0 ? last : first] : ref)
            bestSize = n.kids.count
        }
        // Going to the very top: anything before the list in the same part of the page comes first.
        if toEnd, sign < 0, vertical, let b = best {
            var inside = Set<Int>()
            var up = nodes[b.target].parent
            while up >= 0 { inside.insert(up); up = nodes[up].parent }
            for i in 0..<b.target where nodes[i].frame == nil && inside.contains(nodes[i].parent) && nodes[i].parent != 0 { return (i, b.ref) }
        }
        return best
    }
    var nodes = walk()
    var choice = pick(nodes, edge: false)
    if choice == nil {
        // A page that has just changed can still be building its tree: one more look.
        usleep(120_000)
        nodes = walk()
        // Only a list running down has a far end Bungee can safely aim at.
        choice = pick(nodes, edge: false) ?? (vertical ? pick(nodes, edge: true) : nil)
    }
    guard let (t, ref) = choice else { return false }
    let tWas = nodes[t].frame, refWas = nodes[ref].frame
    guard perform(nodes[t].el, "AXScrollToVisible") == .success else { return false }
    // Asked is not done: the page has to move.
    func moved(_ was: CGRect?, _ now: CGRect?) -> Bool {
        guard let was else { return now.map { $0.intersects(view) } ?? false }
        guard let now else { return true }
        return abs(now.minX - was.minX) >= 2 || abs(now.minY - was.minY) >= 2
    }
    func frame(_ i: Int) -> CGRect? { axFrame(nodes[i].el).flatMap { $0.width > 0 && $0.height > 0 ? $0 : nil } }
    for _ in 0..<20 {
        if moved(tWas, frame(t)) || moved(refWas, frame(ref)) { return true }
        usleep(15_000)
    }
    return false
}

/// The largest scroll area in a window that has a scroll bar in the wanted direction.
func biggestScrollArea(in win: AXUIElement, vertical: Bool) -> AXUIElement? {
    var queue: [(AXUIElement, Int)] = [(win, 0)]
    var best: (AXUIElement, CGFloat)?
    var seen = 0
    while !queue.isEmpty, seen < 600 {
        let (el, depth) = queue.removeFirst()
        seen += 1
        if axStr(el, "AXRole") == "AXScrollArea", axEl(el, vertical ? "AXVerticalScrollBar" : "AXHorizontalScrollBar") != nil {
            let f = axFrame(el) ?? .zero
            if best == nil || f.width * f.height > best!.1 { best = (el, f.width * f.height) }
            continue
        }
        if depth < 10 { queue += axEls(el, "AXChildren").map { ($0, depth + 1) } }
    }
    return best?.0
}


/// The number a slider or stepper shows now.
func rangeValue(_ el: AXUIElement) -> Double? {
    if let n = axGet(el, "AXValue") as? NSNumber { return n.doubleValue }
    if let s = axGet(el, "AXValue") as? String { return Double(s.trimmingCharacters(in: .whitespaces)) }
    return nil
}

/// Puts a slider or stepper at a number, by the most direct route the control allows:
/// the value itself, then the control's own increment and decrement (still in the background),
/// then, in Drive mode, a click at that place along the bar. Each route is read back before it counts.
func setRange(_ el: AXUIElement, pid: pid_t, to text: String, drive: Bool) -> Receipt {
    guard let want = Double(text.trimmingCharacters(in: .whitespaces)), want.isFinite else {
        return .bad("not-supported", "A slider takes a number.")
    }
    let lo = (axGet(el, "AXMinValue") as? NSNumber)?.doubleValue
    let hi = (axGet(el, "AXMaxValue") as? NSNumber)?.doubleValue
    let target = min(hi ?? want, max(lo ?? want, want))
    let span = (lo != nil && hi != nil) ? abs(hi! - lo!) : abs(target)
    let near = max(0.5, span * 0.015)
    func landed() -> Bool { rangeValue(el).map { abs($0 - target) <= near } ?? false }

    if axSettable(el, "AXValue") {
        _ = AXUIElementSetAttributeValue(el, "AXValue" as CFString, NSNumber(value: target) as CFNumber)
        Thread.sleep(forTimeInterval: 0.05)
        if landed() { return .good("accessibility") }
    }

    // Step towards it. A control whose value stops moving, or overshoots, ends the stepping.
    let acts = axActions(el)
    if acts.contains("AXIncrement") && acts.contains("AXDecrement"), var now = rangeValue(el) {
        let up = target > now
        var stalls = 0
        for _ in 0..<200 {
            if abs(now - target) <= near { break }
            if (up && now > target) || (!up && now < target) { break }
            guard perform(el, up ? "AXIncrement" : "AXDecrement") == .success else { break }
            Thread.sleep(forTimeInterval: 0.02)
            guard let next = rangeValue(el) else { break }
            if next == now { stalls += 1; if stalls >= 3 { break } } else { stalls = 0 }
            now = next
        }
        if landed() { return .good("accessibility") }
    }

    // A click along the bar, for players that seek where they are clicked.
    if drive, let lo, let hi, hi > lo, let f = axFrame(el), f.width > 4, f.height > 0 {
        let frac = (target - lo) / (hi - lo)
        let vertical = f.height > f.width * 2
        let p = vertical
            ? CGPoint(x: f.midX, y: f.maxY - 1 - frac * (f.height - 2))
            : CGPoint(x: f.minX + 1 + frac * (f.width - 2), y: f.midY)
        if isOwnAt(p) { return .bad("own-window", "A Bungee window is in the way.") }
        _ = activate(pid: pid)
        if let refused = pointBelongs(p, to: pid) { return refused }
        if let refused = clickAt(p, right: false, count: 1, for: pid) { return refused }
        Thread.sleep(forTimeInterval: 0.15)
        return .good("event-global")
    }
    if let now = rangeValue(el) {
        let why = drive ? "it stays at \(fmtNum(now))" : "it stays at \(fmtNum(now)); in Drive mode Bungee can click along it instead"
        return .bad("not-supported", "This slider did not move to \(fmtNum(target)): \(why).")
    }
    return .bad("not-supported", "This slider cannot be set.")
}

func fmtNum(_ d: Double) -> String { d == d.rounded() && abs(d) < 1e15 ? String(Int64(d)) : String(format: "%.2f", d) }
