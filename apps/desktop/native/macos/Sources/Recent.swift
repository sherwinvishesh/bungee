// The app the person was using before Bungee came to the front.
//
// Bringing up the bar to type makes Bungee the active app. "This video" or "this page"
// then means the app that was active just before, not whichever window happens to sit
// highest on the screen. The workspace says each time an app becomes active; the last
// one that is not Bungee is kept here.

import AppKit

final class RecentApps: @unchecked Sendable {
    static let shared = RecentApps()
    private let lock = NSLock()
    private var last: pid_t?
    /// Every app in the order it was last active, newest first.
    private var order: [pid_t] = []
    private var observer: NSObjectProtocol?

    /// Starts listening. Called once on the main thread, which runs the run loop that delivers the notifications.
    func start() {
        if let app = NSWorkspace.shared.frontmostApplication { note(app) }
        observer = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: nil) { [weak self] n in
            guard let app = n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
            self?.note(app)
        }
    }

    private func note(_ app: NSRunningApplication) {
        guard app.activationPolicy == .regular, !ownPids.contains(app.processIdentifier) else { return }
        let pid = app.processIdentifier
        lock.lock()
        last = pid
        order.removeAll { $0 == pid }
        order.insert(pid, at: 0)
        if order.count > 40 { order.removeLast() }
        lock.unlock()
    }

    /// How recently an app was active: 0 is the newest. Nil when it has not been active since Bungee started.
    func rank(_ pid: pid_t) -> Int? {
        lock.lock(); defer { lock.unlock() }
        return order.firstIndex(of: pid)
    }

    /// The last app other than Bungee that was active, if it is still running.
    func lastOther() -> NSRunningApplication? {
        lock.lock(); let pid = last; lock.unlock()
        guard let pid, !ownPids.contains(pid), let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated else { return nil }
        return app
    }
}
