// The processes that are Bungee itself. Their windows are never described, captured or acted on.

import Foundation

final class OwnPids: @unchecked Sendable {
    private let lock = NSLock()
    private var pids: Set<pid_t> = []
    func set(_ s: Set<pid_t>) { lock.lock(); pids = s; lock.unlock() }
    func get() -> Set<pid_t> { lock.lock(); defer { lock.unlock() }; return pids }
}

let ownBox = OwnPids()

var ownPids: Set<pid_t> { ownBox.get() }

/// The Playground runs from Bungee's own binary, so the system reports it under
/// Bungee's bundle id. The helper reports it under its own identity instead, so
/// that to the engine it is simply another app (brief section 9.8).
let playgroundBox = OwnPids()
var playgroundPids: Set<pid_t> { playgroundBox.get() }
let PLAYGROUND_ID = "app.bungee.playground"
let PLAYGROUND_NAME = "Bungee Playground"
