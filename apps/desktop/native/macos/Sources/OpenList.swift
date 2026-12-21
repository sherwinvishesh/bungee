import ApplicationServices
import Foundation

// A drop-down's list or a right-click menu is not always part of the window it belongs to. The
// system may draw it in a window of its own, and some apps then leave it out of what they tell.

/// Where the app's open lists are on the screen, the one on top first.
func openListFrames(pid: pid_t) -> [CGRect] {
    let layer = Int(CGWindowLevelForKey(.popUpMenuWindow))
    guard let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return [] }
    return all.compactMap { w in
        guard (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid,
              (w[kCGWindowLayer as String] as? NSNumber)?.intValue == layer,
              let b = w[kCGWindowBounds as String] as? NSDictionary,
              let r = CGRect(dictionaryRepresentation: b), r.width > 1, r.height > 1 else { return nil }
        return r
    }
}

/// The list an element is in. Nil for the menus of the menu bar, which are read without being opened.
private func listAround(_ el: AXUIElement) -> AXUIElement? {
    var found: AXUIElement?
    var at: AXUIElement? = el
    for _ in 0..<16 {
        guard let cur = at, let role = axStr(cur, "AXRole") else { break }
        if role == "AXMenuBar" { return nil }
        if role == "AXMenu", found == nil { found = cur }
        at = axEl(cur, "AXParent")
    }
    return found
}

enum OpenList {
    case none
    /// Its rows can be read. `by` says which way led to it, for the recordings.
    case listed(AXUIElement, by: String)
    /// It is on the screen, and nothing leads to its rows.
    case unlisted
}

/// The list on top, by what is at its place on the screen, then by what has the focus.
func openList(_ appEl: AXUIElement, pid: pid_t) -> OpenList {
    guard let top = openListFrames(pid: pid).first else { return .none }
    for part in [0.5, 0.25, 0.75] {
        var hit: AXUIElement?
        // Asked of the app itself, so a window of another app on top, Bungee's own included, is no answer.
        if AXUIElementCopyElementAtPosition(appEl, Float(top.midX), Float(top.minY + top.height * part), &hit) == .success,
           let el = hit, let list = listAround(el) { return .listed(list, by: "place") }
    }
    if let el = axEl(appEl, "AXFocusedUIElement"), let list = listAround(el) { return .listed(list, by: "focus") }
    return .unlisted
}
