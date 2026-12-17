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

/// Brings an app to the front: through accessibility first, then by asking the workspace.
func activate(pid: pid_t) -> Bool {
    if frontApp()?.processIdentifier == pid { return true }
    let appEl = AXUIElementCreateApplication(pid)
    _ = AXUIElementSetAttributeValue(appEl, "AXFrontmost" as CFString, kCFBooleanTrue)
    for _ in 0..<15 {
        if frontApp()?.processIdentifier == pid { return true }
        usleep(20_000)
    }
    guard let app = NSRunningApplication(processIdentifier: pid) else { return false }
    _ = app.activate(options: [])
    for _ in 0..<15 {
        if frontApp()?.processIdentifier == pid { return true }
        usleep(20_000)
    }
    if let url = app.bundleURL {
        let sem = DispatchSemaphore(value: 0)
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.activates = true
        NSWorkspace.shared.openApplication(at: url, configuration: cfg) { _, _ in sem.signal() }
        _ = sem.wait(timeout: .now() + 2)
    }
    return frontApp()?.processIdentifier == pid
}

func typingBlocked(_ el: AXUIElement?) -> Bool {
    if IsSecureEventInputEnabled() { return true }
    if let el, axStr(el, "AXSubrole") == "AXSecureTextField" || axStr(el, "AXRole") == "AXSecureTextField" { return true }
    return false
}

func act(_ p: Params) throws -> [String: Any] {
    let started = nowMs()
    guard AXIsProcessTrusted() else { return receiptJSON(.bad("permission-missing", "Accessibility permission is not granted."), started: started) }
    // Keys sent while the screen is locked would land in the password field. Checked here as well as in the engine.
    if screenLocked() { return receiptJSON(.bad("screen-locked", "The screen is locked."), started: started) }
    guard let a = p.obj("action"), let kind = a.str("kind") else { throw HelperError(code: "protocol", msg: "act needs an action") }
    let drive = p.str("mode") == "drive"
    let r = doAct(kind, a, drive: drive)
    return receiptJSON(r, started: started)
}

func withTarget(_ a: Params, _ body: (AXUIElement, pid_t, String) -> Receipt) -> Receipt {
    switch resolve(a.obj("target")) {
    case .gone: return .bad("target-gone", "That element is no longer on the screen.")
    case .changed(let why): return .bad("target-changed", why)
    case .own: return .bad("own-window", "Bungee does not act on its own windows.")
    case .ok(let el, let pid, let role):
        lastPostPid = pid
        return body(el, pid, role)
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
        return withTarget(a) { el, pid, _ in
            if perform(el, "AXPress") == .success { return .good("accessibility") }
            guard drive, let c = center(el) else { return .bad("background-not-possible", "This control has no accessibility press.") }
            if isOwnAt(c) { return .bad("own-window", "A Bungee window is in the way.") }
            _ = activate(pid: pid)
            clickAt(c, right: false, count: 1)
            return .good("event-global")
        }

    case "click":
        let right = a.str("button") == "right"
        let count = a.int("count") ?? 1
        if a.obj("target") != nil {
            return withTarget(a) { el, pid, _ in
                if count == 1 {
                    if !right && axActions(el).contains("AXPress") && perform(el, "AXPress") == .success { return .good("accessibility") }
                    if right && axActions(el).contains("AXShowMenu") && perform(el, "AXShowMenu") == .success { return .good("accessibility") }
                }
                guard drive else { return .bad("background-not-possible", "This click needs the real pointer. Switch to Drive mode.") }
                guard let c = center(el) else { return .bad("target-gone", "The element has no position on screen.") }
                if isOwnAt(c) { return .bad("own-window", "A Bungee window is in the way.") }
                _ = activate(pid: pid)
                clickAt(c, right: right, count: count)
                return .good("event-global")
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
               let el = hit, axActions(el).contains("AXPress"), perform(el, "AXPress") == .success {
                return .good("accessibility")
            }
            return .bad("background-not-possible", "Clicking at a point needs the real pointer. Switch to Drive mode.")
        }
        clickAt(point, right: right, count: count)
        return .good("event-global")

    case "focus":
        return withTarget(a) { el, _, _ in
            AXUIElementSetAttributeValue(el, "AXFocused" as CFString, kCFBooleanTrue) == .success
                ? .good("accessibility") : .bad("not-supported", "This element cannot take focus.")
        }

    case "setValue":
        let value = a.str("value") ?? ""
        return withTarget(a) { el, pid, role in
            if role == "securefield" { return .bad("secure-field", "Bungee does not type into password fields.") }
            if axSettable(el, "AXValue") && AXUIElementSetAttributeValue(el, "AXValue" as CFString, value as CFString) == .success {
                return .good("accessibility")
            }
            guard drive else { return .bad("background-not-possible", "This field only takes typed keys. Switch to Drive mode.") }
            if typingBlocked(el) { return .bad("secure-field", "Secure typing is on. Bungee will not type now.") }
            _ = activate(pid: pid)
            _ = AXUIElementSetAttributeValue(el, "AXFocused" as CFString, kCFBooleanTrue)
            pressKey(parseKeys("cmd+a")!, pid: nil)
            typeText(value, pid: nil)
            return .good("event-global")
        }

    case "type":
        let text = a.str("text") ?? ""
        func typeInto(_ el: AXUIElement?, pid: pid_t) -> Receipt {
            if typingBlocked(el) { return .bad("secure-field", "Secure typing is on, or a password field has focus. Bungee will not type now.") }
            lastPostPid = pid
            if let el, !text.contains("\n"), axSettable(el, "AXSelectedText"),
               AXUIElementSetAttributeValue(el, "AXSelectedText" as CFString, text as CFString) == .success {
                return .good("accessibility")
            }
            if drive {
                _ = activate(pid: pid)
                typeText(text, pid: nil)
                return .good("event-global")
            }
            typeText(text, pid: pid)
            return .good("event-to-app")
        }
        if a.obj("target") != nil {
            return withTarget(a) { el, pid, role in
                if role == "securefield" { return .bad("secure-field", "Bungee does not type into password fields.") }
                _ = AXUIElementSetAttributeValue(el, "AXFocused" as CFString, kCFBooleanTrue)
                return typeInto(el, pid: pid)
            }
        }
        guard let pid = implicitPid(a.str("appId")) else { return .bad("target-gone", "No app to type into.") }
        if ownPids.contains(pid) { return .bad("own-window", "Bungee does not type into its own windows.") }
        return typeInto(axEl(AXUIElementCreateApplication(pid), "AXFocusedUIElement"), pid: pid)

    case "key":
        guard let combo = parseKeys(a.str("combo") ?? "") else { return .bad("not-supported", "Unknown key \"\(a.str("combo") ?? "")\".") }
        if FORBIDDEN_CHORDS.contains(combo.canonical) { return .bad("not-supported", "Bungee never sends that key combination.") }
        guard let pid = implicitPid(a.str("appId")) else { return .bad("target-gone", "No app to send keys to.") }
        if ownPids.contains(pid) { return .bad("own-window", "Bungee does not send keys to its own windows.") }
        lastPostPid = pid
        if drive {
            _ = activate(pid: pid)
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
                guard drive else { return .bad("background-not-possible", "Scrolling here needs the real pointer. Switch to Drive mode.") }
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
        guard drive else { return .bad("background-not-possible", "This window has no scroll bar Bungee can move from the background.") }
        // Over the app's own window, never wherever the pointer happens to be.
        guard let win, let middle = center(win) else { return .bad("target-gone", "The app has no window to scroll.") }
        _ = activate(pid: pid)
        let lines = Int32(amount * 3) * Int32(-sign)
        scrollAt(middle, dx: vertical ? 0 : lines, dy: vertical ? lines : 0)
        return .good("event-global")

    case "setChecked":
        let want = a.flag("checked") ?? true
        return withTarget(a) { el, _, _ in
            let now = (axGet(el, "AXValue") as? NSNumber)?.intValue
            if now == (want ? 1 : 0) { return .good("accessibility") }
            return perform(el, "AXPress") == .success ? .good("accessibility") : .bad("not-supported", "This switch cannot be pressed through accessibility.")
        }

    case "select":
        let option = (a.str("option") ?? "").trimmingCharacters(in: .whitespaces)
        return withTarget(a) { el, _, role in selectOption(el, role: role, option: option) }

    case "openApp":
        return openApp(a.str("name") ?? "", activate: true)

    case "openPath":
        guard let path = a.str("path"), path.hasPrefix("/") else { return .bad("not-supported", "Only full paths can be opened.") }
        let ok = NSWorkspace.shared.open(URL(fileURLWithPath: path))
        return ok ? .good("system") : .bad("target-gone", "That path could not be opened.")

    case "activateApp":
        guard let app = runningApp(a.str("appId") ?? "") else { return .bad("target-gone", "That app is not running.") }
        if ownPids.contains(app.processIdentifier) { return .bad("own-window", "Bungee does not switch to itself.") }
        return activate(pid: app.processIdentifier) ? .good("system") : .bad("driver-error", "The app did not come to the front.")

    case "quitApp":
        guard let app = runningApp(a.str("appId") ?? "") else { return .good("system") }
        if ownPids.contains(app.processIdentifier) { return .bad("own-window", "Bungee does not quit itself this way.") }
        return app.terminate() ? .good("system") : .bad("driver-error", "The app did not accept the request to quit.")

    case "closeWindow", "moveWindow":
        guard let id = a.str("window"), let (win, pid) = findWindow(id) else { return .bad("target-gone", "That window is gone.") }
        if ownPids.contains(pid) { return .bad("own-window", "Bungee does not move or close its own windows here.") }
        if kind == "closeWindow" {
            guard let btn = axEl(win, "AXCloseButton"), perform(btn, "AXPress") == .success else { return .bad("not-supported", "The window has no close button.") }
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

func selectOption(_ el: AXUIElement, role: String, option: String) -> Receipt {
    func same(_ s: String?) -> Bool { (s ?? "").trimmingCharacters(in: .whitespaces).caseInsensitiveCompare(option) == .orderedSame }
    switch role {
    case "popup":
        if same(axStr(el, "AXValue")) { return .good("accessibility") }
        guard perform(el, "AXPress") == .success else { return .bad("not-supported", "The menu did not open.") }
        var menu: AXUIElement?
        for _ in 0..<25 {
            menu = axEls(el, "AXChildren").first { axStr($0, "AXRole") == "AXMenu" }
            if menu != nil { break }
            usleep(20_000)
        }
        guard let menu else { return .bad("not-supported", "The menu did not open.") }
        if let item = axEls(menu, "AXChildren").first(where: { same(axStr($0, "AXTitle")) }) {
            return perform(item, "AXPress") == .success ? .good("accessibility") : .bad("not-supported", "The option could not be chosen.")
        }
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
                if perform(row, "AXPress") == .success { return .good("accessibility") }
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
    if sem.wait(timeout: .now() + 10) == .timedOut { return .bad("timeout", "The app took too long to open.") }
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
