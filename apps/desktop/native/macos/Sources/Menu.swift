import ApplicationServices
import Foundation

// Bits of AXMenuItemCmdModifiers. Zero means Command alone.
private let MENU_SHIFT = 1
private let MENU_OPTION = 2
private let MENU_CONTROL = 4

/// The menu whose commands Bungee lists next, as titles from the menu bar down. Nothing opens on the screen.
var menuShown: (pid: pid_t, path: [String])?
/// A bookmarks or history menu can run to thousands.
let MENU_ITEMS_MAX = 150

func menuOf(_ owner: AXUIElement) -> AXUIElement? {
    axEls(owner, "AXChildren").first { axStr($0, "AXRole") == "AXMenu" }
}

/// Clicking a menu, or an item that leads to another menu, lists its commands for the next look.
/// Works while the app is in the background. Nil when `el` is a command, or not in a menu bar.
func showMenu(_ el: AXUIElement, pid: pid_t) -> Receipt? {
    guard let role = axStr(el, "AXRole"), role == "AXMenuBarItem" || role == "AXMenuItem", menuOf(el) != nil else { return nil }
    var path: [String] = []
    var at: AXUIElement? = el
    for _ in 0..<12 {
        guard let cur = at, let r = axStr(cur, "AXRole") else { return nil }
        if r == "AXMenuBar" {
            menuShown = (pid, path)
            var ok = Receipt.good("accessibility")
            ok.detail = "The commands in \"\(path.last ?? "")\" are in the list now."
            return ok
        }
        if r != "AXMenu" { path.insert(axStr(cur, "AXTitle") ?? "", at: 0) }
        at = axEl(cur, "AXParent")
    }
    return nil
}

/// `menu-settles`: the menu command chosen last, the tick it had then, and when that was.
private var chosen: (el: AXUIElement, pid: pid_t, mark: String, at: Double)?
private let TICK_MS = 1500.0

private func markOf(_ el: AXUIElement) -> String { axStr(el, "AXMenuItemMarkChar") ?? "" }

/// Called before a control is pressed. Only a command of a menu bar is of interest.
func willChoose(_ el: AXUIElement, pid: pid_t) {
    guard trying.contains("menu-settles"), axStr(el, "AXRole") == "AXMenuItem" else { return }
    chosen = (el, pid, markOf(el), nowMs())
}

/// The menus are about to be listed. If the command chosen a moment ago is in one of them, its tick may still be
/// the old one: wait until it changes, or until an app has had time enough to change it.
func settleMenu() {
    guard trying.contains("menu-settles"), let c = chosen, let shown = menuShown, shown.pid == c.pid else { return }
    while nowMs() - c.at < TICK_MS, markOf(c.el) == c.mark { usleep(60_000) }
    chosen = nil
}

enum MenuShortcut {
    case pressed(String)
    case unavailable(String)
    case notFound
}

/// Looks through an app's menu bar for the command bound to a key combination and presses it
/// through accessibility. A key event posted to an app in the background is often dropped,
/// because the app has no key window to route it to; a menu command works either way.
/// The Apple menu (the first menu bar item) belongs to the system and is never searched.
func pressMenuShortcut(_ c: Combo, pid: pid_t, budgetMs: Double = 250) -> MenuShortcut {
    guard c.flags.contains(.maskCommand) else { return .notFound }
    let keyName = String(c.canonical.split(separator: "+").last ?? "")
    var want = 0
    if c.flags.contains(.maskShift) { want |= MENU_SHIFT }
    if c.flags.contains(.maskAlternate) { want |= MENU_OPTION }
    if c.flags.contains(.maskControl) { want |= MENU_CONTROL }

    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.25)
    guard let bar = axEl(app, "AXMenuBar") else { return .notFound }
    let started = nowMs()
    var visited = 0
    var greyed: String?

    func bound(_ item: AXUIElement) -> Bool {
        guard let mods = (axGet(item, "AXMenuItemCmdModifiers") as? NSNumber)?.intValue, mods == want else { return false }
        if let ch = axStr(item, "AXMenuItemCmdChar"), !ch.isEmpty {
            return keyName.count == 1 && ch.lowercased() == keyName
        }
        // Named keys (Return, arrows, Delete) are reported as a virtual key code instead of a character.
        if keyName.count > 1, let vk = (axGet(item, "AXMenuItemCmdVirtualKey") as? NSNumber)?.intValue {
            return vk == Int(c.key)
        }
        return false
    }

    func search(_ menu: AXUIElement, depth: Int) -> AXUIElement? {
        for item in axEls(menu, "AXChildren") {
            visited += 1
            if visited > 3000 || nowMs() - started > budgetMs { return nil }
            let children = axEls(item, "AXChildren")
            if let sub = children.first(where: { axStr($0, "AXRole") == "AXMenu" }) {
                if depth < 3, let hit = search(sub, depth: depth + 1) { return hit }
                continue
            }
            guard bound(item) else { continue }
            if axBoolean(item, "AXEnabled") == true { return item }
            if greyed == nil { greyed = axStr(item, "AXTitle") ?? "" }
        }
        return nil
    }

    for (i, top) in axEls(bar, "AXChildren").enumerated() where i > 0 {
        guard let menu = axEls(top, "AXChildren").first(where: { axStr($0, "AXRole") == "AXMenu" }) else { continue }
        if let item = search(menu, depth: 1) {
            let title = axStr(item, "AXTitle") ?? ""
            return pressed(item) ? .pressed(title) : .notFound
        }
        if nowMs() - started > budgetMs { break }
    }
    if let greyed { return .unavailable(greyed) }
    return .notFound
}
