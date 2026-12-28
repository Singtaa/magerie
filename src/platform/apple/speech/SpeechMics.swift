// SpeechMics.swift: the mics connected to this Mac, for the person to pick from (docs/design/voice-notes.md).
// Read from Core Audio's own list: it opens no mic, asks for no permission and changes nothing. That matters
// for Bluetooth headphones, whose sound drops to call quality while anything holds their mic open.

import CoreAudio
import Foundation

struct SpeechMic {
    let device: AudioDeviceID
    let id: String         // Core Audio's UID: the same after a restart or a replug
    let name: String       // as System Settings, Sound says it
    let isDefault: Bool
    let isVirtual: Bool    // made by a program
    let muted: Bool
    let volume: Double     // 0 to 1; 1 for a mic with no level of its own
}

enum SpeechMics {
    static func all() -> [SpeechMic] {
        let chosen = defaultDevice()
        return devices().compactMap { mic($0, isDefault: $0 == chosen) }
    }

    /// The one with this id; nil when it is not connected. "": the system's default.
    static func find(_ id: String) -> SpeechMic? { all().first { id.isEmpty ? $0.isDefault : $0.id == id } }

    private static func mic(_ device: AudioDeviceID, isDefault: Bool) -> SpeechMic? {
        guard hears(device), let id = text(device, kAudioDevicePropertyDeviceUID), let name = text(device, kAudioObjectPropertyName) else { return nil }
        // What macOS makes for an engine on the default mic: this app's own, never the person's.
        if id.hasPrefix("CADefaultDeviceAggregate") || number(device, kAudioDevicePropertyIsHidden, UInt32(0)) != 0 { return nil }
        let made = number(device, kAudioDevicePropertyTransportType, UInt32(0)) == kAudioDeviceTransportTypeVirtual
        let muted = number(device, kAudioDevicePropertyMute, UInt32(0), kAudioDevicePropertyScopeInput) != 0
        return SpeechMic(device: device, id: id, name: name, isDefault: isDefault, isVirtual: made, muted: muted, volume: volume(device))
    }

    private static func address(_ what: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope, _ element: UInt32 = 0) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: what, mScope: scope, mElement: element)
    }

    private static func devices() -> [AudioDeviceID] {
        var at = address(kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal)
        let system = AudioObjectID(kAudioObjectSystemObject)
        var bytes: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(system, &at, 0, nil, &bytes) == noErr, bytes > 0 else { return [] }
        var list = [AudioDeviceID](repeating: 0, count: Int(bytes) / MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(system, &at, 0, nil, &bytes, &list) == noErr else { return [] }
        // One may have gone between the two calls.
        return Array(list.prefix(Int(bytes) / MemoryLayout<AudioDeviceID>.size))
    }

    private static func defaultDevice() -> AudioDeviceID {
        number(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultInputDevice, AudioDeviceID(kAudioObjectUnknown))
    }

    private static func hears(_ device: AudioDeviceID) -> Bool {
        var at = address(kAudioDevicePropertyStreams, kAudioDevicePropertyScopeInput)
        var bytes: UInt32 = 0
        return AudioObjectGetPropertyDataSize(device, &at, 0, nil, &bytes) == noErr && bytes > 0
    }

    /// The whole mic's level, else its loudest channel's.
    private static func volume(_ device: AudioDeviceID) -> Double {
        let levels = [0, 1, 2].map { number(device, kAudioDevicePropertyVolumeScalar, Float32(-1), kAudioDevicePropertyScopeInput, $0) }
        if levels[0] >= 0 { return Double(levels[0]) }
        let loudest = max(levels[1], levels[2])
        return loudest >= 0 ? Double(loudest) : 1
    }

    /// `none` where the device has no such property.
    private static func number<T: BitwiseCopyable>(_ object: AudioObjectID, _ what: AudioObjectPropertySelector, _ none: T,
                                                   _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal, _ element: UInt32 = 0) -> T {
        var at = address(what, scope, element)
        var value = none
        var bytes = UInt32(MemoryLayout<T>.size)
        guard AudioObjectHasProperty(object, &at), AudioObjectGetPropertyData(object, &at, 0, nil, &bytes, &value) == noErr else { return none }
        return value
    }

    private static func text(_ object: AudioObjectID, _ what: AudioObjectPropertySelector) -> String? {
        var at = address(what, kAudioObjectPropertyScopeGlobal)
        var value: Unmanaged<CFString>?
        var bytes = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        guard AudioObjectGetPropertyData(object, &at, 0, nil, &bytes, &value) == noErr, let value else { return nil }
        let found = value.takeRetainedValue() as String
        return found.isEmpty ? nil : found
    }
}
