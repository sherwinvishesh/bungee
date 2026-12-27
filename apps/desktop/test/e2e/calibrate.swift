// A window with five coloured squares at known places, for capture.e2e.test.ts: Bungee
// photographs it, and the test looks where the squares came out.
//   calibrate <x> <y> <width> <height> <seconds> <where to write the places> [child]
// "child" attaches a second window above the first, the way a full-screen browser keeps its
// toolbar. The app takes no focus, and its window also shows over another app's full screen.

import AppKit

final class Squares: NSView {
    override var isFlipped: Bool { true }
    var marks: [(String, NSColor, NSRect)] = []
    override func draw(_ r: NSRect) {
        NSColor(srgbRed: 0.5, green: 0.5, blue: 0.5, alpha: 1).setFill()
        bounds.fill()
        for (_, c, m) in marks { c.setFill(); m.fill() }
    }
}

let a = CommandLine.arguments
guard a.count >= 7, let fx = Double(a[1]), let fy = Double(a[2]), let fw = Double(a[3]), let fh = Double(a[4]), let seconds = Double(a[5]) else {
    FileHandle.standardError.write(Data("usage: calibrate x y width height seconds out.json [child]\n".utf8))
    exit(2)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let screenHeight = NSScreen.screens[0].frame.height
let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 300), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
w.title = "Bungee calibration"
w.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
w.setFrame(NSRect(x: fx, y: screenHeight - fy - fh, width: fw, height: fh), display: true)
let v = Squares(frame: w.contentView!.bounds)
v.autoresizingMask = [.width, .height]
w.contentView = v
if a.count > 7, a[7] == "child" {
    let c = NSWindow(contentRect: NSRect(x: w.frame.minX, y: w.frame.maxY, width: w.frame.width, height: 117), styleMask: [.borderless], backing: .buffered, defer: false)
    c.backgroundColor = NSColor(srgbRed: 0.2, green: 0.2, blue: 0.25, alpha: 1)
    c.collectionBehavior = w.collectionBehavior
    w.addChildWindow(c, ordered: .above)
    DispatchQueue.main.async { c.orderFrontRegardless() }
}
let b = v.bounds, side: CGFloat = 60, pad: CGFloat = 30
v.marks = [
    ("red", NSColor(srgbRed: 1, green: 0, blue: 0, alpha: 1), NSRect(x: pad, y: pad, width: side, height: side)),
    ("green", NSColor(srgbRed: 0, green: 1, blue: 0, alpha: 1), NSRect(x: b.width - pad - side, y: pad, width: side, height: side)),
    ("blue", NSColor(srgbRed: 0, green: 0, blue: 1, alpha: 1), NSRect(x: pad, y: b.height - pad - side, width: side, height: side)),
    ("magenta", NSColor(srgbRed: 1, green: 0, blue: 1, alpha: 1), NSRect(x: b.width - pad - side, y: b.height - pad - side, width: side, height: side)),
    ("yellow", NSColor(srgbRed: 1, green: 1, blue: 0, alpha: 1), NSRect(x: (b.width - side) / 2, y: (b.height - side) / 2, width: side, height: side)),
]
DispatchQueue.main.async { w.orderFrontRegardless(); w.makeMain() }
// Places are written once the window is up, in desktop points from the top left, as Bungee counts them.
DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) {
    let f = w.frame
    var marks: [String: Any] = [:]
    for (name, _, m) in v.marks {
        let s = w.convertToScreen(v.convert(m, to: nil))
        marks[name] = ["x": s.minX, "y": screenHeight - s.maxY, "width": s.width, "height": s.height]
    }
    let out: [String: Any] = ["frame": ["x": f.minX, "y": screenHeight - f.maxY, "width": f.width, "height": f.height], "marks": marks]
    try? JSONSerialization.data(withJSONObject: out).write(to: URL(fileURLWithPath: a[6]))
}
DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { exit(0) }
app.run()
