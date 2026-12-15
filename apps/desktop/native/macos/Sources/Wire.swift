// JSON lines on stdin and stdout.
//
// Request:  {"id": 7, "m": "snapshot", "p": {...}}
// Reply:    {"id": 7, "ok": true, "r": ...}  or  {"id": 7, "ok": false, "e": {"code": "...", "msg": "..."}}
// Event:    {"ev": "input", ...}
//
// Nothing else is ever written to stdout. Diagnostics go to stderr and never
// contain screen text, field values or clipboard contents.

import Foundation

let outQueue = DispatchQueue(label: "bungee.out")

func emit(_ obj: [String: Any]) {
    outQueue.async {
        guard JSONSerialization.isValidJSONObject(obj),
              var data = try? JSONSerialization.data(withJSONObject: obj, options: [])
        else {
            diag("dropped a message that could not be encoded")
            return
        }
        data.append(0x0a)
        FileHandle.standardOutput.write(data)
    }
}

func diag(_ s: String) {
    FileHandle.standardError.write(("bungee-helper: " + s + "\n").data(using: .utf8)!)
}

/// A failure the caller should see as a DriverError (not an action receipt).
struct HelperError: Error {
    /// One of: timeout, protocol, permission, unsupported, internal.
    let code: String
    let msg: String
}

typealias Params = [String: Any]

extension Dictionary where Key == String, Value == Any {
    func str(_ k: String) -> String? { self[k] as? String }
    func num(_ k: String) -> Double? { (self[k] as? NSNumber)?.doubleValue }
    func int(_ k: String) -> Int? { (self[k] as? NSNumber)?.intValue }
    func flag(_ k: String) -> Bool? { self[k] as? Bool }
    func obj(_ k: String) -> Params? { self[k] as? Params }
    func list(_ k: String) -> [Any]? { self[k] as? [Any] }
}

func nowMs() -> Double { ProcessInfo.processInfo.systemUptime * 1000 }

/// Finite numbers only: JSON has no NaN or infinity.
func fin(_ v: CGFloat) -> Double {
    let d = Double(v)
    return d.isFinite ? (d * 100).rounded() / 100 : 0
}

func rectJSON(_ r: CGRect) -> [String: Any] {
    ["x": fin(r.origin.x), "y": fin(r.origin.y), "width": fin(r.size.width), "height": fin(r.size.height)]
}

func rectFrom(_ p: Params?) -> CGRect? {
    guard let p, let x = p.num("x"), let y = p.num("y"), let w = p.num("width"), let h = p.num("height") else { return nil }
    return CGRect(x: x, y: y, width: w, height: h)
}

func clip(_ s: String, _ n: Int) -> String {
    s.count <= n ? s : String(s.prefix(n)) + "…"
}
