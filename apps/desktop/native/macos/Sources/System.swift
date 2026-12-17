// Apps, windows, displays, permissions, the clipboard, the pointer, and
// waiting for an app to settle.

import AppKit
import ApplicationServices
import AVFoundation

func permissions() -> [String: Any] {
    let mic: String
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: mic = "granted"
    case .denied, .restricted: mic = "denied"
    case .notDetermined: mic = "not-determined"
    @unknown default: mic = "unknown"
    }
    return [
        "accessibility": AXIsProcessTrusted() ? "granted" : "denied",
        "screenRecording": CGPreflightScreenCaptureAccess() ? "granted" : "denied",
        "inputMonitoring": CGPreflightListenEventAccess() ? "granted" : "denied",
        "microphone": mic,
    ]
}

/// Shows the system's own request. The person decides; nothing is switched on from here.
func requestPermission(_ kind: String) -> Bool {
    switch kind {
    case "accessibility":
        return AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
    case "screenRecording": return CGRequestScreenCaptureAccess()
    case "inputMonitoring": return CGRequestListenEventAccess()
    case "microphone":
        AVCaptureDevice.requestAccess(for: .audio) { _ in }
        return true
    default: return false
    }
}

let SETTINGS_PANES: [String: String] = [
    "accessibility": "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
    "screenRecording": "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    "inputMonitoring": "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent",
    "microphone": "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
]

func openSettings(_ pane: String) -> Bool {
    guard let s = SETTINGS_PANES[pane], let u = URL(string: s) else { return false }
    return NSWorkspace.shared.open(u)
}

func displays() -> [[String: Any]] {
    // A sleeping display is online but not active. Fall back to the online list so geometry is still known.
    var count: UInt32 = 0
    var ids = [CGDirectDisplayID](repeating: 0, count: 32)
    if CGGetActiveDisplayList(32, &ids, &count) != .success || count == 0 {
        guard CGGetOnlineDisplayList(32, &ids, &count) == .success, count > 0 else { return [] }
    }
    return ids.prefix(Int(count)).map { id in
        let b = CGDisplayBounds(id)
        var scale = 1.0
        if let mode = CGDisplayCopyDisplayMode(id), b.width > 0 { scale = Double(mode.pixelWidth) / Double(b.width) }
        return ["id": String(id), "bounds": rectJSON(b), "scale": scale, "primary": CGDisplayIsMain(id) != 0]
    }
}

func apps() -> [[String: Any]] {
    NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.map(appJSON)
}

func windows() -> [[String: Any]] {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return [] }
    let front = frontApp()?.processIdentifier
    var out: [[String: Any]] = []
    var firstOfFront = true
    // Whether each window has unsaved changes (AXEdited), read once per app, so snap back never closes unsaved work.
    var edited: [pid_t: [String: Bool]] = [:]
    func editedOf(_ pid: pid_t) -> [String: Bool] {
        if let e = edited[pid] { return e }
        var e: [String: Bool] = [:]
        if AXIsProcessTrusted() {
            let appEl = AXUIElementCreateApplication(pid)
            AXUIElementSetMessagingTimeout(appEl, 0.25)
            for win in axEls(appEl, "AXWindows") {
                if let v = axBoolean(win, "AXEdited") { e[windowIdOf(win, pid: pid)] = v }
            }
        }
        edited[pid] = e
        return e
    }
    for w in list {
        guard (w[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
              let pid = (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
              let app = NSRunningApplication(processIdentifier: pid),
              let b = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b),
              r.width > 1, r.height > 1 else { continue }
        let focused = pid == front && firstOfFront
        if pid == front { firstOfFront = false }
        var d: [String: Any] = [
            "id": "cg:\((w[kCGWindowNumber as String] as? NSNumber)?.intValue ?? 0)", "app": appJSON(app),
            "title": w[kCGWindowName as String] as? String ?? "", "bounds": rectJSON(r), "focused": focused, "minimized": false,
        ]
        if let bid = app.bundleIdentifier, SYSTEM_PROMPT_APPS.contains(bid) { d["isSystemPrompt"] = true }
        if pid != getpid(), let v = editedOf(pid)[d["id"] as! String] { d["documentEdited"] = v }
        out.append(d)
    }
    return out
}

func readClipboard() -> [String: Any] {
    let pb = NSPasteboard.general
    let types = pb.types ?? []
    var d: [String: Any] = ["stamp": String(pb.changeCount)]
    if let s = pb.string(forType: .string) { d["text"] = s }
    let textish: Set<String> = ["public.utf8-plain-text", "NSStringPboardType", "public.utf16-external-plain-text", "public.text"]
    d["otherTypes"] = types.map(\.rawValue).filter { !textish.contains($0) }
    return d
}

func pointer() -> [String: Any] {
    let p = CGEvent(source: nil)?.location ?? .zero
    return ["x": fin(p.x), "y": fin(p.y)]
}

// MARK: - Waiting until an app stops changing

final class QuietCounter: @unchecked Sendable {
    let lock = NSLock()
    var events = 0
    var last = nowMs()
    func bump() { lock.lock(); events += 1; last = nowMs(); lock.unlock() }
    func read() -> (Int, Double) { lock.lock(); defer { lock.unlock() }; return (events, last) }
}

let QUIET_NOTES = ["AXValueChanged", "AXUIElementDestroyed", "AXCreated", "AXFocusedUIElementChanged", "AXWindowCreated",
                   "AXTitleChanged", "AXLayoutChanged", "AXSelectedChildrenChanged", "AXLoadComplete", "AXMenuOpened",
                   "AXSheetCreated", "AXRowCountChanged", "AXSelectedTextChanged"]

/// Notes from one app, counted from before an action until Bungee has waited for quiet after it.
/// Listening starts before the action, so a change the app makes at once is not missed.
final class QuietWatch {
    let pid: pid_t
    let counter = QuietCounter()
    let armedAt = nowMs()
    private var observer: AXObserver?
    private var retained: UnsafeMutableRawPointer?

    init?(pid: pid_t) {
        guard pid > 0, AXIsProcessTrusted() else { return nil }
        self.pid = pid
        let cb: AXObserverCallback = { _, _, _, refcon in
            guard let refcon else { return }
            Unmanaged<QuietCounter>.fromOpaque(refcon).takeUnretainedValue().bump()
        }
        guard AXObserverCreate(pid, cb, &observer) == .success, let obs = observer else { return nil }
        let appEl = AXUIElementCreateApplication(pid)
        // Retained until the main thread has finished any callback already in flight.
        let ref = Unmanaged.passRetained(counter).toOpaque()
        retained = ref
        for n in QUIET_NOTES { _ = AXObserverAddNotification(obs, appEl, n as CFString, ref) }
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(obs), .defaultMode)
    }

    func stop() {
        guard let obs = observer else { return }
        observer = nil
        CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(obs), .defaultMode)
        if let r = retained {
            retained = nil
            let addr = UInt(bitPattern: r)
            DispatchQueue.main.async {
                _ = obs
                if let p = UnsafeMutableRawPointer(bitPattern: addr) { Unmanaged<QuietCounter>.fromOpaque(p).release() }
            }
        }
    }
}

/// The watch armed by the last action. Used only from the work queue.
var armedWatch: QuietWatch?

/// Starts counting an app's notes just before an action on it.
func armQuietWatch(pid: pid_t?) {
    armedWatch?.stop()
    armedWatch = pid.flatMap { QuietWatch(pid: $0) }
}

func waitForQuiet(_ p: Params) -> [String: Any] {
    let minMs = max(0, p.num("minMs") ?? 60)
    let maxMs = max(minMs, p.num("maxMs") ?? 1500)
    let start = nowMs()
    let pid = p.str("appId").flatMap { runningApp($0)?.processIdentifier } ?? lastPostPid ?? snapshots.lastPid
    // The watch armed before the last action counts what happened during it too, if it is for this app.
    let watch: QuietWatch?
    if let armed = armedWatch, armed.pid == pid, start - armed.armedAt < 10_000 { watch = armed } else { armedWatch?.stop(); watch = pid.flatMap { QuietWatch(pid: $0) } }
    armedWatch = nil
    defer { watch?.stop() }
    while true {
        let now = nowMs()
        let (events, last) = watch?.counter.read() ?? (0, start)
        if now - start >= minMs && now - max(last, start) >= minMs {
            return ["settled": true, "waitedMs": now - start, "events": events]
        }
        if now - start >= maxMs { return ["settled": false, "waitedMs": now - start, "events": events] }
        usleep(10_000)
    }
}

/// True while the session is locked, or while another user has the console after a user switch.
func screenLocked() -> Bool {
    guard let d = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
    if (d["CGSSessionScreenIsLocked"] as? Bool) == true { return true }
    return (d["kCGSSessionOnConsoleKey"] as? Bool) == false
}
