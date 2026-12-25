// How a native date field's value is written for a model, and read back from what it writes.
// No system calls here, so the rules can be tested on their own.

import Foundation

/// Which parts a date field has, from the bits macOS gives with it (AXDateTimeComponents).
struct DateParts: Equatable {
    var day = true
    var month = true
    var time = false
    var seconds = false

    init(bits: Int?) {
        guard let bits, bits != 0 else { return }
        month = bits & 0xC0 == 0xC0
        day = bits & 0xE0 == 0xE0
        time = bits & 0x0C == 0x0C
        seconds = bits & 0x0E == 0x0E
    }

    /// As in "YYYY-MM-DD HH:MM".
    var form: String {
        let date = day ? "YYYY-MM-DD" : month ? "YYYY-MM" : nil
        let clock = seconds ? "HH:MM:SS" : time ? "HH:MM" : nil
        return [date, clock].compactMap { $0 }.joined(separator: " ")
    }
}

private func gregorian(_ zone: TimeZone) -> Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = zone
    return c
}

func dateText(_ d: Date, _ parts: DateParts, zone: TimeZone = .current) -> String {
    let c = gregorian(zone).dateComponents([.year, .month, .day, .hour, .minute, .second], from: d)
    let two: (Int?) -> String = { String(format: "%02d", $0 ?? 0) }
    var out: [String] = []
    if parts.month { out.append(String(format: "%04d", c.year ?? 0) + "-" + two(c.month) + (parts.day ? "-" + two(c.day) : "")) }
    if parts.time { out.append(two(c.hour) + ":" + two(c.minute) + (parts.seconds ? ":" + two(c.second) : "")) }
    return out.joined(separator: " ")
}

/// The date `text` stands for. What it leaves out stays as it is in `now`. Nil when it is not in the
/// form the field wants, or names a day or time that does not exist: no guessing at 04/05.
func dateFrom(_ text: String, now: Date, _ parts: DateParts, zone: TimeZone = .current) -> Date? {
    let cal = gregorian(zone)
    var c = cal.dateComponents([.year, .month, .day, .hour, .minute, .second], from: now)
    let words = text.trimmingCharacters(in: .whitespaces).split(whereSeparator: { $0 == " " || $0 == "T" }).map(String.init)
    guard !words.isEmpty, words.count <= 2 else { return nil }
    let numbers: (String, Character) -> [Int]? = { word, by in
        let bits = word.split(separator: by, omittingEmptySubsequences: false)
        let all = bits.compactMap { b in b.allSatisfy { ("0"..."9").contains($0) } ? Int(b) : nil }
        return all.count == bits.count ? all : nil
    }
    var gotDate = false, gotTime = false
    for w in words {
        if parts.month, !gotDate, !gotTime, let n = numbers(w, "-"), n.count == (parts.day ? 3 : 2), w.split(separator: "-")[0].count == 4 {
            c.year = n[0]
            c.month = n[1]
            if parts.day { c.day = n[2] }
            gotDate = true
        } else if parts.time, !gotTime, let n = numbers(w, ":"), n.count == 2 || (parts.seconds && n.count == 3) {
            c.hour = n[0]
            c.minute = n[1]
            c.second = n.count == 3 ? n[2] : 0
            gotTime = true
        } else { return nil }
    }
    guard let d = cal.date(from: c) else { return nil }
    // A calendar turns 31 February into 3 March. That is not what was asked for.
    let back = cal.dateComponents([.year, .month, .day, .hour, .minute], from: d)
    guard back.year == c.year, back.month == c.month, back.day == c.day, back.hour == c.hour, back.minute == c.minute else { return nil }
    return d
}
