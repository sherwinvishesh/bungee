// Push-to-talk on the Option key: what each report from the event tap means.
// Kept apart from the tap, with nothing but Foundation, so it can be compiled and
// tested on its own (apps/desktop/test/talk-key-swift.test.ts).
//
//   "down"    Option alone went down, and this hold may be talk.
//   "up"      it came back up with nothing else joining in: send what was heard.
//   "cancel"  once, when another key, modifier or mouse button joined the hold
//             (an Option chord or an Option-click): drop it.
//
// A hold that can't be talk from the start sends nothing at all.

import Foundation

final class TalkKeyWatch: @unchecked Sendable {
    private let lock = NSLock()
    private var on = false
    /// Option went down on its own and has not come back up.
    private var held = false
    /// This hold is not talk: something joined it ("cancel" was sent), or it began blocked (nothing was sent).
    private var spoiled = false

    var enabled: Bool {
        get { lock.lock(); defer { lock.unlock() }; return on }
        set {
            lock.lock()
            on = newValue
            if !newValue { held = false; spoiled = false }
            lock.unlock()
        }
    }

    /// A modifier changed. `blocked` means this hold can't be talk however it goes on: a mouse
    /// button is already down (Option during a drag copies), or the system hides key presses from
    /// Bungee (a password field, Secure Keyboard Entry), so an Option chord could not be told apart.
    func flags(optionKey: Bool, option: Bool, others: Bool, blocked: Bool) -> String? {
        lock.lock(); defer { lock.unlock() }
        guard on else { return nil }
        if held {
            if !option {
                held = false
                let was = spoiled
                spoiled = false
                return was ? nil : "up"
            }
            if others && !spoiled { spoiled = true; return "cancel" }
            return nil
        }
        // Only the Option key itself going down starts a hold, never letting go of another modifier.
        guard optionKey && option && !others else { return nil }
        held = true
        spoiled = blocked
        return blocked ? nil : "down"
    }

    /// A key or mouse button joined a hold: true once, for "cancel".
    func interrupted() -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard on, held, !spoiled else { return false }
        spoiled = true
        return true
    }
}
