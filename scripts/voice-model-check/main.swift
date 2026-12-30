// The speech engine's own start on a language this Mac has no model for: the download is asked for, said,
// and then the words come (run.sh). Prints one line a step; exit 0 when all of it held.
import Foundation
import Speech

nonisolated(unsafe) var rows: [(at: Double, row: [String: Any])] = []
let lock = NSLock()
let zero = Date()

func hear(_ context: UnsafeMutableRawPointer?, _ text: UnsafePointer<CChar>) {
    guard let row = try? JSONSerialization.jsonObject(with: Data(String(cString: text).utf8)) as? [String: Any] else { return }
    lock.withLock { rows.append((Date().timeIntervalSince(zero), row)) }
}

func waited(_ most: Double, _ kind: String, _ from: Int = 0) async -> Int? {
    let end = Date().addingTimeInterval(most)
    while Date() < end {
        if let i = lock.withLock({ rows.indices.first { $0 >= from && (rows[$0].row["kind"] as? String == kind || rows[$0].row["kind"] as? String == "error") } }) { return i }
        try? await Task.sleep(nanoseconds: 20_000_000)
    }
    return nil
}

@available(macOS 26.0, *)
func state(_ when: String, _ locale: Locale) async -> Bool {
    let speech = await SpeechTranscriber.installedLocales.contains { $0.identifier(.bcp47) == locale.identifier(.bcp47) }
    let names = await DictationTranscriber.installedLocales.contains { $0.identifier(.bcp47) == locale.identifier(.bcp47) }
    let held = await AssetInventory.reservedLocales.map(\.identifier)
    print("\(when): \(locale.identifier) speech model \(speech ? "here" : "not here"), names' model \(names ? "here" : "not here"), held by this check: \(held)")
    return speech
}

/// The rule for a download that may never end, with stand-ins for it and a limit of 1 s in place of a minute.
@available(macOS 26.0, *)
func waits() async -> Bool {
    struct Refused: Error {}
    final class Box: @unchecked Sendable {
        private let lock = NSLock()
        private var v = 0.0
        var value: Double { get { lock.withLock { v } } set { lock.withLock { v = newValue } } }
    }
    func run(_ name: String, _ want: String, _ from: Double, _ to: Double, _ moved: Box = Box(), limit: Double = 1, _ work: @escaping @Sendable () async throws -> Void) async -> Bool {
        let began = Date()
        var got = "ended"
        do { try await SpeechWait.follow(limit: { limit }, moved: { moved.value }, work) } catch is SpeechWait.Still { got = "stood still" } catch { got = "failed" }
        let took = Date().timeIntervalSince(began), ok = got == want && took >= from && took <= to
        print("\(ok ? "GREEN" : "RED"): a download that \(name): \(got) after \(String(format: "%.2f", took)) s")
        return ok
    }
    let slow = Box(), stops = Box(), goesOn = Box()
    var ok = await run("never moves", "stood still", 1, 1.6) { try await Task.sleep(for: .seconds(3600)) }
    ok = await run("moves slowly, for 3 limits", "ended", 3, 4.5, slow) {
        for i in 1...6 {
            try await Task.sleep(for: .milliseconds(500))
            slow.value = Double(i) / 6
        }
    } && ok
    ok = await run("moves, then stops", "stood still", 1.4, 2.3, stops) {
        try await Task.sleep(for: .milliseconds(500))
        stops.value = 0.5
        try await Task.sleep(for: .seconds(3600))
    } && ok
    ok = await run("is refused", "failed", 0, 0.5) { throw Refused() } && ok
    ok = await run("is slower than the limit and says nothing", "stood still", 1, 1.6) {
        try await Task.sleep(for: .milliseconds(1800))
        goesOn.value = 1
    } && ok
    ok = await run("says nothing, so has the longer limit", "ended", 1.7, 2.4, limit: 5) { try await Task.sleep(for: .milliseconds(1800)) } && ok
    print("\(goesOn.value == 1 ? "GREEN" : "RED"): that one went on by itself to its end")
    let onOff = await offlines()
    return ok && goesOn.value == 1 && onOff
}

/// No network, one that comes back, one that goes half way and one that leads nowhere, with a stand-in for it.
@available(macOS 26.0, *)
func offlines() async -> Bool {
    final class Net: @unchecked Sendable {
        private let lock = NSLock()
        private var off: Bool, gone = false, told: [String] = [], first = -1.0
        let t0 = Date()
        init(_ off: Bool) { self.off = off }
        var isOff: Bool { get { lock.withLock { off } } set { lock.withLock { off = newValue } } }
        var over: Bool { get { lock.withLock { gone } } set { lock.withLock { gone = newValue } } }
        func say(_ s: SpeechWait.Step) { lock.withLock { told.append("\(s)"); if first < 0 { first = Date().timeIntervalSince(t0) } } }
        var says: String { lock.withLock { told.joined(separator: ", ") } }
        var saidAt: Double { lock.withLock { first } }
        func after(_ s: Double, _ act: @escaping @Sendable (Net) -> Void) { Task { try? await Task.sleep(for: .seconds(s)); act(self) } }
    }
    func run(_ name: String, _ net: Net, _ want: String, _ told: String, gets: @escaping (Int) async -> Bool) async -> Bool {
        var got = "", asks = 0, here = false
        do {
            got = try await SpeechWait.bring(offline: { net.isOff }, over: { net.over }, say: net.say, here: { here }, get: { asks += 1; here = await gets(asks) }) ? "came" : "did not come"
        } catch { got = "given up" }
        let ok = got == want && net.says == told && net.saidAt < 0.1
        print("\(ok ? "GREEN" : "RED"): \(name): \(got) after \(String(format: "%.2f", Date().timeIntervalSince(net.t0))) s, said \(net.says) (first at \(String(format: "%.2f", net.saidAt)) s)")
        return ok
    }
    // Each made just before its run: its clock starts then.
    let back = Net(true)
    back.after(1) { $0.isOff = false }
    var ok = await run("no network, back after 1 s", back, "came", "offline, getting") { _ in true }
    let closed = Net(true)
    closed.after(0.5) { $0.over = true }
    ok = await run("no network, the panel closed", closed, "given up", "offline") { _ in true } && ok
    let half = Net(false)
    ok = await run("the network goes half way and comes back", half, "came", "getting, offline, getting") { ask in
        if ask == 1 { half.isOff = true; half.after(0.5) { $0.isOff = false } }
        return ask == 2
    } && ok
    return await run("a network that leads nowhere", Net(false), "did not come", "getting") { _ in false } && ok
}

/// Asked for twice, as Try again does while the first download still runs: both end with the model here, and
/// the second sees the first's progress.
@available(macOS 26.0, *)
func again(_ locale: Locale) async -> Bool {
    let kind = SpeechEar.Kind(locale: locale, near: nil, names: []), id = locale.identifier(.bcp47), t0 = Date()
    func at() -> String { String(format: "%.1f", Date().timeIntervalSince(t0)) }
    let first = Task { try await SpeechModel.ready(for: kind, over: { false }) { print("asked for: \($0)") } }
    try? await Task.sleep(for: .seconds(1))
    let watch = Task {
        var seen: [Double] = [], at = Date(), longest = 0.0
        while !Task.isCancelled {
            let now = SpeechModel.downloads.done(id)
            if now != seen.last {
                if !seen.isEmpty { longest = max(longest, Date().timeIntervalSince(at)) }
                seen.append(now)
                at = Date()
            }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return (seen, longest)
    }
    do {
        _ = try await SpeechModel.ready(for: kind, over: { false }) { _ in print("asked for again, says how far it is: \(SpeechModel.downloads.says(id))") }
        print("the second is here after \(at()) s")
        _ = try await first.value
        print("the first after \(at()) s")
    } catch { print("RED: \(error)") }
    watch.cancel()
    let (seen, longest) = await watch.value
    print("moved: \(seen.map { String(format: "%.2f", $0) }.joined(separator: " ")); longest still \(String(format: "%.1f", longest)) s")
    let ok = await state("then", locale) && seen.count > 2
    print(ok ? "GREEN" : "RED")
    return ok
}

@main struct Check {
    static func main() async {
        setvbuf(stdout, nil, _IOLBF, 0)
        guard #available(macOS 26.0, *) else { print("needs macOS 26"); exit(2) }
        let args = CommandLine.arguments
        if args[1] == "waits" { exit(await waits() ? 0 : 1) }
        if args[1] == "again" {
            guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: args[2])) else { exit(2) }
            exit(await again(locale) ? 0 : 1)
        }
        // `missing`: a language with no model here, of those named after it.
        if args[1] == "missing" {
            for id in args[2].split(separator: ",").map(String.init) {
                let l = Locale(identifier: id)
                guard let s = await SpeechTranscriber.supportedLocale(equivalentTo: l) else { continue }
                if await !SpeechTranscriber.installedLocales.contains(where: { $0.identifier(.bcp47) == s.identifier(.bcp47) }) { print(id); exit(0) }
            }
            exit(1)
        }
        if args[1] == "release" {
            for l in await AssetInventory.reservedLocales { print("let go of \(l.identifier): \(await AssetInventory.release(reservedLocale: l))") }
            _ = await state("after", Locale(identifier: args[2]))
            exit(0)
        }
        let wav = args[2], expect = args[3].lowercased(), missing = args[1] == "get"
        // The language the person has, whatever the app's own words are in.
        guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: Locale.preferredLanguages[0])) else { print("no transcriber for \(Locale.preferredLanguages)"); exit(2) }
        print("the person's language \(Locale.preferredLanguages[0]), the app's locale \(Locale.current.identifier)")
        let had = await state("before", locale)
        guard had != missing else { print("RED: wrong start"); exit(2) }
        guard mg_speech_start(wav, 1, "Magerie", 1, "", hear, nil) == 1 else { print("RED: did not start"); exit(1) }
        var from = 0, came = true
        if missing {
            let coming = await waited(20, "model")
            came = coming.map { i in lock.withLock { rows[i].row["ready"] as? Bool == false } } ?? false
            print(came ? "said it is coming at \(String(format: "%.2f", rows[coming!].at)) s" : "RED: never said a model is coming")
            if came, let here = await waited(600, "model", coming! + 1) {
                let row = lock.withLock { rows[here] }
                print("then \(row.row) at \(String(format: "%.1f", row.at)) s")
                from = here
            }
        }
        _ = await waited(25, "final", from)
        mg_speech_stop()
        _ = await waited(20, "done", from)
        let (text, errors, models) = lock.withLock { (
            rows.filter { $0.row["kind"] as? String == "final" }.compactMap { $0.row["text"] as? String }.joined(),
            rows.filter { $0.row["kind"] as? String == "error" }.compactMap { $0.row["message"] as? String },
            rows.filter { $0.row["kind"] as? String == "model" }.count) }
        print("heard: \(text)")
        if !errors.isEmpty { print("errors: \(errors)") }
        _ = await state("then", locale)
        let ok = came && errors.isEmpty && text.lowercased().contains(expect) && (missing || models == 0)
        print(ok ? "GREEN" : "RED")
        exit(ok ? 0 : 1)
    }
}
