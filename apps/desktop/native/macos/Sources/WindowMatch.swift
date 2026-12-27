// Which of the window server's windows an accessibility window is, when the system does not
// say. Kept apart from the rest of the helper so that a test can compile it and run it.

import CoreGraphics
import Foundation

/// The number of the app's window with this frame among the window server's windows, or nil.
/// Two windows of one app can have the same frame: two full-screen windows, each on a desktop
/// of its own, or two that fill the screen. The one on the screen now is the one that is meant,
/// and the only one a picture can be taken of. Of several on the screen, the front one is first.
func windowWithFrame(_ f: CGRect, pid: Int32, in list: [[String: Any]]) -> Int? {
    var first: Int?
    for w in list {
        guard (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid,
              (w[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
              let b = w[kCGWindowBounds as String] as? NSDictionary,
              let r = CGRect(dictionaryRepresentation: b),
              abs(r.minX - f.minX) < 2, abs(r.minY - f.minY) < 2, abs(r.width - f.width) < 2, abs(r.height - f.height) < 2,
              let n = (w[kCGWindowNumber as String] as? NSNumber)?.intValue else { continue }
        if (w[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue == true { return n }
        if first == nil { first = n }
    }
    return first
}
