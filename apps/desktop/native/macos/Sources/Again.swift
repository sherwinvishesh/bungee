// Knowing a control again after the app has drawn it anew, and what counts as in view on a page.
// No system calls here, so the rules can be tested on their own.

import CoreGraphics

/// What is remembered of a control: what it is, what it is called, the texts just before and just
/// after it, whether it sat in a dialog, and whether it is something a person presses or fills in.
struct Known: Equatable {
    let role: String
    let name: String
    let beside: String
    var after = ""
    var inDialog = false
    var control = true
}

/// Whether `now` is the screen `then` was, drawn again, and not another one. A press that was
/// looked at on one screen must not land on a control of the same name on the next: a dialog that
/// was not there, or controls that were not there, mean a new screen. Rows that came or went with
/// the same buttons as the others do not, and neither does one button whose label changed in place.
func sameScreen(_ then: [Known], _ now: [Known]) -> Bool {
    if now.contains(where: { $0.inDialog }) && !then.contains(where: { $0.inDialog }) { return false }
    let controls: ([Known]) -> [Known] = { $0.filter { $0.control && !$0.name.isEmpty } }
    let kind: (Known) -> String = { "\($0.role)\u{0}\($0.name)" }
    let fresh = Set(controls(now).map(kind)).subtracting(controls(then).map(kind))
    if fresh.isEmpty { return true }
    let count: ([Known]) -> [String: Int] = { $0.filter { $0.control }.reduce(into: [:]) { $0[$1.role, default: 0] += 1 } }
    return fresh.count == 1 && count(then) == count(now)
}

/// The one control in `now` that is the control at `index` in `then`, or nil if there is any doubt.
/// Counting only what is there now is not enough: of two "Delete" buttons, the one that is left may
/// be the other row's.
func sameOne(_ index: Int, then: [Known], now: [Known]) -> Int? {
    guard then.indices.contains(index), !then[index].name.isEmpty, sameScreen(then, now) else { return nil }
    let was = then[index]
    func only(_ alike: (Known) -> Bool) -> (Int?, crowded: Bool) {
        let before = then.filter(alike).count
        let after = now.indices.filter { alike(now[$0]) }
        return (before == 1 && after.count == 1 ? after[0] : nil, before > 1 || after.count > 1)
    }
    let byName = only { $0.role == was.role && $0.name == was.name }
    // Of several with one name, the texts on both sides must be the same: a button may come before
    // its row's text or after it, and the text on one side alone may be the next row's.
    let found = byName.0 != nil || !byName.crowded || (was.beside.isEmpty && was.after.isEmpty) ? byName.0 : only { $0 == was }.0
    guard let i = found, now[i].inDialog == was.inDialog else { return nil }
    return i
}

enum InView { case yes, cutOff, nowhere }

/// Whether `f` lies wholly outside `box`. Two points of overlap are a border, not a view of it.
func leftBox(_ f: CGRect, _ box: CGRect) -> Bool {
    f.maxY <= box.minY + 2 || f.minY >= box.maxY - 2 || f.maxX <= box.minX + 2 || f.minX >= box.maxX - 2
}

/// Whether `f`, squashed flat (`thin`) or to a line, lies along an edge of `box`, which is not squashed itself.
func cuts(_ box: CGRect, _ f: CGRect, thin: Bool) -> Bool {
    guard box.width > 1, box.height > 1 else { return false }
    let near: (CGFloat, CGFloat) -> Bool = { abs($0 - $1) <= 2 }
    return thin ? near(f.minY, box.minY) || near(f.maxY, box.maxY) : near(f.minX, box.minX) || near(f.maxX, box.maxX)
}

/// Whether something on a page can be seen. A browser reports what lies outside the visible part
/// squashed to nothing at its edge. `edges` are the visible part of the page and the boxes around it.
/// With `sliver` 1, what is one point high or wide at an edge is squashed too. A thing one point high
/// and wide is not: that is how a page keeps words for screen readers only.
func inView(_ f: CGRect, edges: [CGRect], sliver: CGFloat = 0) -> InView {
    if sliver > 0, f.width > 0, f.height > 0 {
        let thin = f.height <= sliver, narrow = f.width <= sliver
        if thin == narrow { return .yes }
        return edges.contains { cuts($0, f, thin: thin) } ? .cutOff : .yes
    }
    if f.width > 0 && f.height > 0 { return .yes }
    let near: (CGFloat, CGFloat) -> Bool = { abs($0 - $1) <= 2 }
    for e in edges where e.width > 0 && e.height > 0 {
        if f.height <= 0 && (near(f.minY, e.minY) || near(f.minY, e.maxY)) { return .cutOff }
        if f.width <= 0 && (near(f.minX, e.minX) || near(f.minX, e.maxX)) { return .cutOff }
    }
    return .nowhere
}
