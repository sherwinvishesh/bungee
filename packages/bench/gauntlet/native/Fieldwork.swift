// Fieldwork: the Gauntlet's native Mac practice app. It draws the window, menus, sheets and
// tables a scene describes, and writes every change to that scene's log. Only the test runner
// starts it:  Fieldwork <scene.json> <log.jsonl>

import AppKit

typealias J = [String: Any]

func str(_ j: J, _ k: String) -> String { j[k] as? String ?? "" }
func num(_ j: J, _ k: String, _ d: Double) -> Double { (j[k] as? NSNumber)?.doubleValue ?? d }
func list(_ j: J, _ k: String) -> [J] { j[k] as? [J] ?? [] }
func strings(_ j: J, _ k: String) -> [String] { j[k] as? [String] ?? [] }
func yes(_ j: J, _ k: String) -> Bool { j[k] as? Bool ?? false }

/// A closure that AppKit can send an action to.
final class Act: NSObject {
    let f: (Any?) -> Void
    init(_ f: @escaping (Any?) -> Void) { self.f = f }
    @objc func go(_ s: Any?) { f(s) }
}

/// Drawn by hand, and says nothing to accessibility: only a picture shows what is in it.
final class Drawn: NSView {
    var shapes: [J] = []
    var hit: (String) -> Void = { _ in }
    var picked: () -> String = { "" }
    override var isFlipped: Bool { true }
    override func isAccessibilityElement() -> Bool { false }
    override func draw(_ r: NSRect) {
        NSColor.textBackgroundColor.setFill()
        bounds.fill()
        for s in shapes {
            let b = NSRect(x: num(s, "x", 0), y: num(s, "y", 0), width: num(s, "w", 80), height: num(s, "h", 40))
            (picked() == str(s, "key") ? NSColor.controlAccentColor : NSColor.unemphasizedSelectedContentBackgroundColor).setFill()
            NSBezierPath(roundedRect: b, xRadius: 6, yRadius: 6).fill()
            (str(s, "text") as NSString).draw(at: NSPoint(x: b.minX + 8, y: b.midY - 8), withAttributes: [.font: NSFont.systemFont(ofSize: 13), .foregroundColor: NSColor.labelColor])
        }
    }
    override func mouseDown(with e: NSEvent) {
        let p = convert(e.locationInWindow, from: nil)
        for s in shapes where NSRect(x: num(s, "x", 0), y: num(s, "y", 0), width: num(s, "w", 80), height: num(s, "h", 40)).contains(p) { hit(str(s, "key")) }
        needsDisplay = true
    }
}

final class Table: NSObject, NSTableViewDataSource, NSTableViewDelegate, NSTextFieldDelegate {
    let id: String, spec: J, app: Fieldwork, view = NSTableView()
    static let kind = NSPasteboard.PasteboardType("test.fieldwork.row")
    init(_ spec: J, _ app: Fieldwork) {
        self.spec = spec; self.app = app; id = str(spec, "id")
        super.init()
        for c in strings(spec, "columns") {
            let col = NSTableColumn(identifier: .init(c))
            col.title = c
            col.width = 150
            view.addTableColumn(col)
        }
        view.dataSource = self
        view.delegate = self
        view.usesAlternatingRowBackgroundColors = true
        view.allowsMultipleSelection = yes(spec, "multi")
        view.setAccessibilityLabel(str(spec, "label"))
        if yes(spec, "reorder") { view.registerForDraggedTypes([Table.kind]) }
        if spec["menu"] != nil {
            view.menu = NSMenu()
            for m in list(spec, "menu") {
                view.menu!.addItem(app.item(m, before: { [weak self] in
                    guard let self, self.view.clickedRow >= 0 else { return }
                    if !self.view.selectedRowIndexes.contains(self.view.clickedRow) { self.view.selectRowIndexes([self.view.clickedRow], byExtendingSelection: false) }
                }))
            }
        }
        if let ops = spec["double"] as? [J] {
            let a = app.keep(Act { [weak self] _ in if (self?.view.clickedRow ?? -1) >= 0 { app.run(ops) } })
            view.target = a
            view.doubleAction = #selector(Act.go(_:))
        }
    }
    var rows: [J] { get { app.S[id] as? [J] ?? [] } set { app.S[id] = newValue } }
    /// The rows shown: all, or those that match the search field named in the scene.
    var shown: [Int] {
        let q = (app.S[str(spec, "filter")] as? String ?? "").lowercased()
        return rows.indices.filter { i in q.isEmpty || rows[i].values.contains { "\($0)".lowercased().contains(q) } }
    }
    func selected() -> [Int] { let s = shown; return view.selectedRowIndexes.compactMap { $0 < s.count ? s[$0] : nil } }
    func numberOfRows(in t: NSTableView) -> Int { shown.count }
    func tableView(_ t: NSTableView, viewFor c: NSTableColumn?, row: Int) -> NSView? {
        guard let c = c?.identifier.rawValue else { return nil }
        let at = shown[row], v = rows[at][c]
        if let on = v as? Bool, v is NSNumber, CFGetTypeID(v as CFTypeRef) == CFBooleanGetTypeID() {
            let b = NSButton(checkboxWithTitle: "", target: app.keep(Act { [weak self] s in
                self?.rows[at][c] = (s as? NSButton)?.state == .on
                self?.app.log("cell")
            }), action: #selector(Act.go(_:)))
            b.state = on ? .on : .off
            if !yes(spec, "mute") { b.setAccessibilityLabel(c) }
            return b
        }
        let f = NSTextField(labelWithString: v.map { "\($0)" } ?? "")
        if strings(spec, "edit").contains(c) {
            f.isEditable = true
            f.delegate = self
            f.tag = at
            f.identifier = .init(c)
        }
        return f
    }
    func controlTextDidEndEditing(_ n: Notification) {
        guard let f = n.object as? NSTextField, let c = f.identifier?.rawValue, f.tag < rows.count, "\(rows[f.tag][c] ?? "")" != f.stringValue else { return }
        rows[f.tag][c] = f.stringValue
        app.log("cell")
    }
    func tableViewSelectionDidChange(_ n: Notification) {
        app.S["\(id).selected"] = selected().map { rows[$0][strings(spec, "columns")[0]] ?? "" }
        app.log("select")
    }
    func tableView(_ t: NSTableView, pasteboardWriterForRow row: Int) -> NSPasteboardWriting? {
        guard yes(spec, "reorder") else { return nil }
        let i = NSPasteboardItem()
        i.setString(String(row), forType: Table.kind)
        return i
    }
    func tableView(_ t: NSTableView, validateDrop i: NSDraggingInfo, proposedRow: Int, proposedDropOperation o: NSTableView.DropOperation) -> NSDragOperation {
        if o == .on { t.setDropRow(proposedRow, dropOperation: .above) }
        return .move
    }
    func tableView(_ t: NSTableView, acceptDrop i: NSDraggingInfo, row: Int, dropOperation: NSTableView.DropOperation) -> Bool {
        guard let s = i.draggingPasteboard.string(forType: Table.kind), let from = Int(s) else { return false }
        var r = rows
        let moved = r.remove(at: from)
        r.insert(moved, at: from < row ? row - 1 : row)
        rows = r
        app.log("reorder")
        t.reloadData()
        return true
    }
}

final class Node { let name: String; let kids: [Node]; init(_ j: J) { name = str(j, "text"); kids = list(j, "of").map(Node.init) } }

final class Outline: NSObject, NSOutlineViewDataSource, NSOutlineViewDelegate {
    let id: String, roots: [Node], app: Fieldwork, view = NSOutlineView()
    init(_ spec: J, _ app: Fieldwork) {
        self.app = app; id = str(spec, "id"); roots = list(spec, "tree").map(Node.init)
        super.init()
        let c = NSTableColumn(identifier: .init("name"))
        c.title = str(spec, "label")
        c.width = 300
        view.addTableColumn(c)
        view.outlineTableColumn = c
        view.dataSource = self
        view.delegate = self
        view.setAccessibilityLabel(str(spec, "label"))
    }
    func outlineView(_ o: NSOutlineView, numberOfChildrenOfItem i: Any?) -> Int { (i as? Node)?.kids.count ?? roots.count }
    func outlineView(_ o: NSOutlineView, child n: Int, ofItem i: Any?) -> Any { (i as? Node)?.kids[n] ?? roots[n] }
    func outlineView(_ o: NSOutlineView, isItemExpandable i: Any) -> Bool { !((i as? Node)?.kids.isEmpty ?? true) }
    func outlineView(_ o: NSOutlineView, viewFor c: NSTableColumn?, item: Any) -> NSView? { NSTextField(labelWithString: (item as? Node)?.name ?? "") }
    func outlineViewSelectionDidChange(_ n: Notification) {
        var path: [String] = []
        var at: Any? = view.item(atRow: view.selectedRow)
        while let x = at as? Node { path.insert(x.name, at: 0); at = view.parent(forItem: x) }
        app.S[id] = path.joined(separator: "/")
        app.log("select")
    }
}

final class Fieldwork: NSObject, NSApplicationDelegate, NSWindowDelegate, NSTextFieldDelegate, NSTextViewDelegate, NSMenuItemValidation, NSToolbarDelegate, NSComboBoxDelegate, NSSearchFieldDelegate {
    var S: J = [:]
    let spec: J, out: FileHandle
    var kept: [AnyObject] = []
    var windows: [String: NSWindow] = [:]
    var popovers: [String: NSPopover] = [:]
    var tables: [String: Table] = [:]
    var bound: [(NSTextField, String)] = []
    var fields: [String: NSView] = [:]
    var bars: [String: J] = [:]
    var lastPressed: NSView?

    init(_ spec: J, _ out: FileHandle) { self.spec = spec; self.out = out; S = spec["state"] as? J ?? [:] }

    func keep<T: AnyObject>(_ x: T) -> T { kept.append(x); return x }

    func log(_ event: String, _ detail: J = [:]) {
        for (l, k) in bound { l.stringValue = "\(S[k] ?? "")" }
        var line = detail
        line["t"] = Int(Date().timeIntervalSince1970 * 1000)
        line["event"] = event
        line["state"] = S
        guard var d = try? JSONSerialization.data(withJSONObject: line, options: [.sortedKeys]) else { return }
        d.append(10)
        out.write(d)
    }
    func put(_ k: String, _ v: Any) { S[k] = v; log("set") }

    // MARK: What buttons and menu items do

    func run(_ ops: [J]) {
        for o in ops {
            if let v = o["set"] as? J { for (k, x) in v { S[k] = x } }
            if let v = o["flip"] as? String { S[v] = !(S[v] as? Bool ?? false) }
            if let v = o["copy"] as? [String] { S[v[1]] = S[v[0]] }
            if let v = o["say"] as? String { S["message"] = v }
            if let v = o["duplicate"] as? String, let t = tables[v] { for i in t.selected().reversed() { t.rows.insert(t.rows[i], at: i + 1) }; t.view.reloadData() }
            if let v = o["remove"] as? String, let t = tables[v] { for i in t.selected().reversed() { t.rows.remove(at: i) }; t.view.reloadData() }
            if let v = o["mark"] as? [String], let t = tables[v[0]] { for i in t.selected() { t.rows[i][v[1]] = v[2] }; t.view.reloadData() }
            if let v = o["show"] as? String { show(v) }
            if let v = o["hide"] as? String { hide(v) }
            if let v = o["save"] as? J { savePanel(v) }
            if let v = o["open"] as? J { openPanel(v) }
        }
        log("do")
    }

    func show(_ id: String) {
        if let p = popovers[id], let from = lastPressed, from.window != nil { p.show(relativeTo: from.bounds, of: from, preferredEdge: .maxY); log(p.isShown ? "popover" : "no popover"); return }
        guard let w = windows[id] else { return }
        if list(spec, "sheets").contains(where: { str($0, "id") == id }), let main = NSApp.windows.first(where: { $0.isVisible && $0.canBecomeMain }) { main.beginSheet(w); return }
        w.makeKeyAndOrderFront(nil)
    }
    func hide(_ id: String) {
        popovers[id]?.performClose(nil)
        guard let w = windows[id] else { return }
        if let p = w.sheetParent { p.endSheet(w) } else { w.orderOut(nil) }
    }

    func savePanel(_ o: J) {
        let p = NSSavePanel()
        p.directoryURL = URL(fileURLWithPath: str(o, "dir"), isDirectory: true)
        p.nameFieldStringValue = str(o, "name")
        let done: (NSApplication.ModalResponse) -> Void = { [self] r in
            guard r == .OK, let u = p.url else { return log("save-cancelled") }
            try? (S[str(o, "from")] as? String ?? "").write(to: u, atomically: true, encoding: .utf8)
            S["saved"] = u.path
            log("saved")
        }
        if let w = NSApp.mainWindow { p.beginSheetModal(for: w, completionHandler: done) } else { p.begin(completionHandler: done) }
    }
    func openPanel(_ o: J) {
        let p = NSOpenPanel()
        p.directoryURL = URL(fileURLWithPath: str(o, "dir"), isDirectory: true)
        let done: (NSApplication.ModalResponse) -> Void = { [self] r in
            guard r == .OK, let u = p.url else { return log("open-cancelled") }
            S["opened"] = u.lastPathComponent
            let text = (try? String(contentsOf: u, encoding: .utf8)) ?? ""
            S[str(o, "into")] = text
            (fields[str(o, "into")] as? NSTextView)?.string = text
            log("opened")
        }
        if let w = NSApp.mainWindow { p.beginSheetModal(for: w, completionHandler: done) } else { p.begin(completionHandler: done) }
    }

    // MARK: Controls

    func press(_ j: J) -> Act { keep(Act { [weak self] s in self?.lastPressed = s as? NSView; self?.run(list(j, "do")) }) }

    func build(_ j: J) -> NSView {
        let id = str(j, "id"), text = str(j, "text")
        let v = make(j, id, text)
        if let n = j["name"] as? String { v.setAccessibilityLabel(n) }
        if let tip = j["tip"] as? String { v.toolTip = tip }
        if !id.isEmpty { fields[id] = (v as? NSScrollView)?.documentView ?? v }
        return v
    }

    func labelled(_ text: String, _ v: NSView) -> NSView {
        guard !text.isEmpty else { return v }
        v.setAccessibilityLabel(text)
        return stack([NSTextField(labelWithString: text), v], .horizontal)
    }

    func make(_ j: J, _ id: String, _ text: String) -> NSView {
        switch str(j, "t") {
        case "label":
            let l = NSTextField(wrappingLabelWithString: id.isEmpty ? text : "\(S[id] ?? "")")
            l.isSelectable = false
            if yes(j, "big") { l.font = .boldSystemFont(ofSize: 17) }
            if !id.isEmpty { bound.append((l, id)) }
            return l
        case "button":
            let b = NSButton(title: text, target: press(j), action: #selector(Act.go(_:)))
            if let i = j["icon"] as? String {
                b.image = NSImage(systemSymbolName: i, accessibilityDescription: nil)
                b.imagePosition = .imageOnly
                b.title = ""
                // An icon with no words for anyone who can't see it.
                b.image?.accessibilityDescription = ""
            }
            if yes(j, "main") { b.keyEquivalent = "\r" }
            if yes(j, "cancel") { b.keyEquivalent = "\u{1b}" }
            return b
        case "check":
            let b = NSButton(checkboxWithTitle: text, target: keep(Act { [weak self] s in self?.put(id, (s as? NSButton)?.state == .on) }), action: #selector(Act.go(_:)))
            b.state = S[id] as? Bool == true ? .on : .off
            return b
        case "switch":
            let b = NSSwitch()
            b.state = S[id] as? Bool == true ? .on : .off
            b.target = keep(Act { [weak self] s in self?.put(id, (s as? NSSwitch)?.state == .on) })
            b.action = #selector(Act.go(_:))
            return labelled(text, b)
        case "radio":
            let a = keep(Act { [weak self] s in self?.put(id, (s as? NSButton)?.title ?? "") })
            let bs = strings(j, "options").map { o -> NSView in
                let b = NSButton(radioButtonWithTitle: o, target: a, action: #selector(Act.go(_:)))
                b.state = S[id] as? String == o ? .on : .off
                return b
            }
            return stack([NSTextField(labelWithString: text)] + bs, .vertical)
        case "popup":
            let p = NSPopUpButton()
            p.addItems(withTitles: strings(j, "options"))
            p.selectItem(withTitle: S[id] as? String ?? "")
            p.target = keep(Act { [weak self] s in self?.put(id, (s as? NSPopUpButton)?.titleOfSelectedItem ?? "") })
            p.action = #selector(Act.go(_:))
            return labelled(text, p)
        case "combo":
            let c = NSComboBox()
            c.addItems(withObjectValues: strings(j, "options"))
            c.stringValue = S[id] as? String ?? ""
            c.identifier = .init(id)
            c.delegate = self
            c.widthAnchor.constraint(equalToConstant: 200).isActive = true
            return labelled(text, c)
        case "field", "search":
            let f = str(j, "t") == "search" ? NSSearchField() : NSTextField()
            f.stringValue = S[id] as? String ?? ""
            f.identifier = .init(id)
            f.delegate = self
            f.widthAnchor.constraint(greaterThanOrEqualToConstant: 220).isActive = true
            return labelled(text, f)
        case "slider":
            let s = NSSlider(value: num(S, id, 0), minValue: num(j, "min", 0), maxValue: num(j, "max", 100), target: nil, action: nil)
            if let n = j["ticks"] as? Int { s.numberOfTickMarks = n; s.allowsTickMarkValuesOnly = true }
            s.widthAnchor.constraint(equalToConstant: 220).isActive = true
            s.target = keep(Act { [weak self] x in self?.put(id, Int(((x as? NSSlider)?.doubleValue ?? 0).rounded())) })
            s.action = #selector(Act.go(_:))
            return labelled(text, s)
        case "stepper":
            let s = NSStepper()
            s.minValue = num(j, "min", 0)
            s.maxValue = num(j, "max", 100)
            s.integerValue = Int(num(S, id, 0))
            s.target = keep(Act { [weak self] x in self?.put(id, (x as? NSStepper)?.integerValue ?? 0) })
            s.action = #selector(Act.go(_:))
            let shown = NSTextField(labelWithString: "\(s.integerValue)")
            bound.append((shown, id))
            return stack([labelled(text, s), shown], .horizontal)
        case "segments":
            let o = strings(j, "options")
            let s = NSSegmentedControl(labels: o, trackingMode: .selectOne, target: nil, action: nil)
            s.selectedSegment = o.firstIndex(of: S[id] as? String ?? "") ?? -1
            s.target = keep(Act { [weak self] x in let i = (x as? NSSegmentedControl)?.selectedSegment ?? -1; if i >= 0 { self?.put(id, o[i]) } })
            s.action = #selector(Act.go(_:))
            return labelled(text, s)
        case "date":
            let d = NSDatePicker()
            let f = DateFormatter()
            f.dateFormat = "yyyy-MM-dd"
            f.locale = Locale(identifier: "en_US_POSIX")
            d.datePickerStyle = yes(j, "calendar") ? .clockAndCalendar : .textFieldAndStepper
            d.datePickerElements = .yearMonthDay
            d.dateValue = f.date(from: S[id] as? String ?? "") ?? Date()
            d.target = keep(Act { [weak self] x in self?.put(id, f.string(from: (x as? NSDatePicker)?.dateValue ?? Date())) })
            d.action = #selector(Act.go(_:))
            return labelled(text, d)
        case "text":
            let sv = NSTextView.scrollableTextView(), tv = sv.documentView as! NSTextView
            tv.string = S[id] as? String ?? ""
            tv.isEditable = !yes(j, "locked")
            tv.isAutomaticQuoteSubstitutionEnabled = false
            tv.isAutomaticSpellingCorrectionEnabled = false
            tv.isAutomaticDashSubstitutionEnabled = false
            tv.font = .systemFont(ofSize: 14)
            tv.identifier = .init(id)
            tv.delegate = self
            tv.setAccessibilityLabel(text)
            sv.heightAnchor.constraint(greaterThanOrEqualToConstant: CGFloat(num(j, "h", 180))).isActive = true
            sv.widthAnchor.constraint(greaterThanOrEqualToConstant: 380).isActive = true
            return sv
        case "table":
            let t = keep(Table(j, self))
            tables[id] = t
            return scroll(t.view, j)
        case "outline":
            return scroll(keep(Outline(j, self)).view, j)
        case "draw":
            let d = Drawn()
            d.shapes = list(j, "shapes")
            d.picked = { [weak self] in self?.S[id] as? String ?? "" }
            d.hit = { [weak self] k in self?.put(id, k) }
            d.widthAnchor.constraint(equalToConstant: CGFloat(num(j, "w", 480))).isActive = true
            d.heightAnchor.constraint(equalToConstant: CGFloat(num(j, "h", 240))).isActive = true
            return d
        case "row": return stack(list(j, "of").map(build), .horizontal)
        case "box":
            let b = NSBox()
            b.title = text
            let inner = stack(list(j, "of").map(build), .vertical)
            b.contentView = inner
            return b
        case "tabs":
            let t = NSTabView()
            for p in list(j, "of") {
                let i = NSTabViewItem(identifier: str(p, "text"))
                i.label = str(p, "text")
                let holder = NSView(), inner = stack(list(p, "of").map(build), .vertical)
                holder.addSubview(inner)
                pin(inner, to: holder, 12)
                i.view = holder
                t.addTabViewItem(i)
            }
            t.widthAnchor.constraint(greaterThanOrEqualToConstant: 420).isActive = true
            t.heightAnchor.constraint(greaterThanOrEqualToConstant: 220).isActive = true
            return t
        default: return NSTextField(labelWithString: "?")
        }
    }

    func scroll(_ v: NSView, _ j: J) -> NSView {
        let s = NSScrollView()
        if let t = v as? NSTableView { t.headerView = NSTableHeaderView() }
        s.documentView = v
        s.hasVerticalScroller = true
        s.borderType = .bezelBorder
        s.heightAnchor.constraint(greaterThanOrEqualToConstant: CGFloat(num(j, "h", 220))).isActive = true
        s.widthAnchor.constraint(greaterThanOrEqualToConstant: CGFloat(num(j, "w", 480))).isActive = true
        return s
    }
    func stack(_ v: [NSView], _ o: NSUserInterfaceLayoutOrientation) -> NSStackView {
        let s = NSStackView(views: v)
        s.orientation = o
        s.alignment = o == .vertical ? .leading : .centerY
        s.spacing = 10
        return s
    }
    func pin(_ v: NSView, to p: NSView, _ m: CGFloat) {
        v.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([v.topAnchor.constraint(equalTo: p.topAnchor, constant: m), v.leadingAnchor.constraint(equalTo: p.leadingAnchor, constant: m), v.trailingAnchor.constraint(lessThanOrEqualTo: p.trailingAnchor, constant: -m), v.bottomAnchor.constraint(lessThanOrEqualTo: p.bottomAnchor, constant: -m)])
    }

    func controlTextDidChange(_ n: Notification) {
        guard let f = n.object as? NSTextField, let id = f.identifier?.rawValue else { return }
        put(id, f.stringValue)
        for t in tables.values where str(t.spec, "filter") == id { t.view.reloadData() }
    }
    func comboBoxSelectionDidChange(_ n: Notification) {
        guard let c = n.object as? NSComboBox, let id = c.identifier?.rawValue, let v = c.objectValueOfSelectedItem as? String else { return }
        put(id, v)
    }
    func textDidChange(_ n: Notification) {
        guard let t = n.object as? NSTextView, let id = t.identifier?.rawValue else { return }
        S["edited"] = true
        t.window?.isDocumentEdited = true
        put(id, t.string)
    }

    // MARK: Menus, toolbars, windows

    func item(_ j: J, before: (() -> Void)? = nil) -> NSMenuItem {
        if yes(j, "line") { return .separator() }
        let i = NSMenuItem(title: str(j, "text"), action: nil, keyEquivalent: str(j, "key"))
        if let kids = j["of"] as? [J] {
            i.submenu = NSMenu(title: i.title)
            for k in kids { i.submenu!.addItem(item(k)) }
            return i
        }
        i.target = keep(MenuAct(self, j) { [weak self] in before?(); self?.run(list(j, "do")) })
        i.action = #selector(MenuAct.go(_:))
        return i
    }
    func validateMenuItem(_ m: NSMenuItem) -> Bool { true }

    func buildMenus() {
        let bar = NSMenu()
        let first = NSMenuItem()
        first.submenu = NSMenu()
        first.submenu!.addItem(withTitle: "Hide Fieldwork", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        first.submenu!.addItem(withTitle: "Quit Fieldwork", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        bar.addItem(first)
        for m in list(spec, "menus") { bar.addItem(item(m)) }
        let edit = NSMenuItem(title: "Edit", action: nil, keyEquivalent: "")
        edit.submenu = NSMenu(title: "Edit")
        for (t, a, k) in [("Undo", "undo:", "z"), ("Cut", "cut:", "x"), ("Copy", "copy:", "c"), ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a")] { edit.submenu!.addItem(withTitle: t, action: Selector((a)), keyEquivalent: k) }
        bar.addItem(edit)
        let win = NSMenuItem(title: "Window", action: nil, keyEquivalent: "")
        win.submenu = NSMenu(title: "Window")
        win.submenu!.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        win.submenu!.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        bar.addItem(win)
        NSApp.mainMenu = bar
        NSApp.windowsMenu = win.submenu
    }

    func toolbar(_ t: NSToolbar, itemForItemIdentifier i: NSToolbarItem.Identifier, willBeInsertedIntoToolbar f: Bool) -> NSToolbarItem? {
        guard let j = bars[i.rawValue] else { return nil }
        let x = NSToolbarItem(itemIdentifier: i)
        x.label = yes(j, "mute") ? "" : str(j, "text")
        x.toolTip = str(j, "tip")
        x.view = build(j)
        return x
    }
    func toolbarDefaultItemIdentifiers(_ t: NSToolbar) -> [NSToolbarItem.Identifier] { bars.keys.filter { $0.hasPrefix(String(t.identifier) + "#") }.sorted().map { .init($0) } }
    func toolbarAllowedItemIdentifiers(_ t: NSToolbar) -> [NSToolbarItem.Identifier] { toolbarDefaultItemIdentifiers(t) }

    func window(_ j: J, sheet: Bool = false) -> NSWindow {
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: num(j, "w", 720), height: num(j, "h", 480)), styleMask: sheet ? [.titled] : [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        w.title = str(j, "title")
        w.isReleasedWhenClosed = false
        w.delegate = self
        w.identifier = .init(str(j, "id"))
        let inner = stack(list(j, "of").map(build), .vertical)
        let holder = NSView()
        holder.addSubview(inner)
        pin(inner, to: holder, 18)
        w.contentView = holder
        let bar = list(j, "toolbar")
        if !bar.isEmpty {
            let t = NSToolbar(identifier: str(j, "id"))
            for (n, b) in bar.enumerated() { bars["\(str(j, "id"))#\(n)"] = b }
            t.delegate = self
            t.displayMode = .iconOnly
            w.toolbar = t
        }
        return w
    }

    /// Asks about changes nobody saved, as document apps do.
    func windowShouldClose(_ w: NSWindow) -> Bool {
        guard yes(spec, "asksToSave"), S["edited"] as? Bool == true else { log("closed", ["window": w.title]); return true }
        let a = NSAlert()
        a.messageText = "Do you want to keep the changes to \(w.title)?"
        a.informativeText = "Your changes are lost if you don't save them."
        for t in ["Save", "Cancel", "Don't Save"] { a.addButton(withTitle: t) }
        a.beginSheetModal(for: w) { [self] r in
            if r == .alertSecondButtonReturn { return log("close-cancelled") }
            S["kept"] = r == .alertFirstButtonReturn
            S["edited"] = false
            log("closed", ["window": w.title])
            w.orderOut(nil)
        }
        return false
    }

    func applicationDidFinishLaunching(_ n: Notification) {
        if let dark = spec["dark"] as? Bool { NSApp.appearance = NSAppearance(named: dark ? .darkAqua : .aqua) }
        buildMenus()
        for s in list(spec, "sheets") { windows[str(s, "id")] = window(s, sheet: true) }
        for p in list(spec, "popovers") {
            let v = NSPopover(), c = NSViewController(), holder = NSView()
            let inner = stack(list(p, "of").map(build), .vertical)
            holder.addSubview(inner)
            pin(inner, to: holder, 14)
            c.view = holder
            v.contentViewController = c
            v.behavior = .transient
            popovers[str(p, "id")] = v
        }
        let at = spec["place"] as? J ?? [:]
        let top = NSScreen.screens[0].frame.height
        for (i, j) in list(spec, "windows").enumerated() {
            let w = window(j)
            windows[str(j, "id")] = w
            if yes(j, "closed") { continue }
            w.setFrameTopLeftPoint(NSPoint(x: num(at, "x", 160) + Double(i) * 60, y: top - num(at, "y", 90) - Double(i) * 50))
            if i == 0 { w.makeKeyAndOrderFront(nil) } else { w.orderFront(nil) }
            if str(j, "start") == "minimized" { w.miniaturize(nil) }
            if str(j, "start") == "fullscreen" { w.toggleFullScreen(nil) }
        }
        NSApp.activate(ignoringOtherApps: true)
        for o in list(spec, "atStart") { DispatchQueue.main.asyncAfter(deadline: .now() + num(o, "after", 0.5)) { [weak self] in self?.run(list(o, "do")) } }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [self] in
            if yes(spec, "startHidden") { NSApp.hide(nil) }
            // Where the hand-drawn parts are, for scripted solutions: accessibility can't say.
            var places: J = [:]
            for (k, v) in fields where v is Drawn {
                guard let w = v.window else { continue }
                let r = w.convertToScreen(v.convert(v.bounds, to: nil))
                places[k] = ["x": r.minX, "y": NSScreen.screens[0].frame.height - r.maxY]
            }
            log("ready", ["places": places])
        }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ a: NSApplication) -> Bool { false }
}

final class MenuAct: NSObject, NSMenuItemValidation {
    weak var app: Fieldwork?
    let j: J, f: () -> Void
    init(_ app: Fieldwork, _ j: J, _ f: @escaping () -> Void) { self.app = app; self.j = j; self.f = f }
    @objc func go(_ s: Any?) { f() }
    func validateMenuItem(_ m: NSMenuItem) -> Bool {
        if let k = j["tick"] as? String { m.state = app?.S[k] as? Bool == true ? .on : .off }
        if let t = j["needs"] as? String { return !(app?.tables[t]?.selected().isEmpty ?? true) || (app?.S[t] as? String ?? "") != "" }
        return true
    }
}

setvbuf(stdout, nil, _IONBF, 0)
let args = CommandLine.arguments
guard args.count >= 3, let raw = FileManager.default.contents(atPath: args[1]), let spec = (try? JSONSerialization.jsonObject(with: raw)) as? J, let out = FileHandle(forWritingAtPath: args[2]) else {
    print("usage: Fieldwork <scene.json> <log.jsonl>")
    exit(2)
}
out.seekToEndOfFile()
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let fieldwork = Fieldwork(spec, out)
app.delegate = fieldwork
app.run()
