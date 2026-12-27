// Screenshots through ScreenCaptureKit. Bungee's own windows are left out by
// the capture filter itself, and masked regions are painted over before the
// image leaves this process.

import AppKit
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

final class CaptureBox: @unchecked Sendable {
    var image: CGImage?
    var region: CGRect = .zero
    var scale: Double = 1
    var error: String?
}

func screenshot(_ p: Params) throws -> [String: Any] {
    // Checked first: asking ScreenCaptureKit without permission would show a system prompt.
    guard CGPreflightScreenCaptureAccess() else { throw HelperError(code: "permission", msg: "Screen Recording permission is not granted.") }
    let maxEdge = max(64, p.num("maxEdge") ?? 1280)
    let windowId = p.str("window")
    let wantRegion = rectFrom(p.obj("region"))
    let masks = (p.list("masks") ?? []).compactMap { rectFrom($0 as? Params) }
    let own = ownPids
    let box = CaptureBox()
    let sem = DispatchSemaphore(value: 0)
    Task {
        defer { sem.signal() }
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            let filter: SCContentFilter
            var region: CGRect
            var scale = 1.0
            if let wid = windowId {
                // A window that cannot be captured on its own gets no picture. Never fall back to
                // the whole screen: other apps' windows, excluded ones included, would come with it.
                guard wid.hasPrefix("cg:"), let n = UInt32(wid.dropFirst(3)),
                      let w = content.windows.first(where: { $0.windowID == n }) else {
                    box.error = "no-window"
                    return
                }
                if let pid = w.owningApplication?.processID, own.contains(pid) {
                    box.error = "own-window"
                    return
                }
                filter = SCContentFilter(desktopIndependentWindow: w)
                region = w.frame
                let disp = content.displays.first { $0.frame.intersects(w.frame) } ?? content.displays.first
                if let d = disp, let mode = CGDisplayCopyDisplayMode(d.displayID), d.frame.width > 0 { scale = Double(mode.pixelWidth) / Double(d.frame.width) }
            } else {
                let target = wantRegion ?? CGDisplayBounds(CGMainDisplayID())
                guard let d = content.displays.first(where: { $0.frame.intersects(target) }) ?? content.displays.first else {
                    box.error = "No display found."
                    return
                }
                let excluded = content.applications.filter { own.contains($0.processID) }
                filter = SCContentFilter(display: d, excludingApplications: excluded, exceptingWindows: [])
                region = (wantRegion ?? d.frame).intersection(d.frame)
                if let mode = CGDisplayCopyDisplayMode(d.displayID), d.frame.width > 0 { scale = Double(mode.pixelWidth) / Double(d.frame.width) }
                let cfgRect = CGRect(x: region.minX - d.frame.minX, y: region.minY - d.frame.minY, width: region.width, height: region.height)
                box.region = region
                let cfg = SCStreamConfiguration()
                let shrink = min(1.0, maxEdge / (max(region.width, region.height) * scale))
                cfg.sourceRect = cfgRect
                cfg.width = max(1, Int((region.width * scale * shrink).rounded()))
                cfg.height = max(1, Int((region.height * scale * shrink).rounded()))
                cfg.showsCursor = false
                box.scale = scale * shrink
                box.image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
                return
            }
            box.region = region
            let cfg = SCStreamConfiguration()
            // Only the window itself. ScreenCaptureKit otherwise adds its child windows (a
            // full-screen browser's toolbar, a menu that hangs outside it), fits the larger
            // picture into the size asked for here, and every point read off it lands somewhere
            // else: 179 points off across a 1512-point window with a 117-point toolbar above it.
            if #available(macOS 14.2, *) { cfg.includeChildWindows = false }
            let shrink = min(1.0, maxEdge / (max(region.width, region.height) * scale))
            cfg.width = max(1, Int((region.width * scale * shrink).rounded()))
            cfg.height = max(1, Int((region.height * scale * shrink).rounded()))
            cfg.showsCursor = false
            box.scale = scale * shrink
            box.image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
        } catch {
            box.error = error.localizedDescription
        }
    }
    if sem.wait(timeout: .now() + 8) == .timedOut { throw HelperError(code: "timeout", msg: "The screenshot took too long.") }
    if box.error == "own-window" { throw HelperError(code: "unsupported", msg: "Bungee does not capture its own windows.") }
    if box.error == "no-window" { throw HelperError(code: "unsupported", msg: "That window cannot be captured on its own, so no picture was taken.") }
    guard let img = box.image else { throw HelperError(code: "internal", msg: box.error ?? "The screenshot failed.") }

    let ppp = box.scale
    var painted: [CGRect] = []
    var finalImage = img
    if !masks.isEmpty, let ctx = CGContext(data: nil, width: img.width, height: img.height, bitsPerComponent: 8, bytesPerRow: 0,
                                           space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) {
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: img.width, height: img.height))
        ctx.setFillColor(CGColor(red: 0, green: 0, blue: 0, alpha: 1))
        for m in masks {
            let local = m.intersection(box.region)
            if local.isNull || local.isEmpty { continue }
            let x = (local.minX - box.region.minX) * ppp
            let yTop = (local.minY - box.region.minY) * ppp
            let w = local.width * ppp
            let h = local.height * ppp
            // Pad by two pixels so anti-aliased edges are covered too.
            ctx.fill(CGRect(x: x - 2, y: CGFloat(img.height) - yTop - h - 2, width: w + 4, height: h + 4))
            painted.append(local)
        }
        if let out = ctx.makeImage() { finalImage = out }
    }
    let data = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else {
        throw HelperError(code: "internal", msg: "Could not encode the screenshot.")
    }
    CGImageDestinationAddImage(dest, finalImage, nil)
    guard CGImageDestinationFinalize(dest) else { throw HelperError(code: "internal", msg: "Could not encode the screenshot.") }
    return [
        "png": (data as Data).base64EncodedString(), "width": finalImage.width, "height": finalImage.height,
        "region": rectJSON(box.region), "pixelsPerPoint": ppp, "masked": painted.map(rectJSON),
    ]
}
