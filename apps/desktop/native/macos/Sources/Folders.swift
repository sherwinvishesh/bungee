// A folder command opens a place to look in. What runs when it is opened is not a folder,
// whatever its path says: a file, a script, a program's bundle, or a link that leads to one.

import AppKit

/// The folder a path really names, or why it may not be opened as one. A link is judged by where it leads,
/// and what is opened is that place, so it can't be swapped between the check and the opening.
func folderAt(_ path: String) -> (folder: String?, why: String?) {
    let real = URL(fileURLWithPath: path).resolvingSymlinksInPath().path
    var isDir: ObjCBool = false
    guard FileManager.default.fileExists(atPath: real, isDirectory: &isDir) else { return (nil, "There is no folder at that path.") }
    guard isDir.boolValue else { return (nil, "That is a file, not a folder. Only folders are opened this way.") }
    if NSWorkspace.shared.isFilePackage(atPath: real) { return (nil, "That is a program or a bundle, not a folder. Only folders are opened this way.") }
    return (real, nil)
}
