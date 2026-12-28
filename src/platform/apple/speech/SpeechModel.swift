// SpeechModel.swift: Apple's speech models, got before a session's ears start. macOS keeps them for all apps
// and downloads one only when an app asks: a Mac where nothing ever has gets none, and then no word comes.
// Asked for through AssetInventory; it is Apple's download, by macOS, from Apple.
import Foundation
import Speech

@available(macOS 26.0, *)
enum SpeechModel {
    /// Said as it is, in the panel, with a way to try again.
    struct Missing: LocalizedError {
        var errorDescription: String? { "Couldn't get the speech model. Is this Mac online?" }
    }

    /// `kind` once its models are on this Mac. `say` is told when that takes a download, or a network first. The names' model
    /// is no reason to wait or to fail: without it (`near` nil) the talk goes on, and it is there for a later one.
    static func ready(for kind: SpeechEar.Kind, over: () -> Bool, say: (SpeechWait.Step) -> Void) async throws -> SpeechEar.Kind {
        let (speech, named) = SpeechEar.transcribers(kind)
        let all: [any SpeechModule] = named.map { [speech, $0] } ?? [speech]
        // The status is of what this app has asked for, so it can say no of a model another app brought:
        // installedLocales says what is on the Mac.
        if await AssetInventory.status(forModules: all) == .installed { return kind }
        await makeRoom(for: kind)
        if await hears(kind.locale) {
            // It works as it is; asked for all the same, so macOS keeps it for this app.
            Task { await get(all, kind.locale, offline: { false }) }
        } else {
            let network = SpeechNetwork()
            await network.known()
            guard try await SpeechWait.bring(offline: { network.offline }, over: over, say: say, here: { await hears(kind.locale) },
                                             get: { await get(all, kind.locale, offline: { network.offline }) }) else { throw Missing() }
        }
        if let near = kind.near, await !namesHeard(near) { return SpeechEar.Kind(locale: kind.locale, near: nil, names: kind.names) }
        return kind
    }

    /// The language to hear: the first the person put in System Settings that Apple's transcriber knows.
    /// Not Locale.current, which in an app with English words alone is English in any country (en_FR).
    static func language() async -> Locale {
        for id in Locale.preferredLanguages {
            if let known = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: id)) { return known }
        }
        return Locale(identifier: "en-US")
    }

    private static func hears(_ locale: Locale) async -> Bool {
        await SpeechTranscriber.installedLocales.contains { $0.identifier(.bcp47) == locale.identifier(.bcp47) }
    }

    private static func namesHeard(_ locale: Locale) async -> Bool {
        await DictationTranscriber.installedLocales.contains { $0.identifier(.bcp47) == locale.identifier(.bcp47) }
    }

    /// A download is not waited for once its progress has stood still this long, seconds: there may be no
    /// network, and Apple does not say that it then fails. A real one moves every 2 s or so.
    static let still = 60.0
    /// The same for one that says nothing of its progress, which a slow line cannot be told from no line by.
    static let silent = 300.0
    /// The same once the network has gone: longer than Wi-Fi takes to change its base station.
    static let gone = 5.0

    /// Ends when the download has, has failed or stands still: macOS goes on with it by itself, and the next
    /// talk asks again.
    private static func get(_ modules: [any SpeechModule], _ locale: Locale, offline: @escaping () -> Bool) async {
        let id = locale.identifier(.bcp47)
        do {
            try await SpeechWait.follow(limit: { offline() ? gone : downloads.says(id) ? still : silent }, moved: { downloads.done(id) }) {
                guard let request = try await AssetInventory.assetInstallationRequest(supporting: modules) else { return }
                downloads.add(request.progress, id)
                defer { downloads.drop(request.progress, id) }
                try await request.downloadAndInstall()
            }
        } catch { NSLog("Voice Notes: no speech model: %@", String(describing: error)) }
    }

    static let downloads = Downloads()

    /// What this app is getting, by language. Every request's progress is kept while it runs, for macOS joins
    /// one asked for again (Try again) to the first, and a request can stay at 0 of 0 all along.
    final class Downloads: @unchecked Sendable {
        private let lock = NSLock()
        private var now: [String: [Progress]] = [:]
        func add(_ p: Progress, _ id: String) { lock.withLock { now[id, default: []].append(p) } }
        func drop(_ p: Progress, _ id: String) { lock.withLock { now[id]?.removeAll { $0 === p } } }
        /// Changes whenever any of them moves; -1 with none, as before macOS has answered at all.
        func done(_ id: String) -> Double {
            let all = lock.withLock { now[id] ?? [] }
            return all.isEmpty ? -1 : all.reduce(0) { $0 + $1.fractionCompleted }
        }
        /// False when there are some and none says how far it is.
        func says(_ id: String) -> Bool {
            let all = lock.withLock { now[id] ?? [] }
            return all.isEmpty || all.contains { !$0.isIndeterminate }
        }
    }

    /// An app may hold only so many languages. Magerie hears one: those from before the person changed theirs go.
    private static func makeRoom(for kind: SpeechEar.Kind) async {
        let wanted = Set([kind.locale, kind.near ?? kind.locale].map { $0.identifier(.bcp47) })
        let held = await AssetInventory.reservedLocales
        guard held.count + wanted.count > AssetInventory.maximumReservedLocales else { return }
        for locale in held where !wanted.contains(locale.identifier(.bcp47)) { await AssetInventory.release(reservedLocale: locale) }
    }
}
