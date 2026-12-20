// Knowing a control again after the app has drawn it anew, and what counts as in view on a page.
// No system calls here, so the rules can be tested on their own.

import CoreGraphics

/// What is remembered of a control: what it is, what it is called, and the text just before it.
struct Known: Equatable {
    let role: String
    let name: String
    let beside: String
}

/// The one control in `now` that is the control at `index` in `then`, or nil if there is any doubt.
/// Counting only what is there now is not enough: of two "Delete" buttons, the one that is left may
/// be the other row's.
func sameOne(_ index: Int, then: [Known], now: [Known]) -> Int? {
    guard then.indices.contains(index), !then[index].name.isEmpty else { return nil }
    let was = then[index]
    func only(_ alike: (Known) -> Bool) -> (Int?, crowded: Bool) {
        let before = then.filter(alike).count
        let after = now.indices.filter { alike(now[$0]) }
        return (before == 1 && after.count == 1 ? after[0] : nil, before > 1 || after.count > 1)
    }
    let byName = only { $0.role == was.role && $0.name == was.name }
    if byName.0 != nil || !byName.crowded || was.beside.isEmpty { return byName.0 }
    return only { $0 == was }.0
}

enum InView { case yes, cutOff, nowhere }

/// Whether something on a page can be seen. A browser reports what lies outside the visible part
/// squashed to nothing at its edge. `edges` are the visible part of the page and the box around it.
func inView(_ f: CGRect, edges: [CGRect]) -> InView {
    if f.width > 0 && f.height > 0 { return .yes }
    let near: (CGFloat, CGFloat) -> Bool = { abs($0 - $1) <= 2 }
    for e in edges where e.width > 0 && e.height > 0 {
        if f.height <= 0 && (near(f.minY, e.minY) || near(f.minY, e.maxY)) { return .cutOff }
        if f.width <= 0 && (near(f.minX, e.minX) || near(f.minX, e.maxX)) { return .cutOff }
    }
    return .nowhere
}
