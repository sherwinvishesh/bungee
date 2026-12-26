// bungee-helper: Bungee's macOS desktop layer.
//
// Started by Bungee with stdin and stdout as pipes. It exits when stdin
// closes, so it can never outlive the app that started it.
//
//   bungee-helper [--own-pid N]...

import AppKit
import ApplicationServices

let HELPER_VERSION = 1

// Messages to other processes wait at most this long, so one hung app cannot stall a snapshot.
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.75)

var startupOwn: Set<pid_t> = [getpid()]
do {
    var args = CommandLine.arguments.dropFirst().makeIterator()
    while let a = args.next() {
        if a == "--own-pid", let v = args.next(), let n = Int32(v) { startupOwn.insert(n) }
        if a == "--version" { print("bungee-helper \(HELPER_VERSION)"); exit(0) }
    }
}
ownBox.set(startupOwn)

typealias Handler = (Params) throws -> Any

let handlers: [String: Handler] = [
    "hello": { _ in
        ["version": HELPER_VERSION, "pid": Int(getpid()), "os": ProcessInfo.processInfo.operatingSystemVersionString,
         "permissions": permissions(), "listening": reportingInput, "talkKey": watchingTalkKey]
    },
    "permissions": { _ in permissions() },
    "requestPermission": { p in requestPermission(p.str("kind") ?? "") },
    "openSettings": { p in openSettings(p.str("pane") ?? "") },
    "capabilities": { _ in
        ["displays": displays(), "listening": reportingInput, "talkKey": watchingTalkKey, "accessibility": AXIsProcessTrusted(),
         "screenRecording": CGPreflightScreenCaptureAccess()]
    },
    "setOwnPids": { p in
        let pids = (p.list("pids") ?? []).compactMap { ($0 as? NSNumber)?.int32Value }
        ownBox.set(Set(pids).union([getpid()]))
        let play = (p.list("playground") ?? []).compactMap { ($0 as? NSNumber)?.int32Value }
        playgroundBox.set(Set(play).subtracting(ownBox.get()))
        return true
    },
    "apps": { _ in apps() },
    "browsers": { _ in browsers() },
    "windows": { _ in windows() },
    "snapshot": { p in try snapshot(p) },
    "screenshot": { p in try screenshot(p) },
    "act": { p in try act(p) },
    "readState": { p in
        switch resolve(p.obj("target")) {
        case .ok(let el, _, let role): return readState(el, role: role)
        default: return NSNull()
        }
    },
    "clipboard": { _ in readClipboard() },
    "waitForQuiet": { p in waitForQuiet(p) },
    "pointer": { _ in pointer() },
]

/// Answered at once, even while a slow request is running.
let urgentHandlers: [String: Handler] = [
    "ping": { _ in true },
    "trash": { p in try trash(p) },
    "untrash": { p in try untrash(p) },
    "releaseAll": { _ in releaseAll(); return true },
    "quiet": { p in
        if p.flag("on") == true { return Quiet.shared.hold() ?? NSNull() }
        Quiet.shared.restore(from: p.obj("was"))
        return NSNull()
    },
    "listen": { p in
        if p.flag("on") == true { return startListening() }
        stopListening()
        return false
    },
    "talk": { p in
        if p.flag("on") == true { return startTalkKey() }
        stopTalkKey()
        return false
    },
]

let workQueue = DispatchQueue(label: "bungee.work")
let urgentQueue = DispatchQueue(label: "bungee.urgent")

func handle(_ line: String) {
    guard let data = line.data(using: .utf8),
          let msg = (try? JSONSerialization.jsonObject(with: data)) as? Params,
          let method = msg.str("m") else {
        emit(["id": NSNull(), "ok": false, "e": ["code": "protocol", "msg": "Unreadable request."]])
        return
    }
    let id: Any = msg["id"] ?? NSNull()
    var params = msg.obj("p") ?? [:]
    // Counted here, in the order the requests came, so a stop covers the action under way and any still waiting its turn.
    if method == "releaseAll" { stops.add() }
    if method == "act" { params[STOPS_AT_READ] = stops.count }
    let asked = params
    let (handler, queue): (Handler?, DispatchQueue) = urgentHandlers[method].map { ($0, urgentQueue) } ?? (handlers[method], workQueue)
    guard let handler else {
        emit(["id": id, "ok": false, "e": ["code": "unsupported", "msg": "Unknown method \(method)."]])
        return
    }
    queue.async {
        do {
            let r = try handler(asked)
            emit(["id": id, "ok": true, "r": r])
        } catch let e as HelperError {
            emit(["id": id, "ok": false, "e": ["code": e.code, "msg": e.msg]])
        } catch {
            emit(["id": id, "ok": false, "e": ["code": "internal", "msg": "\(error)"]])
        }
    }
}

// An earlier helper that was killed could not tell the apps it had asked that it was done.
woken.tidyUp()

/// Asked to stop: what was held or muted is let go first.
let termination = DispatchSource.makeSignalSource(signal: SIGTERM, queue: urgentQueue)
signal(SIGTERM, SIG_IGN)
termination.setEventHandler {
    Quiet.shared.restore()
    releaseAll()
    woken.letGo()
    exit(0)
}
termination.resume()

let reader = Thread {
    while let line = readLine(strippingNewline: true) {
        if line.isEmpty { continue }
        handle(line)
    }
    // Bungee closed the pipe or exited: finish what was asked (briefly), let go of everything and leave.
    Quiet.shared.restore()
    let drained = DispatchSemaphore(value: 0)
    workQueue.async { drained.signal() }
    _ = drained.wait(timeout: .now() + 3)
    stopTalkKey()
    stopListening()
    releaseAll()
    woken.letGo()
    outQueue.sync {}
    exit(0)
}
reader.name = "bungee.stdin"
reader.start()

RecentApps.shared.start()
emit(["ev": "ready", "version": HELPER_VERSION, "pid": Int(getpid())])
CFRunLoopRun()
