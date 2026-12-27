// Reading the accessibility tree into Bungee's snapshot format.

import AppKit
import ApplicationServices
import Carbon.HIToolbox

// MARK: - Attribute helpers

func axGet(_ el: AXUIElement, _ attr: String) -> CFTypeRef? {
    var v: CFTypeRef?
    return AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success ? v : nil
}

func axGetErr(_ el: AXUIElement, _ attr: String) -> (CFTypeRef?, AXError) {
    var v: CFTypeRef?
    let e = AXUIElementCopyAttributeValue(el, attr as CFString, &v)
    return (e == .success ? v : nil, e)
}

func axStr(_ el: AXUIElement, _ attr: String) -> String? { axGet(el, attr) as? String }

func axBoolean(_ el: AXUIElement, _ attr: String) -> Bool? { (axGet(el, attr) as? NSNumber)?.boolValue }

func asElement(_ v: CFTypeRef?) -> AXUIElement? {
    guard let v, CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
    return (v as! AXUIElement)
}

func axEl(_ el: AXUIElement, _ attr: String) -> AXUIElement? { asElement(axGet(el, attr)) }

func axEls(_ el: AXUIElement, _ attr: String) -> [AXUIElement] {
    guard let arr = axGet(el, attr) as? [AnyObject] else { return [] }
    return arr.compactMap { asElement($0) }
}

func axPointOf(_ v: CFTypeRef?) -> CGPoint? {
    guard let v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var p = CGPoint.zero
    return AXValueGetValue(v as! AXValue, .cgPoint, &p) ? p : nil
}

func axSizeOf(_ v: CFTypeRef?) -> CGSize? {
    guard let v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var s = CGSize.zero
    return AXValueGetValue(v as! AXValue, .cgSize, &s) ? s : nil
}

func axRangeOf(_ v: CFTypeRef?) -> CFRange? {
    guard let v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var r = CFRange(location: 0, length: 0)
    return AXValueGetValue(v as! AXValue, .cfRange, &r) ? r : nil
}

func axFrame(_ el: AXUIElement) -> CGRect? {
    guard let p = axPointOf(axGet(el, "AXPosition")), let s = axSizeOf(axGet(el, "AXSize")) else { return nil }
    return CGRect(origin: p, size: s)
}

/// Several attributes in one round trip. Missing ones are left out.
func axMany(_ el: AXUIElement, _ attrs: [String]) -> [String: CFTypeRef]? {
    var out: CFArray?
    let err = AXUIElementCopyMultipleAttributeValues(el, attrs as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &out)
    if err == .invalidUIElement { return nil }
    var d: [String: CFTypeRef] = [:]
    guard err == .success, let arr = out as? [AnyObject] else { return d }
    for (i, v) in arr.enumerated() where i < attrs.count {
        if CFGetTypeID(v) == AXValueGetTypeID() && AXValueGetType(v as! AXValue) == .axError { continue }
        d[attrs[i]] = v
    }
    return d
}

func axActions(_ el: AXUIElement) -> [String] {
    var names: CFArray?
    guard AXUIElementCopyActionNames(el, &names) == .success, let list = names as? [String] else { return [] }
    return list
}

func axSettable(_ el: AXUIElement, _ attr: String) -> Bool {
    var ok = DarwinBoolean(false)
    return AXUIElementIsAttributeSettable(el, attr as CFString, &ok) == .success && ok.boolValue
}

func axPid(_ el: AXUIElement) -> pid_t? {
    var pid: pid_t = 0
    return AXUIElementGetPid(el, &pid) == .success ? pid : nil
}

// MARK: - Roles

let SKIP_SUBTREE: Set<String> = ["AXScrollBar", "AXSplitter", "AXGrowArea", "AXValueIndicator", "AXMenuBar", "AXRuler"]

/// Roles whose children are only their label: we read the label and stop there.
let LEAF_ROLES: Set<String> = ["button", "link", "checkbox", "switch", "radio", "tab", "menuitem", "textfield",
                               "securefield", "searchfield", "textarea", "slider", "stepper", "popup", "image"]

/// Shown even without a name, because the model can act on them.
let ACTIONABLE: Set<String> = ["button", "link", "textfield", "textarea", "securefield", "searchfield", "checkbox",
                               "switch", "radio", "combobox", "popup", "menuitem", "tab", "slider", "stepper", "listitem"]

func normRole(_ role: String, _ sub: String?) -> String {
    switch role {
    case "AXButton", "AXDisclosureTriangle", "AXColorWell":
        // A native switch borrows the button's role and says what it is in the subrole.
        if role == "AXButton", sub == "AXSwitch" || sub == "AXToggle", trying.contains("native-state") { return "switch" }
        return "button"
    case "AXPopUpButton", "AXMenuButton": return "popup"
    case "AXLink": return "link"
    case "AXTextField", "AXDateField", "AXTimeField":
        if sub == "AXSecureTextField" { return "securefield" }
        if sub == "AXSearchField" { return "searchfield" }
        return "textfield"
    case "AXSecureTextField": return "securefield"
    case "AXDateTimeArea" where trying.contains("native-date"): return "textfield"
    case "AXTextArea": return "textarea"
    case "AXComboBox": return "combobox"
    case "AXCheckBox": return sub == "AXSwitch" || sub == "AXToggle" ? "switch" : "checkbox"
    case "AXSwitch": return "switch"
    case "AXRadioButton": return sub == "AXTabButton" ? "tab" : "radio"
    case "AXTab": return "tab"
    case "AXTabGroup": return "tablist"
    case "AXMenu": return "menu"
    case "AXMenuItem", "AXMenuBarItem": return "menuitem"
    case "AXList", "AXOutline", "AXBrowser": return "list"
    case "AXTable", "AXGrid": return "table"
    case "AXRow": return sub == "AXOutlineRow" ? "listitem" : "row"
    case "AXCell": return "cell"
    case "AXSlider": return "slider"
    case "AXIncrementor", "AXStepper": return "stepper"
    case "AXImage": return "image"
    case "AXStaticText": return "text"
    case "AXHeading": return "heading"
    case "AXForm": return "form"
    case "AXSheet": return "dialog"
    case "AXToolbar": return "toolbar"
    case "AXScrollArea": return "scrollarea"
    case "AXWebArea": return "webarea"
    case "AXWindow": return sub == "AXDialog" || sub == "AXSystemDialog" ? "dialog" : "window"
    case "AXGroup", "AXRadioGroup", "AXSplitGroup", "AXLayoutArea", "AXLayoutItem", "AXMatte", "AXLandmarkMain":
        if sub == "AXApplicationDialog" || sub == "AXApplicationAlertDialog" { return "dialog" }
        return "group"
    case "AXCanvas": return "canvas"
    default: return "other"
    }
}

let ACTION_NAMES: [String: String] = [
    "AXPress": "press", "AXIncrement": "increment", "AXDecrement": "decrement", "AXShowMenu": "showMenu",
    "AXConfirm": "confirm", "AXPick": "pick", "AXCancel": "cancel", "AXRaise": "raise",
]

let BASE_ATTRS = ["AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXHelp", "AXEnabled", "AXFocused",
                  "AXPosition", "AXSize", "AXPlaceholderValue", "AXSelected", "AXExpanded", "AXTitleUIElement"]

/// The buttons in a window's corner have no title of their own. Without a name the model
/// can only guess what they do, and one of them closes the window.
let WINDOW_BUTTONS: [String: String] = [
    "AXCloseButton": "Close window", "AXMinimizeButton": "Minimise window",
    "AXZoomButton": "Zoom window", "AXFullScreenButton": "Full screen",
]

/// What the element is called, the way a person would say it.
func nameOf(_ a: [String: CFTypeRef], role: String, value: String?) -> String {
    if let sub = a["AXSubrole"] as? String, let known = WINDOW_BUTTONS[sub] { return known }
    func s(_ k: String) -> String? {
        guard let v = a[k] as? String else { return nil }
        let t = v.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? nil : t
    }
    if role == "text" || role == "heading" && s("AXTitle") == nil {
        if let v = value?.trimmingCharacters(in: .whitespacesAndNewlines), !v.isEmpty { return v }
    }
    if let t = s("AXTitle") { return t }
    if let label = asElement(a["AXTitleUIElement"]) {
        if let v = axStr(label, "AXValue") ?? axStr(label, "AXTitle") {
            let t = v.trimmingCharacters(in: .whitespacesAndNewlines)
            if !t.isEmpty { return t }
        }
    }
    if let d = s("AXDescription") { return d }
    if let p = s("AXPlaceholderValue") { return p }
    if let h = s("AXHelp") { return h }
    return ""
}

/// The first bit of text inside an element that has no name of its own.
func innerText(_ el: AXUIElement, depth: Int = 0) -> String? {
    if depth > 2 { return nil }
    for c in axEls(el, "AXChildren").prefix(6) {
        let role = axStr(c, "AXRole") ?? ""
        if role == "AXStaticText", let v = axStr(c, "AXValue")?.trimmingCharacters(in: .whitespacesAndNewlines), !v.isEmpty { return v }
        if role == "AXImage", let d = axStr(c, "AXDescription"), !d.isEmpty { return d }
        if let t = innerText(c, depth: depth + 1) { return t }
    }
    return nil
}

func checkedOf(_ v: CFTypeRef?) -> Any? {
    if let s = v as? String, trying.contains("native-state") {
        switch s.lowercased() {
        case "1", "true", "on": return true
        case "0", "false", "off": return false
        default: return nil
        }
    }
    guard let n = v as? NSNumber else { return nil }
    switch n.intValue {
    case 0: return false
    case 1: return true
    default: return "mixed"
    }
}

// MARK: - Snapshots

struct StoredSnapshot {
    let pid: pid_t
    let elements: [AXUIElement]
    let roles: [String]
    let names: [String]
    /// For knowing a control again after the app has drawn it anew: which window it was in, and what
    /// was in the list. Empty when the list was cut short, because then nothing in it is sure to be the only one.
    var window: String?
    var known: [Known] = []
    var maxElements = 400
    /// The behaviours being measured when this look was taken. Whatever is done with one of its
    /// elements later is done the same way, whichever request came in between.
    var trying = Set<String>()
}

/// Behaviours that are being measured (packages/core/src/engine/flags.ts), as named in the request
/// being worked on. Empty is the everyday way. Used on the work queue only.
var trying = Set<String>()
/// How much of a name is read. A paragraph on a page is a name too.
var nameMax: Int { trying.contains("whole-text") ? 1000 : 200 }
func takeTrying(_ p: Params) { trying = Set((p.list("tryOut") ?? []).compactMap { $0 as? String }) }

final class SnapshotStore {
    private var order: [String] = []
    private var map: [String: StoredSnapshot] = [:]
    private var counter = 0
    private let lock = NSLock()
    var lastPid: pid_t?

    func put(_ s: StoredSnapshot) -> String {
        lock.lock(); defer { lock.unlock() }
        counter += 1
        let id = "m\(counter)"
        map[id] = s
        order.append(id)
        while order.count > 8 { map.removeValue(forKey: order.removeFirst()) }
        lastPid = s.pid
        return id
    }

    func get(_ id: String) -> StoredSnapshot? {
        lock.lock(); defer { lock.unlock() }
        return map[id]
    }
}

let snapshots = SnapshotStore()

/// Electron apps only build their tree when asked. Asked once per process.
var manualAXAsked = Set<pid_t>()

/// Controls that do nothing but be pressed. One that says it can't be is not telling all it knows.
let PRESSED_BY_PEOPLE: Set<String> = ["button", "link", "checkbox", "switch", "radio", "tab"]

final class Walker {
    var out: [[String: Any]] = []
    var els: [AXUIElement] = []
    var roles: [String] = []
    var names: [String] = []
    /// The list was cut short: the limit or the time ran out, so anything may be missing.
    var truncated = false
    /// Something is scrolled out of view. The rest of the window was still read.
    var offscreen = false
    var visited = 0
    let deadline: Double
    let maxElements: Int
    let clipRect: CGRect?
    let focused: AXUIElement?
    let defaultButton: AXUIElement?
    /// Page content, walked after everything around it: on a long page the list is cut, and the
    /// tabs and toolbar must not be what is lost.
    fileprivate var pages: [(el: AXUIElement, depth: Int, parent: String?, inDialog: Bool, form: String?)] = []
    fileprivate var walkingPages = false
    /// The part of the page that shows, while a page is being walked.
    private var pageEdges: [CGRect] = []
    /// `slivers`: the boxes around what is being walked on a page, outermost first, and where each is in the list.
    private var boxes: [(frame: CGRect, at: Int?)] = []
    /// Of a box that cuts things off, by its place in the list: the kinds of thing it cuts off, and where it is.
    private var cutters: [Int: (kinds: Set<String>, frame: CGRect)] = [:]
    /// The open list in front of the window. It has been read already and is not read twice.
    fileprivate var openOne: AXUIElement?
    /// Controls on pages that a person would press, and how many of them say they can be.
    private var pageControls = 0
    private var pagePressable = 0
    /// The app shows a page with controls, and says of none of them that it can be pressed.
    var pageHalfAwake: Bool { pageControls > 0 && pagePressable == 0 }
    /// A page was read and at least one of its controls says it can be pressed.
    var pageAwake: Bool { pagePressable > 0 }

    init(deadline: Double, maxElements: Int, clipRect: CGRect?, focused: AXUIElement?, defaultButton: AXUIElement?) {
        self.deadline = deadline
        self.maxElements = maxElements
        self.clipRect = clipRect
        self.focused = focused
        self.defaultButton = defaultButton
    }

    func walk(_ el: AXUIElement, depth: Int, parent: String?, inDialog: Bool, form: String?) {
        if truncated { return }
        if depth > 60 { return }
        if nowMs() > deadline || visited > 8000 || out.count >= maxElements {
            truncated = true
            return
        }
        visited += 1
        if let l = openOne, CFEqual(l, el) { return }
        guard let a = axMany(el, BASE_ATTRS) else { return }
        let axRole = a["AXRole"] as? String ?? "AXUnknown"
        let sub = a["AXSubrole"] as? String
        if SKIP_SUBTREE.contains(axRole) { return }
        if axRole == "AXWebArea" && !walkingPages {
            pages.append((el, depth, parent, inDialog, form))
            return
        }
        let role = normRole(axRole, sub)

        var frame: CGRect?
        if let p = axPointOf(a["AXPosition"]), let s = axSizeOf(a["AXSize"]) { frame = CGRect(origin: p, size: s) }
        if let f = frame, let clip = clipRect, f.width > 0, f.height > 0, !f.intersects(clip) {
            // Scrolled out of view: said, not described. What comes after it may well be in view.
            if ACTIONABLE.contains(role) || role == "text" { offscreen = true }
            return
        }

        // On a page, what has no area is not on the screen. Its children may still be.
        var unseen = false
        if walkingPages, trying.contains("pages-below"), let f = frame, role != "webarea" {
            let slivers = trying.contains("slivers")
            let seen = inView(f, edges: slivers ? pageEdges + boxes.map(\.frame) : pageEdges, sliver: slivers ? 1 : 0)
            unseen = seen != .yes
            if slivers, seen == .cutOff, let box = boxes.last(where: { cuts($0.frame, f, thin: f.height <= 1) }), let at = box.at {
                out[at]["more"] = true
                cutters[at, default: ([], box.frame)].kinds.insert(role)
            }
            if seen == .cutOff && (ACTIONABLE.contains(role) || role == "text") { offscreen = true }
        }

        let secure = role == "securefield"
        var value: String?
        var rawValue: CFTypeRef?
        if !secure {
            rawValue = axGet(el, "AXValue")
            if let s = rawValue as? String { value = s }
            else if axRole == "AXDateTimeArea", role == "textfield" { value = dateValue(el) }
        }
        var name = nameOf(a, role: role, value: value)
        let actionable = ACTIONABLE.contains(role)
        if name.isEmpty && actionable && role != "textfield" && role != "textarea" && role != "searchfield" && role != "securefield" {
            name = innerText(el) ?? ""
        }

        // `rows-below`: a native table or outline that has more rows than it shows.
        var shownRows: (rows: [AXUIElement], total: Int, from: Int)?
        if trying.contains("rows-below"), !walkingPages, axRole == "AXTable" || axRole == "AXOutline" {
            let all = axEls(el, "AXRows")
            let seen = axEls(el, "AXVisibleRows")
            if !seen.isEmpty, seen.count < all.count, all.count <= 5000 {
                let first = all.firstIndex(where: { CFEqual($0, seen[0]) }) ?? 0
                shownRows = (seen, all.count, first + 1)
                offscreen = true
            }
        }

        let include: Bool
        if unseen { include = false }
        else if actionable { include = frame.map { $0.width > 0 && $0.height > 0 } ?? true }
        else if ["text", "heading", "image", "row", "cell", "listitem", "dialog", "webarea", "form", "tablist", "menu",
                 "list", "table", "toolbar", "group", "scrollarea", "canvas", "other"].contains(role) {
            include = !name.isEmpty || role == "dialog" || role == "webarea" || role == "canvas"
        } else { include = !name.isEmpty }

        var myRef = parent
        var dialogHere = inDialog || role == "dialog"
        var formHere = form
        if include {
            let ref = "e\(out.count + 1)"
            myRef = ref
            if role == "form" { formHere = ref }
            var d: [String: Any] = [
                "ref": ref, "role": role, "nativeRole": sub.map { "\(axRole)/\($0)" } ?? axRole,
                "name": clip(name, nameMax), "enabled": (a["AXEnabled"] as? Bool) ?? true,
                "focused": focused.map { CFEqual($0, el) } ?? false, "secure": secure, "depth": depth,
            ]
            if name.isEmpty { d["unnamed"] = true }
            if let f = frame { d["bounds"] = rectJSON(f) }
            if let p = parent { d["parent"] = p }
            if dialogHere { d["inDialog"] = true }
            if let f = form { d["form"] = f }
            if let db = defaultButton, CFEqual(db, el) { d["isDefault"] = true }
            if let desc = a["AXDescription"] as? String, !desc.isEmpty, desc != name { d["description"] = clip(desc, 200) }
            if axRole == "AXDateTimeArea", role == "textfield" { d["description"] = "a date field: fill it as \(datePartsOf(el).form)" }
            if let sel = a["AXSelected"] as? Bool { d["selected"] = sel }
            if let ex = a["AXExpanded"] as? Bool { d["expanded"] = ex }
            switch role {
            case "checkbox", "switch", "radio":
                if let c = checkedOf(rawValue) { d["checked"] = c }
            case "tab":
                if let c = checkedOf(rawValue) as? Bool { d["selected"] = c }
            case "text", "heading":
                break
            case "slider", "stepper":
                if let n = rawValue as? NSNumber { d["value"] = n.stringValue }
                // The range and the app's own wording ("0:38 of 6:45") let the model set it in one step.
                if let n = axGet(el, "AXMinValue") as? NSNumber { d["min"] = n.doubleValue }
                if let n = axGet(el, "AXMaxValue") as? NSNumber { d["max"] = n.doubleValue }
                if let t = axGet(el, "AXValueDescription") as? String, !t.isEmpty { d["valueText"] = clip(t, 120) }
            default:
                if var v = value, !secure {
                    if role == "textfield" || role == "searchfield", v.hasSuffix("\n") { v.removeLast() }
                    if !v.isEmpty && v != name { d["value"] = clip(v, 2000) }
                }
            }
            if actionable || role == "row" || role == "cell" || role == "listitem" {
                let acts = axActions(el).compactMap { ACTION_NAMES[$0] }
                if !acts.isEmpty { d["actions"] = acts } else { d["actions"] = [] as [String] }
                if walkingPages && PRESSED_BY_PEOPLE.contains(role) {
                    pageControls += 1
                    if acts.contains("press") { pagePressable += 1 }
                }
            } else { d["actions"] = [] as [String] }
            if let r = shownRows { d["rows"] = ["total": r.total, "from": r.from, "to": r.from + r.rows.count - 1] }
            out.append(d)
            els.append(el)
            roles.append(role)
            names.append(clip(name, nameMax))
        }
        if dialogHere == false && axRole == "AXSheet" { dialogHere = true }
        if LEAF_ROLES.contains(role) && !(role == "popup" && (a["AXExpanded"] as? Bool) == true) {
            // A menu, a small panel or a sheet may hang under a control. It is on the screen, so it is read.
            if trying.contains("open-list"), !walkingPages, role == "popup" || role == "button" {
                for c in axEls(el, "AXChildren") {
                    switch axStr(c, "AXRole") {
                    case "AXMenu":
                        for item in axEls(c, "AXChildren") {
                            guard let title = axStr(item, "AXTitle"), !title.isEmpty else { continue }
                            if addMenu(item, title: title, depth: depth + 1, parent: myRef, expanded: nil) == nil { return }
                        }
                    case "AXPopover", "AXSheet":
                        walk(c, depth: depth + 1, parent: myRef, inDialog: true, form: formHere)
                    default: break
                    }
                    if truncated { return }
                }
            }
            return
        }
        if role == "combobox" && (a["AXExpanded"] as? Bool) != true { return }
        let boxed = walkingPages && role != "webarea" && frame != nil
        if boxed, let f = frame { boxes.append((f, include ? out.count - 1 : nil)) }
        defer { if boxed { boxes.removeLast() } }
        for c in axEls(el, "AXChildren") {
            // Of a table that shows only some of its rows, only those rows are on the screen.
            if let r = shownRows, axStr(c, "AXRole") == "AXRow", !r.rows.contains(where: { CFEqual($0, c) }) { continue }
            walk(c, depth: include ? depth + 1 : depth, parent: myRef, inDialog: dialogHere, form: formHere)
            if truncated { return }
        }
    }
}

extension Walker {
    /// The list without what has left its box. Just after a scroll a browser may still give a row the
    /// place it moved to, above or below the box that cuts it off, where a press would land on something
    /// else. Only things of a kind the box is known to cut off, and directly in it: a menu that opens
    /// from a row lies outside the box as well, and shows.
    var shown: [[String: Any]] {
        if cutters.isEmpty { return out }
        return out.filter { d in
            guard let p = d["parent"] as? String, let n = Int(p.dropFirst()), let c = cutters[n - 1],
                  let role = d["role"] as? String, c.kinds.contains(role), let b = d["bounds"] as? [String: Any],
                  let x = b["x"] as? Double, let y = b["y"] as? Double, let w = b["width"] as? Double, let h = b["height"] as? Double else { return true }
            return !leftBox(CGRect(x: x, y: y, width: w, height: h), c.frame)
        }
    }

    /// The pages set aside by `walk`, in the order they were found.
    func walkPages() {
        walkingPages = true
        for p in pages {
            pageEdges = [axFrame(p.el), axEl(p.el, "AXParent").flatMap { axFrame($0) }].compactMap { f in
                guard let f else { return nil }
                return clipRect.map { f.intersection($0) } ?? f
            }
            walk(p.el, depth: p.depth, parent: p.parent, inDialog: p.inDialog, form: p.form)
        }
        pages = []
    }

    /// What each thing in the list is, what it is called, and the texts just before and after it.
    var known: [Known] {
        let isText: (Int) -> Bool = { !self.names[$0].isEmpty && (self.roles[$0] == "text" || self.roles[$0] == "heading") }
        var beside = ""
        var all: [Known] = roles.indices.map { i in
            defer { if isText(i) { beside = names[i] } }
            return Known(role: roles[i], name: names[i], beside: beside, inDialog: (out[i]["inDialog"] as? Bool) == true, control: ACTIONABLE.contains(roles[i]))
        }
        var after = ""
        for i in all.indices.reversed() {
            all[i].after = after
            if isText(i) { after = names[i] }
        }
        return all
    }

    /// The app's menus, read without opening them. A menu's commands are listed only once Bungee
    /// has asked for that menu (`menuShown`). The first item, the Apple menu, belongs to the system.
    func walkMenus(_ app: AXUIElement, shown: [String]) {
        guard !truncated, let bar = axEl(app, "AXMenuBar") else { return }
        for (i, top) in axEls(bar, "AXChildren").enumerated() where i > 0 {
            guard let title = axStr(top, "AXTitle"), !title.isEmpty else { continue }
            let open = shown.first == title
            guard let ref = addMenu(top, title: title, depth: 1, parent: nil, expanded: open) else { return }
            if open { walkMenu(top, shown: Array(shown.dropFirst()), depth: 2, parent: ref) }
        }
    }

    /// The rows of a list that is open in front of the window. They have a place on the screen,
    /// unlike the commands of a menu that is read without being opened.
    func walkOpenList(_ list: AXUIElement) {
        openOne = list
        let rows = axEls(list, "AXChildren")
        if rows.count > MENU_ITEMS_MAX { offscreen = true }
        for row in rows.prefix(MENU_ITEMS_MAX) {
            guard let title = axStr(row, "AXTitle"), !title.isEmpty else { continue }
            guard addMenu(row, title: title, depth: 1, parent: nil, expanded: menuOf(row) != nil ? false : nil) != nil else { return }
            if let f = axFrame(row), f.width > 0, f.height > 0 { out[out.count - 1]["bounds"] = rectJSON(f) }
        }
    }

    private func walkMenu(_ owner: AXUIElement, shown: [String], depth: Int, parent: String) {
        guard let menu = menuOf(owner) else { return }
        for item in axEls(menu, "AXChildren").prefix(MENU_ITEMS_MAX) {
            guard let title = axStr(item, "AXTitle"), !title.isEmpty else { continue }
            let hasMore = menuOf(item) != nil
            let open = hasMore && shown.first == title
            guard let ref = addMenu(item, title: title, depth: depth, parent: parent, expanded: hasMore ? open : nil) else { return }
            if open { walkMenu(item, shown: Array(shown.dropFirst()), depth: depth + 1, parent: ref) }
        }
    }

    /// Nil when the list is full or time is up. No bounds: a closed menu has no place on the screen.
    private func addMenu(_ el: AXUIElement, title: String, depth: Int, parent: String?, expanded: Bool?) -> String? {
        if out.count >= maxElements || nowMs() > deadline { truncated = true; return nil }
        let ref = "e\(out.count + 1)"
        let name = clip(title, 200)
        var d: [String: Any] = [
            "ref": ref, "role": "menuitem", "nativeRole": axStr(el, "AXRole") ?? "AXMenuItem", "name": name,
            "enabled": axBoolean(el, "AXEnabled") ?? true, "focused": false, "secure": false, "depth": depth, "actions": ["press"],
        ]
        if let p = parent { d["parent"] = p }
        if let e = expanded { d["expanded"] = e }
        if let mark = axStr(el, "AXMenuItemMarkChar"), !mark.isEmpty { d["checked"] = true }
        out.append(d)
        els.append(el)
        roles.append("menuitem")
        names.append(name)
        return ref
    }
}

func appJSON(_ app: NSRunningApplication) -> [String: Any] {
    let isPlayground = playgroundPids.contains(app.processIdentifier)
    return [
        "name": isPlayground ? PLAYGROUND_NAME : app.localizedName ?? app.bundleIdentifier ?? "pid \(app.processIdentifier)",
        "appId": isPlayground ? PLAYGROUND_ID : app.bundleIdentifier ?? "pid:\(app.processIdentifier)",
        "pid": Int(app.processIdentifier),
        "frontmost": app.isActive || NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier,
        "isOwn": ownPids.contains(app.processIdentifier),
    ]
}

func runningApp(_ appId: String) -> NSRunningApplication? {
    if appId.hasPrefix("pid:"), let n = Int32(appId.dropFirst(4)) { return NSRunningApplication(processIdentifier: n) }
    if appId == PLAYGROUND_ID || appId.caseInsensitiveCompare(PLAYGROUND_NAME) == .orderedSame {
        return playgroundPids.sorted().lazy.compactMap { NSRunningApplication(processIdentifier: $0) }.first
    }
    let apps = NSWorkspace.shared.runningApplications
    return apps.first { $0.bundleIdentifier == appId } ?? apps.first { $0.localizedName?.caseInsensitiveCompare(appId) == .orderedSame }
}

/// The app the person is working in. Bungee's own bar can hold keyboard focus
/// without being that app, so own processes are skipped: then the frontmost
/// app, then the owner of the topmost ordinary window on screen.
func frontApp() -> NSRunningApplication? {
    let own = ownPids
    if AXIsProcessTrusted(), let el = axEl(AXUIElementCreateSystemWide(), "AXFocusedApplication"), let pid = axPid(el), !own.contains(pid) {
        return NSRunningApplication(processIdentifier: pid)
    }
    if let app = NSWorkspace.shared.frontmostApplication, !own.contains(app.processIdentifier) { return app }
    // Bungee is in front (the person is typing in its bar): the app they were using just before.
    if let app = RecentApps.shared.lastOther() { return app }
    if let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] {
        for w in list where (w[kCGWindowLayer as String] as? NSNumber)?.intValue == 0 {
            guard let pid = (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value, !own.contains(pid),
                  let app = NSRunningApplication(processIdentifier: pid), app.activationPolicy == .regular else { continue }
            return app
        }
    }
    return nil
}

func targetWindow(_ app: AXUIElement, windowId: String?, pid: pid_t) -> AXUIElement? {
    let wins = axEls(app, "AXWindows")
    if let id = windowId, let match = wins.first(where: { windowIdOf($0, pid: pid) == id }) { return match }
    return axEl(app, "AXFocusedWindow") ?? axEl(app, "AXMainWindow") ?? wins.first
}

/// The window server's own number for an accessibility window. It is not in the public headers,
/// so it is looked up when the helper starts: on a system without it the frame is compared instead.
private typealias AXWindowNumber = @convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError
private let axWindowNumber: AXWindowNumber? = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "_AXUIElementGetWindow").map { unsafeBitCast($0, to: AXWindowNumber.self) }

/// Window ids come from the window server. The system is asked which window this is; only when it
/// does not say is the window matched by owner and frame, which two windows of one app can share.
func windowIdOf(_ win: AXUIElement, pid: pid_t) -> String {
    if let ask = axWindowNumber {
        var n: CGWindowID = 0
        if ask(win, &n) == .success, n != 0 { return "cg:\(n)" }
    }
    let f = axFrame(win) ?? .zero
    if let list = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
       let n = windowWithFrame(f, pid: pid, in: list) {
        return "cg:\(n)"
    }
    return "ax:\(pid):\(Int(f.minX)),\(Int(f.minY)),\(Int(f.width))x\(Int(f.height))"
}

let SYSTEM_PROMPT_APPS: Set<String> = ["com.apple.SecurityAgent", "com.apple.UserNotificationCenter", "com.apple.coreservices.uiagent",
                                       "com.apple.LocalAuthentication.UIAgent", "com.apple.universalaccessAuthWarn",
                                       "com.apple.accessibility.universalAccessAuthWarn", "com.apple.TCC.TCCUIAgent"]

func windowJSON(_ win: AXUIElement, app: NSRunningApplication) -> [String: Any] {
    let pid = app.processIdentifier
    var d: [String: Any] = [
        "id": windowIdOf(win, pid: pid), "app": appJSON(app), "title": axStr(win, "AXTitle") ?? "",
        "bounds": rectJSON(axFrame(win) ?? .zero), "focused": axBoolean(win, "AXFocused") ?? axBoolean(win, "AXMain") ?? false,
        "minimized": axBoolean(win, "AXMinimized") ?? false,
    ]
    if let e = axBoolean(win, "AXEdited") { d["documentEdited"] = e }
    if let f = axBoolean(win, "AXFullScreen") { d["fullScreen"] = f }
    // A bubble or a list that drops down has no close button; it goes away by itself.
    if axEl(win, "AXCloseButton") == nil, d["fullScreen"] as? Bool != true { d["popup"] = true }
    if let b = app.bundleIdentifier, SYSTEM_PROMPT_APPS.contains(b) { d["isSystemPrompt"] = true }
    return d
}

/// Reads a window, the app's menus and the pages in the window, in that order.
func readWindow(_ appEl: AXUIElement, pid: pid_t, win: AXUIElement?, menus: Bool, focused: AXUIElement?, deadline: Double, maxElements: Int, open: AXUIElement? = nil) -> Walker {
    let walker = Walker(deadline: deadline, maxElements: maxElements, clipRect: win.flatMap { axFrame($0) },
                        focused: focused, defaultButton: win.flatMap { axEl($0, "AXDefaultButton") })
    if let open { walker.walkOpenList(open) }
    if let win {
        // Sheets and dialogs attached to the window come first: they are what the person sees on top.
        for sheet in axEls(win, "AXChildren") where axStr(sheet, "AXRole") == "AXSheet" {
            walker.walk(sheet, depth: 1, parent: nil, inDialog: true, form: nil)
        }
        for c in axEls(win, "AXChildren") where axStr(c, "AXRole") != "AXSheet" {
            walker.walk(c, depth: 1, parent: nil, inDialog: axStr(win, "AXSubrole") == "AXDialog", form: nil)
        }
    }
    if menus { walker.walkMenus(appEl, shown: menuShown.flatMap { $0.pid == pid ? $0.path : nil } ?? []) }
    walker.walkPages()
    return walker
}

/// Apps asked for everything they know about their windows. They are told when Bungee is done.
final class Woken {
    private var pids = Set<pid_t>()
    private let lock = NSLock()
    private var closing = false
    /// What came of the last request, for whoever looks into a page that stays half described.
    private(set) var last = ""
    private var askedAt: [pid_t: Double] = [:]
    /// Which apps were asked, kept on disk: a helper that is killed can't tell them it is done,
    /// so the next one does.
    private let note = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("app.bungee.helper.woken")

    private func write() {
        let lines = pids.compactMap { pid in NSRunningApplication(processIdentifier: pid)?.bundleIdentifier.map { "\(pid) \($0)" } }
        if lines.isEmpty { try? FileManager.default.removeItem(at: note) } else { try? lines.joined(separator: "\n").write(to: note, atomically: true, encoding: .utf8) }
    }

    /// Tells the apps an earlier helper asked, and never told it was done. Only an app that is
    /// still the same one: a process number is used again.
    func tidyUp() {
        guard let text = try? String(contentsOf: note, encoding: .utf8) else { return }
        for line in text.split(separator: "\n") {
            let parts = line.split(separator: " ", maxSplits: 1)
            guard parts.count == 2, let pid = pid_t(parts[0]), NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == String(parts[1]) else { continue }
            _ = AXUIElementSetAttributeValue(AXUIElementCreateApplication(pid), "AXEnhancedUserInterface" as CFString, kCFBooleanFalse)
        }
        try? FileManager.default.removeItem(at: note)
    }

    /// Asks an app once to describe its pages in full. An app can answer "not implemented" and do it all the
    /// same, and the switch reads on only a moment later. So whatever the answer, it counts as asked.
    func wake(_ appEl: AXUIElement, pid: pid_t) {
        lock.lock(); defer { lock.unlock() }
        if closing || pids.contains(pid) { return }
        if axBoolean(appEl, "AXEnhancedUserInterface") == true {
            // Someone else asked. Bungee did not switch it on and will not switch it off, but the page may still be on its way.
            if askedAt[pid] == nil { askedAt[pid] = nowMs() }
            last = "already on"
            return
        }
        let answer = AXUIElementSetAttributeValue(appEl, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
        last = "asked, answer \(answer.rawValue)"
        askedAt[pid] = nowMs()
        pids.insert(pid)
        write()
    }

    /// How much longer an app that was asked may take to describe its pages in full. One whose switch still
    /// reads off after three seconds did mean no.
    func stillWaking(_ pid: pid_t) -> Double {
        lock.lock(); defer { lock.unlock() }
        guard let at = askedAt[pid] else { return 0 }
        let left = at + WAKE_MS - nowMs()
        if left <= 0 { return 0 }
        if nowMs() - at > 3000, axBoolean(AXUIElementCreateApplication(pid), "AXEnhancedUserInterface") != true { return 0 }
        return left
    }

    func letGo() {
        lock.lock(); defer { lock.unlock() }
        closing = true
        for pid in pids { _ = AXUIElementSetAttributeValue(AXUIElementCreateApplication(pid), "AXEnhancedUserInterface" as CFString, kCFBooleanFalse) }
        pids = []
        write()
    }
}
let woken = Woken()
let WAKE_MS: Double = 5000

func snapshot(_ p: Params) throws -> [String: Any] {
    takeTrying(p)
    guard AXIsProcessTrusted() else { throw HelperError(code: "permission", msg: "Accessibility permission is not granted.") }
    settleMenu()
    let started = nowMs()
    let locked = screenLocked()
    let timeout = max(200, p.num("timeoutMs") ?? 3000)
    let maxEls = max(10, p.int("maxElements") ?? 400)
    let app: NSRunningApplication?
    if let id = p.str("appId") { app = runningApp(id) } else { app = frontApp() }
    guard let app else {
        return ["app": NSNull(), "window": NSNull(), "elements": [] as [Any], "truncated": false, "secureFocus": IsSecureEventInputEnabled(), "screenLocked": locked,
                "elapsedMs": nowMs() - started, "takenAt": Date().timeIntervalSince1970 * 1000, "id": snapshots.put(StoredSnapshot(pid: 0, elements: [], roles: [], names: []))]
    }
    let pid = app.processIdentifier
    let appEl = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(appEl, Float(min(1.0, timeout / 2000)))
    if !manualAXAsked.contains(pid) {
        manualAXAsked.insert(pid)
        // Two kinds of app keep the inside of their windows to themselves until they are asked.
        // One waits to be asked what it is; the other has a switch of its own.
        _ = axStr(appEl, "AXRole")
        if AXUIElementSetAttributeValue(appEl, "AXManualAccessibility" as CFString, kCFBooleanTrue) == .success { usleep(150_000) }
    }
    let focusedEl = axEl(appEl, "AXFocusedUIElement")
    let focusedSecure = focusedEl.map { (axStr($0, "AXSubrole") == "AXSecureTextField") } ?? false
    let secureFocus = focusedSecure || IsSecureEventInputEnabled()

    if ownPids.contains(pid) {
        // Bungee never describes its own windows to a model.
        let id = snapshots.put(StoredSnapshot(pid: pid, elements: [], roles: [], names: []))
        return ["id": id, "app": appJSON(app), "window": NSNull(), "elements": [] as [Any], "truncated": false,
                "secureFocus": secureFocus, "screenLocked": locked, "elapsedMs": nowMs() - started, "takenAt": Date().timeIntervalSince1970 * 1000]
    }

    let win = targetWindow(appEl, windowId: p.str("window"), pid: pid)
    let menus = win != nil || p.str("window") == nil
    let list = trying.contains("open-list") ? openList(appEl, pid: pid) : .none
    var open: AXUIElement?
    if case .listed(let l, _) = list { open = l }
    func read(_ deadline: Double) -> Walker { readWindow(appEl, pid: pid, win: win, menus: menus, focused: focusedEl, deadline: deadline, maxElements: maxEls, open: open) }
    let walker = read(started + timeout)
    // Everything is there but what can be done with it. The look does not wait for that: a press does, if it comes first.
    if trying.contains("full-tree"), walker.pageHalfAwake { woken.wake(appEl, pid: pid) }
    let id = snapshots.put(StoredSnapshot(pid: pid, elements: walker.els, roles: walker.roles, names: walker.names,
                                          window: win.map { windowIdOf($0, pid: pid) }, known: walker.truncated ? [] : walker.known, maxElements: maxEls, trying: trying))
    var d: [String: Any] = [
        "id": id, "takenAt": Date().timeIntervalSince1970 * 1000, "app": appJSON(app),
        "window": win.map { windowJSON($0, app: app) } ?? NSNull(), "elements": walker.shown, "truncated": walker.truncated, "offscreen": walker.offscreen,
        "secureFocus": secureFocus, "screenLocked": locked, "elapsedMs": nowMs() - started,
    ]
    if walker.pageHalfAwake { d["halfAwake"] = woken.last }
    switch list {
    case .none: break
    case .listed(_, let by): d["openList"] = by
    case .unlisted: d["openList"] = "unlisted"
    }
    return d
}

// MARK: - Finding an element again

enum Resolved {
    case ok(AXUIElement, pid: pid_t, role: String)
    case gone
    case changed(String)
    case own
}

/// The app has drawn its window anew and the control Bungee saw is no more. This is the same one in
/// the same window as it is now, or nil if there is any doubt.
func findAgain(_ snap: StoredSnapshot, _ index: Int) -> AXUIElement? {
    guard trying.contains("find-again"), !snap.known.isEmpty, let window = snap.window else { return nil }
    let appEl = AXUIElementCreateApplication(snap.pid)
    AXUIElementSetMessagingTimeout(appEl, 0.75)
    guard let win = targetWindow(appEl, windowId: window, pid: snap.pid), windowIdOf(win, pid: snap.pid) == window else { return nil }
    let now = readWindow(appEl, pid: snap.pid, win: win, menus: false, focused: nil, deadline: nowMs() + 1500, maxElements: snap.maxElements)
    if now.truncated { return nil }
    return sameOne(index, then: snap.known, now: now.known).map { now.els[$0] }
}

func resolve(_ t: Params?) -> Resolved {
    guard let t, let sid = t.str("snapshotId"), let ref = t.str("ref"), let snap = snapshots.get(sid),
          ref.hasPrefix("e"), let idx = Int(ref.dropFirst()), idx >= 1, idx <= snap.elements.count else { return .gone }
    if ownPids.contains(snap.pid) { return .own }
    trying = snap.trying
    var el = snap.elements[idx - 1]
    var attrs = axMany(el, BASE_ATTRS)
    if attrs?["AXRole"] == nil, let again = findAgain(snap, idx - 1) {
        el = again
        attrs = axMany(el, BASE_ATTRS)
    }
    guard let a = attrs, let axRole = a["AXRole"] as? String else { return .gone }
    let role = normRole(axRole, a["AXSubrole"] as? String)
    if let exp = t.obj("expect") {
        let wantRole = exp.str("role") ?? role
        let wantName = exp.str("name") ?? ""
        if wantRole != role { return .changed("It is now a \(role), not a \(wantRole).") }
        if !wantName.isEmpty {
            let value = role == "securefield" ? nil : axStr(el, "AXValue")
            var name = nameOf(a, role: role, value: value)
            if name.isEmpty { name = innerText(el) ?? "" }
            if clip(name, nameMax) != wantName { return .changed("It is now called \"\(clip(name, 60))\".") }
        }
    }
    return .ok(el, pid: snap.pid, role: role)
}

func datePartsOf(_ el: AXUIElement) -> DateParts { DateParts(bits: (axGet(el, "AXDateTimeComponents") as? NSNumber)?.intValue) }

/// What a native date field holds, as text. Nil for anything else.
func dateValue(_ el: AXUIElement) -> String? {
    guard trying.contains("native-date"), axStr(el, "AXRole") == "AXDateTimeArea", let d = axGet(el, "AXValue") as? Date else { return nil }
    return dateText(d, datePartsOf(el))
}

func readState(_ el: AXUIElement, role: String) -> [String: Any] {
    var d: [String: Any] = [:]
    d["enabled"] = axBoolean(el, "AXEnabled") ?? true
    d["focused"] = axBoolean(el, "AXFocused") ?? false
    if role == "securefield" { return d }
    let v = axGet(el, "AXValue")
    switch role {
    case "checkbox", "switch", "radio":
        if let c = checkedOf(v) { d["checked"] = c }
    case "tab":
        if let c = checkedOf(v) as? Bool { d["selected"] = c }
    case "popup", "combobox":
        if let s = v as? String { d["selectedOption"] = s; d["value"] = s }
    case "slider", "stepper":
        if let n = v as? NSNumber { d["value"] = n.stringValue }
    default:
        if role == "textfield", let s = dateValue(el) { d["value"] = s }
        else if var s = v as? String {
            if role == "textfield" || role == "searchfield", s.hasSuffix("\n") { s.removeLast() }
            d["value"] = s
        }
    }
    if let sel = axBoolean(el, "AXSelected") { d["selected"] = sel }
    if let ex = axBoolean(el, "AXExpanded") { d["expanded"] = ex }
    if let r = axRangeOf(axGet(el, "AXSelectedTextRange")) { d["selection"] = ["start": r.location, "end": r.location + r.length] }
    return d
}
