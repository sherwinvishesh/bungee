// Quiet while the person talks.
//
// A video playing out loud reaches the microphone and its words end up in the request.
// While the talk key is held, the sound going out is muted, and it is put back the moment
// the key is let go. Nothing is touched when nothing is playing, or when it is already
// muted, and a change the person makes meanwhile is left alone.

import CoreAudio
import Foundation

/// The sound output, as far as `Quiet` needs it. The tests use a pretend one.
protocol SoundOutput {
    /// The output in use now, when something is playing on it.
    func playing() -> UInt32?
    /// Nil when this output has no mute.
    func muted(_ device: UInt32) -> Bool?
    func setMuted(_ device: UInt32, _ on: Bool) -> Bool
    /// The parts with a volume that can be changed: one for the whole output, or one for each side.
    func volumes(_ device: UInt32) -> [UInt32: Float32]
    func setVolume(_ device: UInt32, _ part: UInt32, _ to: Float32) -> Bool
}

final class Quiet: @unchecked Sendable {
    static let shared = Quiet(SystemSound())

    private let out: SoundOutput
    /// Longer than any recording: the sound comes back even if nobody asks for it.
    private let longest: TimeInterval
    private let lock = NSLock()
    private var held: [String: Any]?
    private var turn = 0

    init(_ out: SoundOutput, longest: TimeInterval = 30) {
        self.out = out
        self.longest = longest
    }

    /// What was changed, in a form another helper's `restore` can use. Nil when nothing was.
    func hold() -> [String: Any]? {
        lock.lock(); defer { lock.unlock() }
        if let held { return held }
        guard let device = out.playing() else { return nil }
        var was: [String: Any] = ["device": Int(device)]
        if let muted = out.muted(device) {
            guard !muted, out.setMuted(device, true) else { return nil }
            was["mute"] = true
        } else {
            var volumes: [String: Any] = [:]
            for (part, v) in out.volumes(device) where v > 0 && out.setVolume(device, part, 0) { volumes[String(part)] = Double(v) }
            if volumes.isEmpty { return nil }
            was["volumes"] = volumes
        }
        held = was
        turn += 1
        let mine = turn
        DispatchQueue.global().asyncAfter(deadline: .now() + longest) { [weak self] in self?.restoreIfStill(mine) }
        return was
    }

    /// Puts the sound back. `from` is what a helper that has since stopped had changed.
    func restore(from: [String: Any]? = nil) {
        lock.lock(); defer { lock.unlock() }
        guard let was = held ?? from else { return }
        putBack(was)
    }

    private func restoreIfStill(_ mine: Int) {
        lock.lock(); defer { lock.unlock() }
        if turn == mine, let held { putBack(held) }
    }

    private func putBack(_ was: [String: Any]) {
        held = nil
        guard let id = (was["device"] as? NSNumber)?.uint32Value else { return }
        if (was["mute"] as? Bool) == true, out.muted(id) == true { _ = out.setMuted(id, false) }
        guard let volumes = was["volumes"] as? [String: Any] else { return }
        let now = out.volumes(id)
        for (part, v) in volumes {
            guard let part = UInt32(part), let v = (v as? NSNumber)?.floatValue, v > 0, v <= 1 else { continue }
            // Turned up by the person meanwhile: theirs stays.
            if now[part] == 0 { _ = out.setVolume(id, part, v) }
        }
    }
}

/// The Mac's own sound output.
struct SystemSound: SoundOutput {
    func playing() -> UInt32? {
        let d = get(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyScopeGlobal, 0, AudioDeviceID(0))
        guard let d, d != kAudioObjectUnknown, get(d, kAudioDevicePropertyDeviceIsRunningSomewhere, kAudioObjectPropertyScopeGlobal, 0, UInt32(0)) == 1 else { return nil }
        return d
    }

    func muted(_ device: UInt32) -> Bool? {
        guard canSet(device, kAudioDevicePropertyMute, 0) else { return nil }
        return get(device, kAudioDevicePropertyMute, kAudioObjectPropertyScopeOutput, 0, UInt32(0)).map { $0 != 0 }
    }

    func setMuted(_ device: UInt32, _ on: Bool) -> Bool { set(device, kAudioDevicePropertyMute, 0, UInt32(on ? 1 : 0)) }

    func volumes(_ device: UInt32) -> [UInt32: Float32] {
        let parts: [UInt32] = canSet(device, kAudioDevicePropertyVolumeScalar, 0) ? [0] : [1, 2].filter { canSet(device, kAudioDevicePropertyVolumeScalar, $0) }
        var all: [UInt32: Float32] = [:]
        for part in parts { all[part] = get(device, kAudioDevicePropertyVolumeScalar, kAudioObjectPropertyScopeOutput, part, Float32(0)) }
        return all
    }

    func setVolume(_ device: UInt32, _ part: UInt32, _ to: Float32) -> Bool { set(device, kAudioDevicePropertyVolumeScalar, part, to) }

    private func get<T>(_ object: AudioObjectID, _ what: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope, _ part: UInt32, _ empty: T) -> T? {
        var a = AudioObjectPropertyAddress(mSelector: what, mScope: scope, mElement: part)
        guard AudioObjectHasProperty(object, &a) else { return nil }
        var value = empty
        var size = UInt32(MemoryLayout<T>.size)
        return withUnsafeMutablePointer(to: &value) { AudioObjectGetPropertyData(object, &a, 0, nil, &size, $0) } == noErr ? value : nil
    }

    private func canSet(_ device: AudioDeviceID, _ what: AudioObjectPropertySelector, _ part: UInt32) -> Bool {
        var a = AudioObjectPropertyAddress(mSelector: what, mScope: kAudioObjectPropertyScopeOutput, mElement: part)
        var yes = DarwinBoolean(false)
        return AudioObjectHasProperty(device, &a) && AudioObjectIsPropertySettable(device, &a, &yes) == noErr && yes.boolValue
    }

    private func set<T>(_ device: AudioDeviceID, _ what: AudioObjectPropertySelector, _ part: UInt32, _ value: T) -> Bool {
        var a = AudioObjectPropertyAddress(mSelector: what, mScope: kAudioObjectPropertyScopeOutput, mElement: part)
        var v = value
        return withUnsafePointer(to: &v) { AudioObjectSetPropertyData(device, &a, 0, nil, UInt32(MemoryLayout<T>.size), $0) } == noErr
    }
}
