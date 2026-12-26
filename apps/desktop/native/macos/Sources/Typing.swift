// Typing, one piece at a time, with a look before each: where the keys go can change while they are
// being sent. A Tab moves on to a password field, a page jumps to the next box by itself, another app
// comes to the front, or the person stops Bungee. What is left is then never sent.
// Nothing here touches the system, so the rule can be tested on its own (typing-swift.test.ts).

import Foundation

enum TypedPiece: Equatable {
    case text([UInt16])
    case enter
    case tab

    /// Characters, as a person counts them.
    var length: Int {
        if case .text(let units) = self { return String(decoding: units, as: UTF16.self).count }
        return 1
    }
    /// The app may move the focus when it gets this.
    var moves: Bool { self == .enter || self == .tab }
}

/// The text as key events: Enter and Tab as the keys they are, the rest in runs of at most `most` units,
/// or one character at a time.
func typedPieces(_ text: String, oneByOne: Bool, most: Int = 16) -> [TypedPiece] {
    var out: [TypedPiece] = []
    var run: [UInt16] = []
    func flush() {
        if !run.isEmpty { out.append(.text(run)) }
        run = []
    }
    for ch in text {
        if ch == "\n" || ch == "\r\n" || ch == "\r" { flush(); out.append(.enter) }
        else if ch == "\t" { flush(); out.append(.tab) }
        else {
            let units = Array(String(ch).utf16)
            if run.count + units.count > most { flush() }
            run.append(contentsOf: units)
            if oneByOne { flush() }
        }
    }
    flush()
    return out
}

enum TypingHalt: String {
    case secure, otherApp, stopped
}

/// Sends the pieces in order. `look` says why the next one must not go, or nil; it is told when the piece before
/// may have moved the focus. Returns nil when everything was sent, or why it ended early and after how many characters.
func typeLooking(_ pieces: [TypedPiece], look: (_ moved: Bool) -> TypingHalt?, send: (TypedPiece) -> Void) -> (why: TypingHalt, typed: Int)? {
    var typed = 0
    var moved = false
    for piece in pieces {
        if let why = look(moved) { return (why, typed) }
        send(piece)
        typed += piece.length
        moved = piece.moves
    }
    return nil
}
