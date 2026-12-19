// Opening a web address.
//
// The address goes to the browser through the workspace, the way a link in any other app
// does. No keys are pressed and no field is filled, so nothing depends on where the focus
// is, on the address bar's suggestions, or on the page that is open now.

import AppKit

/// Where apps a person uses live. Browsers unpacked elsewhere (test copies in a cache) are not offered.
private func isUsualPlace(_ url: URL) -> Bool {
    let path = url.path
    return path.hasPrefix("/Applications/") || path.hasPrefix("/System/") || path.hasPrefix(NSHomeDirectory() + "/Applications/")
}

/// The apps that open web addresses, as macOS lists them: the one used last first, then
/// others that are running, then the default browser, then the rest.
func browsers() -> [[String: Any]] {
    guard let probe = URL(string: "https://example.com") else { return [] }
    let ws = NSWorkspace.shared
    let main = ws.urlForApplication(toOpen: probe).flatMap { Bundle(url: $0)?.bundleIdentifier }
    var seen = Set<String>()
    var found: [(sort: Int, json: [String: Any])] = []
    for url in ws.urlsForApplications(toOpen: probe) {
        guard let id = Bundle(url: url)?.bundleIdentifier, !seen.contains(id) else { continue }
        let running = ws.runningApplications.filter { $0.bundleIdentifier == id && $0.activationPolicy == .regular && !ownPids.contains($0.processIdentifier) }
        if running.isEmpty && !isUsualPlace(url) { continue }
        seen.insert(id)
        let rank = running.compactMap { RecentApps.shared.rank($0.processIdentifier) }.min()
        let isDefault = id == main
        let sort = rank ?? ((running.isEmpty ? 200 : 100) + (isDefault ? 0 : 1))
        let name = running.first?.localizedName ?? url.deletingPathExtension().lastPathComponent
        found.append((sort, ["appId": id, "name": name, "running": !running.isEmpty, "isDefault": isDefault]))
    }
    return found.enumerated().sorted { ($0.element.sort, $0.offset) < ($1.element.sort, $1.offset) }.map { $0.element.json }
}

func openUrl(_ raw: String, appId: String) -> Receipt {
    guard let url = URL(string: raw), let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http", url.host?.isEmpty == false else {
        return .bad("not-supported", "Only http and https addresses can be opened.")
    }
    let ws = NSWorkspace.shared
    let running = runningApp(appId)
    if let app = running, ownPids.contains(app.processIdentifier) { return .bad("own-window", "Bungee does not open pages in itself.") }
    guard let appAt = running?.bundleURL ?? ws.urlForApplication(withBundleIdentifier: appId) else { return .bad("target-gone", "That browser was not found.") }
    final class Box: @unchecked Sendable { var app: NSRunningApplication?; var err: Error? }
    let box = Box()
    let sem = DispatchSemaphore(value: 0)
    let cfg = NSWorkspace.OpenConfiguration()
    cfg.activates = true
    ws.open([url], withApplicationAt: appAt, configuration: cfg) { app, err in
        box.app = app
        box.err = err
        sem.signal()
    }
    // A browser that is not running yet has to start first; the engine allows 30 seconds for this step.
    if sem.wait(timeout: .now() + 25) == .timedOut { return .bad("timeout", "The browser took too long to open the page.") }
    guard box.err == nil, let app = box.app else { return .bad("driver-error", "The browser could not open that address.") }
    var r = Receipt.good("system")
    if running == nil, let id = app.bundleIdentifier { r.created = ["apps": [id]] }
    return r
}
