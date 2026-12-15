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
