// A watcher for the background-mode test. Every 10 ms it prints the frontmost app and
// the pointer position as one JSON line, read straight from the system rather than
// from Bungee. It reads nothing else, needs no permission, and exits when stdin closes.

import AppKit

setvbuf(stdout, nil, _IOLBF, 0)

let timer = Timer(timeInterval: 0.01, repeats: true) { _ in
    let front = NSWorkspace.shared.frontmostApplication
    let p = CGEvent(source: nil)?.location ?? .zero
    let id = front?.bundleIdentifier ?? ""
    let ms = Int(Date().timeIntervalSince1970 * 1000)
    print("{\"t\":\(ms),\"front\":\"\(id)\",\"pid\":\(front?.processIdentifier ?? -1),\"x\":\(p.x),\"y\":\(p.y)}")
}
RunLoop.main.add(timer, forMode: .common)

FileHandle.standardInput.readabilityHandler = { h in
    if h.availableData.isEmpty { exit(0) }
}

RunLoop.main.run()
