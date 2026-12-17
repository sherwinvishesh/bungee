// The system bin, for Bungee's file tools. The engine has already checked that
// each path is inside a folder the person approved; this side only refuses
// paths that are not plain full paths, and only takes items out of a bin.

import Foundation

private func plainPath(_ p: Params, _ key: String) throws -> String {
    guard let path = p.str(key), path.hasPrefix("/"), !path.contains("\0"),
          (path as NSString).standardizingPath == path
    else { throw HelperError(code: "protocol", msg: "A plain full path is needed for \(key).") }
    return path
}

/// Moves an item to the bin and says where it went, so snap back can take it out again.
func trash(_ p: Params) throws -> Any {
    let path = try plainPath(p, "path")
    var out: NSURL?
    do {
        try FileManager.default.trashItem(at: URL(fileURLWithPath: path), resultingItemURL: &out)
    } catch {
        throw HelperError(code: "internal", msg: "The item could not be moved to the bin: \(error.localizedDescription)")
    }
    if let where_ = out?.path { return ["binPath": where_] }
    return ["binPath": NSNull()]
}

/// Takes an item out of the bin. Never over something that is already there.
func untrash(_ p: Params) throws -> Any {
    let from = try plainPath(p, "from")
    let to = try plainPath(p, "to")
    guard from.contains("/.Trash/") || from.contains("/.Trashes/") else {
        throw HelperError(code: "protocol", msg: "That is not in the bin.")
    }
    let fm = FileManager.default
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: from, isDirectory: &isDir) else {
        throw HelperError(code: "internal", msg: "No such file in the bin.")
    }
    if (try? fm.attributesOfItem(atPath: to)) != nil {
        throw HelperError(code: "internal", msg: "Something is already at that place.")
    }
    do {
        try fm.moveItem(atPath: from, toPath: to)
    } catch {
        throw HelperError(code: "internal", msg: "The item could not be taken out of the bin: \(error.localizedDescription)")
    }
    return true
}
