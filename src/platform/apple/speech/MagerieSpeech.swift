// MagerieSpeech.swift: the Mac's speech engine for Voice Notes (docs/design/voice-notes.md section 6.1):
// the mic, or a wav for tests, into Apple's on-device SpeechAnalyzer + SpeechTranscriber (macOS 26).
//
// Built into its own libMagerieSpeech.dylib against the macOS 26 SDK and loaded with dlopen by
// AppleSpeechEngine.mm, so the app itself still builds on the older SDK and runs on macOS 15, where the
// library does not load and Voice Notes is not offered. C entry points only (@_cdecl); one session at
// a time. Results are JSON, delivered on the analyzer's own thread to the callback:
//
//   {"kind":"volatile","text":"I want this","start":8310}      the words so far, rewritten each time
//   {"kind":"final","seq":0,"naming":true,"text":"I want this one.","words":[{"w":"I","t0":8310,"t1":8460}, ...]}
//   {"kind":"revise","seq":0,"text":"Open Magerie.","words":[...]}   final 0 again, the names put in; one for
//                                                              each final that said "naming"
//   {"kind":"level","rms":0.031,"t":4200}                      about 10 a second; t: the audio heard so far
//   {"kind":"cut","at":5120,"t":5160}                          the sound was cut in two at t, for the
//                                                              mg_speech_cut asked at 5120
//   {"kind":"mic","open":true,"at":8200}                       the first sound after mg_speech_listen(1), or the
//                                                              last one before the mic closed
//   {"kind":"using","id":"...","name":"MacBook Pro Microphone"}   the mic it opened, each time it opens one
//   {"kind":"said","at":5120}                                  every word before that cut is given out, final
//                                                              and named
//   {"kind":"model","ready":false,"offline":false}                             nothing is heard until Apple's speech model is on
//                                                              this Mac (SpeechModel.swift); then "ready":true
//   {"kind":"error","message":"..."}
//   {"kind":"done"}                                            after a stop, every final delivered
//
// The person's names (mg_speech_start's word list) go in through a second transcriber on the same audio,
// Apple's DictationTranscriber, which takes the list: where it heard a listed name, the name replaces
// the words SpeechTranscriber heard there (SpeechNames.swift). The dictation finalizes only at a pause
// (about 2 s of quiet, measured), so each final goes at once as heard, and a "revise" with its seq
// follows once the dictation has caught up, whether a name changed it or not. Every revise comes before
// done. Neither is hurried: SpeechAnalyzer.finalize(through:) in the middle of a talk brings the last
// words at once, and then the transcriber misses the next ones (38 to 73 words of 231, measured).
//
// mg_speech_cut brings the words so far at once: the sound is cut in two at a quiet moment by the time
// asked (SpeechCut.swift), and each part has transcribers of its own, ended with it (SpeechEar.swift).
//
// Times are ms since mg_speech_start. A final word's t0 is snapped to the first voiced 10 ms frame in
// it: the transcriber gives the first word after a silence the silence's start (measured 1.2 s early).
// The audio is never stored: each buffer is analysed and dropped. A session may run for hours (the
// continuous talk, section 10.2h): what it remembers of the sound is bounded, and a mic that changes
// under it (headphones plugged in) is opened again, silence put in for the gap so the times stay true.
// mg_speech_listen closes the mic and opens it again in one session; the time between is skipped
// (SpeechClock.swift).
import AVFoundation
import Foundation
import Speech

public typealias MGSpeechCallback = @convention(c) (UnsafeMutableRawPointer?, UnsafePointer<CChar>) -> Void

private func json(_ object: [String: Any]) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: object), let s = String(data: data, encoding: .utf8) else { return "{}" }
    return s
}

/// Loudness kept for placing words, 10 ms frames: far longer than any word waits to be final.
private let keptFrames = 60 * 100
/// A gap in the mic's audio shorter than this is its own jitter, ms.
private let gapFrom: Double = 100
/// The longest gap filled with silence, ms; past it (the Mac slept) the clock moves on instead.
private let gapFilled: Double = 60_000

/// Ms on a clock that runs through sleep and never jumps, as the app's own (steady_clock).
private func clockMs() -> Double { Double(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)) / 1e6 }

@available(macOS 26.0, *)
private final class Session: @unchecked Sendable {
    let callback: MGSpeechCallback
    let context: UnsafeMutableRawPointer?
    let startedAt = clockMs()
    let lock = NSLock()
    var rms: [Float] = []          // one per 10 ms of audio, the last keptFrames
    var rmsFrom = 0                // the frames let go before rms[0]
    var levelAt = 0
    var cuts = SpeechCuts()
    var fedSamples = 0             // of the sound itself, the silence put in left out
    var lastBar: Float?            // the voiced bar while enough sound was there to tell
    var fromFile = false
    var clock = SpeechClock()      // where the sound lies on the session's clock
    var listening: Bool            // the mic is wanted, or a file's sound is
    var micReady = false           // the transcribers take sound
    var resuming = true            // the next sound begins a stretch of its own
    var closeAsked: Double?        // close at the first quiet moment from here, ms on the clock
    var fileMs = 0.0               // how far a test's file is read
    let micQueue = DispatchQueue(label: "magerie.speech.mic")   // opening takes a while, and never on the app's thread
    var kind: SpeechEar.Kind?
    var ear: SpeechEar?            // hears the sound now
    var nextEar: SpeechEar?        // waits for the next cut
    var engine: AVAudioEngine?
    var deviceChanged: NSObjectProtocol?
    var mic: String                // the one the person picked (SpeechMic.id), "" for the default
    var ending = false             // stop or cancel asked: the mic is not opened again
    var converter: AVAudioConverter?
    var format: AVAudioFormat?
    var fileTask: Task<Void, Never>?
    var carry: [Int16] = []        // samples short of a whole 10 ms frame
    let names: [String]            // the person's names, for the dictation
    let vocabularyLock = NSLock()
    var vocabulary: ((String) -> Bool)?
    var seq = 0

    init(callback: @escaping MGSpeechCallback, context: UnsafeMutableRawPointer?, names: [String], listening: Bool, mic: String) {
        self.mic = mic
        self.listening = listening
        self.callback = callback
        self.context = context
        self.names = names
    }

    // Its words and its text.
    func spoken(_ text: AttributedString, by ear: SpeechEar) -> (text: String, words: [SpokenWord]) {
        var words: [SpokenWord] = []
        var kept = ""
        let start = lock.withLock { ear.from }
        for run in text.runs {
            let raw = String(text[run.range].characters)
            let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if !s.isEmpty, let tr = run.audioTimeRange {
                let (from, to) = lock.withLock { clock.word(start + tr.start.seconds * 1000, start + tr.end.seconds * 1000) }
                let word = SpokenWord(w: s, t0: from, t1: to)
                words.append(word)
            }
            kept += raw
        }
        return (kept, words)
    }

    // Cut the sound at the first quiet moment by `at`.
    func cut(at: Double, before: Bool) {
        lock.withLock { cuts.ask(at, before: before) }
    }

    func timed(_ words: [SpokenWord]) -> [[String: Any]] {
        words.enumerated().map { i, word in
            let t0 = voicedStart(word.t0, word.t1)
            // The transcriber runs a last word on into the quiet after it (0.45 s, measured).
            return ["w": word.w, "t0": t0, "t1": i == words.count - 1 ? voicedEnd(t0, word.t1) : word.t1]
        }
    }

    // A speech final: sent as heard, and kept for the dictation when there is one.
    func final(_ text: String, _ words: [SpokenWord], by ear: SpeechEar) {
        let n: Int = lock.withLock { seq += 1; return seq - 1 }
        send(["kind": "final", "seq": n, "naming": !names.isEmpty, "text": text, "words": timed(words)])
        if names.isEmpty { return }
        lock.withLock { ear.pending.append((n, text, words)) }
        revise(ear)
    }

    // Whether a word is one of the language's own. The list (about 50 ms) is read the first time one is asked.
    func known(_ word: String) -> Bool {
        vocabularyLock.withLock {
            if vocabulary == nil { vocabulary = kind.map { SpeechNames.vocabulary($0.locale) } ?? { _ in true } }
            return vocabulary!(word)
        }
    }

    // A revise for each final the ear's dictation has caught up with (all once it is done), the names put in.
    func revise(_ ear: SpeechEar) {
        lock.lock()
        var ready: [(seq: Int, text: String, words: [SpokenWord])] = []
        while let first = ear.pending.first, ear.heardAll || (first.words.last?.t1 ?? 0) <= ear.heardThrough {
            ready.append(ear.pending.removeFirst())
        }
        let heard = ear.heard
        // Only words a final still to come may hold are kept.
        let from = (ear.pending.first?.words.first?.t0 ?? ear.heardThrough) - 10_000
        ear.heard.removeAll { $0.t1 < from }
        lock.unlock()
        for final in ready {
            let merged = SpeechNames.merge(final.words, heard: heard, names: names, known: known)
            let text = merged == final.words ? final.text : merged.map(\.w).joined(separator: " ")
            send(["kind": "revise", "seq": final.seq, "text": text, "words": timed(merged)])
        }
    }


    var over: Bool { lock.withLock { ending } }

    func send(_ object: [String: Any]) {
        let s = json(object)
        s.withCString { callback(context, $0) }
    }

    // The first voiced frame in a word; its own start when none is (a word too soft for the bar).
    func voicedStart(_ t0: Double, _ t1: Double) -> Double {
        lock.lock(); defer { lock.unlock() }
        guard !rms.isEmpty else { return t0 }
        let bar = voicedBar()
        // A first word after a silence longer than what is kept starts before all of it.
        var f = max(0, Int(clock.sound(t0) / 10) - rmsFrom)
        let end = min(Int(clock.sound(t1) / 10) - rmsFrom, rms.count - 1)
        while f < end && rms[f] < bar { f += 1 }
        guard f < end || (rms.indices.contains(f) && rms[f] >= bar) else { return t0 }
        return clock.clock(Double(f + rmsFrom) * 10)
    }

    // The end of the last voiced frame in a word; its own end when none is (a word too soft for the bar).
    func voicedEnd(_ t0: Double, _ t1: Double) -> Double {
        lock.lock(); defer { lock.unlock() }
        guard !rms.isEmpty else { return t1 }
        let bar = voicedBar()
        let start = Int(clock.sound(t0) / 10) - rmsFrom
        var f = min(Int(clock.sound(t1) / 10) - rmsFrom, rms.count - 1)
        guard start >= 0 else { return t1 }
        while f > start && rms[f] < bar { f -= 1 }
        return f > start ? min(t1, clock.clock(Double(f + 1 + rmsFrom) * 10, end: true)) : t1
    }

    // Louder than this is voiced: four times the quiet of the last minute. Called with the lock held.
    private func voicedBar() -> Float {
        let heard = rms.sorted()
        guard !heard.isEmpty else { return lastBar ?? 0.01 }
        let bar = max(heard[heard.count / 10] * 4, 0.01)
        if heard.count < 100 { return lastBar ?? bar }
        lastBar = bar
        return bar
    }

    // The sound fed so far, ms on the start's clock. Called with the lock held.
    private func fedMs() -> Double { clock.clock(soundMs(), end: true) }

    // How much sound was fed, ms. Called with the lock held.
    private func soundMs() -> Double {
        Double(rmsFrom + rms.count) * 10 + Double(carry.count) * 1000 / (format?.sampleRate ?? 16_000)
    }

    // Open the mic, or close it once no word is being said. A file is read on, unheard while closed.
    func listen(_ on: Bool) {
        let asked: Double? = lock.withLock {
            if on {
                closeAsked = nil
                listening = true
                return nil
            }
            guard listening, closeAsked == nil else { return nil }
            // It never opened: the transcribers are not there yet.
            if !micReady && !fromFile {
                listening = false
                return nil
            }
            closeAsked = fromFile ? fileMs : clockMs() - startedAt
            return closeAsked
        }
        syncMic()
        guard let asked else { return }
        // No sound comes (the device is gone): it closes all the same.
        micQueue.asyncAfter(deadline: .now() + .milliseconds(Int(SpeechCuts.wait) + 500)) { [weak self] in
            guard let self else { return }
            let closedAt: Double? = lock.withLock {
                guard self.closeAsked == asked else { return nil }
                self.closeAsked = nil
                self.listening = false
                self.resuming = true
                return self.fedMs()
            }
            guard let closedAt else { return }
            send(["kind": "mic", "open": false, "at": closedAt])
            syncMic()
        }
    }

    // The mic as it is wanted now.
    private func syncMic() {
        micQueue.async { [self] in
            let (want, open) = lock.withLock { (listening && micReady && !ending && !fromFile, engine != nil) }
            if want && !open {
                do { try startMic() } catch { send(["kind": "error", "message": error.localizedDescription]) }
            } else if !want && open { closeMic() }
        }
    }

    // The sound that comes now was heard at `at`: it begins a stretch when the mic was closed before it.
    // False: nobody listens.
    private func begins(at: Double) -> (heard: Bool, first: Bool) {
        let first: Bool? = lock.withLock {
            guard listening else { return nil }
            guard resuming else { return false }
            resuming = false
            clock.resume(sound: soundMs(), clock: at)
            return true
        }
        if first == true { send(["kind": "mic", "open": true, "at": at]) }
        return (first != nil, first ?? false)
    }

    // Feeds one buffer already in the analyzer's format (16 kHz Int16 mono here).
    func feed(_ buffer: AVAudioPCMBuffer) {
        var made: [(asked: Double, t: Double, sample: Int)] = []
        var closedAt: Double?
        if let data = buffer.int16ChannelData {
            let n = Int(buffer.frameLength)
            let hop = Int(buffer.format.sampleRate / 100)
            lock.lock()
            let bar = voicedBar()
            let carried = carry.count
            carry.append(contentsOf: UnsafeBufferPointer(start: data[0], count: n))
            var i = 0
            while carry.count - i >= hop {
                var e: Float = 0
                for k in 0..<hop { let v = Float(carry[i + k]) / 32768; e += v * v }
                let at = clock.clock(Double(rmsFrom + rms.count) * 10)
                rms.append((e / Float(hop)).squareRoot())
                i += hop
                if let asked = cuts.frame(end: at + 10, quiet: rms[rms.count - 1] < bar) {
                    made.append((asked, at + 10, min(max(i - carried, 0), n)))
                }
            }
            carry.removeFirst(i)
            let before = fedSamples
            fedSamples += n
            let due = rmsFrom + rms.count - levelAt >= 10
            let level = rms.suffix(10).max() ?? 0
            if due { levelAt = rmsFrom + rms.count }
            let heardTo = clock.clock(Double(rmsFrom + rms.count) * 10, end: true)
            if let asked = closeAsked, heardTo >= asked, cuts.isQuiet || heardTo > asked + SpeechCuts.wait {
                closeAsked = nil
                listening = false
                resuming = true
                closedAt = heardTo
            }
            // Let go in runs, so a feed does not move the whole array each time.
            if rms.count > keptFrames + 1000 {
                rmsFrom += rms.count - keptFrames
                rms.removeFirst(rms.count - keptFrames)
            }
            lock.unlock()
            if due { send(["kind": "level", "rms": Double(level), "t": heardTo]) }
            var from = 0
            for cut in made {
                hear(buffer, from, cut.sample)
                from = cut.sample
                turn(cut.asked, at: Double(before + cut.sample) * 1000 / buffer.format.sampleRate, t: cut.t)
            }
            hear(buffer, from, n)
            if let closedAt {
                // What was said ends here, and is no part of the sentence the next sound begins.
                turn(nil, at: Double(before + n) * 1000 / buffer.format.sampleRate, t: closedAt)
                send(["kind": "mic", "open": false, "at": closedAt])
                syncMic()
            }
            return
        }
        lock.withLock { ear }?.input.yield(AnalyzerInput(buffer: buffer))
    }

    // Samples `from` to `to` of the buffer, to the ear.
    private func hear(_ buffer: AVAudioPCMBuffer, _ from: Int, _ to: Int) {
        guard to > from, let ear = lock.withLock({ self.ear }) else { return }
        if from == 0 && to == Int(buffer.frameLength) {
            ear.input.yield(AnalyzerInput(buffer: buffer))
            return
        }
        guard let data = buffer.int16ChannelData, let part = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: AVAudioFrameCount(to - from)), let out = part.int16ChannelData else { return }
        part.frameLength = AVAudioFrameCount(to - from)
        memcpy(out[0], data[0] + from, (to - from) * MemoryLayout<Int16>.size)
        ear.input.yield(AnalyzerInput(buffer: part))
    }

    // The sound is cut at `at` (ms of the sound fed), `t` on the session's clock: the ear so far ends, the next hears on.
    // `asked` nil: the mic closed, and nobody waits to be told.
    private func turn(_ asked: Double?, at: Double, t: Double) {
        guard let (old, new) = lock.withLock({ () -> (SpeechEar, SpeechEar)? in
            guard !ending, let old = ear, let new = nextEar else { return nil }
            new.from = at
            ear = new
            nextEar = nil
            return (old, new)
        }) else { return }
        if let asked { send(["kind": "cut", "at": asked, "t": t]) }
        end(old, asked: asked)
        listen(new, after: old)
        prepareNext()
    }

    // An ear for the next cut, loaded before it is needed; a cut that comes sooner takes it as it is, and its sound waits in it.
    private func prepareNext() {
        guard let kind, let format else { return }
        let new = SpeechEar(kind)
        let kept = lock.withLock { () -> Bool in
            if !ending { nextEar = new }
            return !ending
        }
        guard kept else { return }
        new.warm(format)
        Task { [self] in
            do { try await new.ready() } catch {
                // Not taken yet: the cuts go without, and the words come at a pause.
                let waiting = lock.withLock { () -> Bool in
                    guard nextEar === new else { return false }
                    nextEar = nil
                    return true
                }
                if !waiting && !over { send(["kind": "error", "message": error.localizedDescription]) }
            }
        }
    }

    // The ear's words are wanted now.
    private func end(_ ear: SpeechEar, asked: Double?) {
        Task { [self] in
            do { try await ear.finish() } catch { send(["kind": "error", "message": error.localizedDescription]) }
            await ear.over?.value
            if let asked { send(["kind": "said", "at": asked]) }
        }
    }

    // Gives out the ear's results, none before the last of the ear before it.
    private func listen(_ ear: SpeechEar, after last: SpeechEar?) {
        let before = last?.over
        let speech = Task { [self] in
            do {
                for try await r in ear.transcriber.results {
                    await before?.value
                    let got = spoken(r.text, by: ear)
                    if r.isFinal {
                        final(got.text, got.words, by: ear)
                        continue
                    }
                    let first = got.words.first?.t0 ?? -1
                    send(["kind": "volatile", "text": got.text, "start": first < 0 ? 0 : voicedStart(first, first + 3000)])
                }
            } catch { send(["kind": "error", "message": error.localizedDescription]) }
        }
        let named = ear.dictation.map { dictation in
            Task { [self] in
                do {
                    for try await r in dictation.results where r.isFinal {
                        let got = spoken(r.text, by: ear).words
                        let ended = r.resultsFinalizationTime.seconds * 1000
                        lock.withLock {
                            ear.heard += got
                            ear.heardThrough = max(ear.heardThrough, ended.isFinite ? clock.clock(ended + ear.from, end: true) : 0, got.last?.t1 ?? 0)
                        }
                        revise(ear)
                    }
                } catch {}
                // Done or failed: the finals left are revised with what it heard.
                lock.withLock { ear.heardAll = true }
                revise(ear)
            }
        }
        ear.over = Task { [self] in
            await before?.value
            await speech.value
            await named?.value
            revise(ear)
        }
    }

    func start(wavPath: String?, pace: Double) async {
        do {
            let locale = await SpeechModel.language()
            // The names' ear hears the same sound.
            let near = names.isEmpty ? nil : await DictationTranscriber.supportedLocale(equivalentTo: locale)
            var came = false
            let kind = try await SpeechModel.ready(for: SpeechEar.Kind(locale: locale, near: near, names: names), over: { over }) { step in
                came = true
                if !over { send(["kind": "model", "ready": false, "offline": step == .offline]) }
            }
            // Stopped or dropped while it came.
            guard !over else { return }
            if came { send(["kind": "model", "ready": true]) }
            let first = SpeechEar(kind)
            guard let best = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: await first.analyzer.modules) else {
                send(["kind": "error", "message": "Speech is not available on this Mac."]); return
            }
            format = best
            self.kind = kind
            first.warm(best)
            lock.withLock { ear = first }
            listen(first, after: nil)
            // The sound waits in the ear until it is loaded: the first words are not lost to that.
            if let wavPath { try startFile(wavPath, pace: pace) } else {
                lock.withLock { micReady = true }
                syncMic()
            }
            try await first.ready()
            prepareNext()
        } catch {
            if !over { send(["kind": "error", "message": error.localizedDescription]) }
        }
    }

    private func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard let format, let converter else { return nil }
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate) + 32
        guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
        var fed = false
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if fed { status.pointee = .noDataNow; return nil }
            fed = true
            status.pointee = .haveData
            return buffer
        }
        return error == nil ? out : nil
    }

    private func startMic() throws {
        guard !lock.withLock({ ending }) else { return }
        let engine = AVAudioEngine()
        // The input device changed (headphones, a dock): this engine has stopped. Open the new one.
        deviceChanged = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
            // Off the engine's own queue: it may not be let go on it.
            Task { self?.reopenMic() }
        }
        try openMic(engine, on: lock.withLock { mic })
        // Stopped while it opened (a stop comes any time from the start on): it does not stay on.
        lock.withLock { self.engine = engine }
        if lock.withLock({ ending }) { closeMic() }
    }

    // Another mic from now on; "": the default.
    func use(_ id: String) {
        guard lock.withLock({ let other = mic != id; mic = id; return other }) else { return }
        reopenMic()
    }

    private func reopenMic() {
        micQueue.async { [self] in
            // Closed since: the next hold opens the new device.
            guard lock.withLock({ !ending && engine != nil }) else { return }
            closeMic()
            do { try startMic() } catch {
                // A picked mic that is gone says so itself; no other is opened in its place.
                let gone = error is MicGone ? error.localizedDescription : "The microphone went away. Close this and open it again."
                send(["kind": "error", "message": gone])
            }
        }
    }

    private func closeMic() {
        if let deviceChanged { NotificationCenter.default.removeObserver(deviceChanged) }
        deviceChanged = nil
        let engine = lock.withLock { let e = self.engine; self.engine = nil; return e }
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
    }

    // Silence for the time no audio came, so the words after it keep their times.
    private func fillGap(to bufferStart: Double) {
        guard let format else { return }
        let gap: Double = lock.withLock {
            let gap = bufferStart - fedMs()
            if gap > gapFilled { clock.resume(sound: soundMs(), clock: fedMs() + gap - gapFilled) }
            return min(gap, gapFilled)
        }
        guard gap > gapFrom else { return }
        var left = Int(gap * format.sampleRate / 1000)
        while left > 0 {
            let n = min(left, Int(format.sampleRate))
            guard let quiet = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(n)), let data = quiet.int16ChannelData else { return }
            quiet.frameLength = AVAudioFrameCount(n)
            memset(data[0], 0, n * MemoryLayout<Int16>.size)
            feed(quiet)
            left -= n
        }
    }

    private func openMic(_ engine: AVAudioEngine, on id: String) throws {
        let mic = SpeechMics.find(id)
        // Before the engine touches any device.
        guard id.isEmpty || mic != nil else { throw MicGone() }
        let node = engine.inputNode
        // This engine's own device: the system's choice stays as it is.
        if !id.isEmpty, let mic { try node.auAudioUnit.setDeviceID(mic.device) }
        let micFormat = node.outputFormat(forBus: 0)
        guard let format, micFormat.sampleRate > 0 else { throw NSError(domain: "MagerieSpeech", code: 1, userInfo: [NSLocalizedDescriptionKey: "No microphone."]) }
        converter = AVAudioConverter(from: micFormat, to: format)
        node.installTap(onBus: 0, bufferSize: 1600, format: micFormat) { [self] buffer, when in
            // The buffer's own time, so its first sample is placed on the start's clock.
            let at = AVAudioTime.seconds(forHostTime: when.hostTime)
            let now = AVAudioTime.seconds(forHostTime: mach_absolute_time())
            let bufferStart = max(0, clockMs() - startedAt - (now - at) * 1000)
            let (heard, first) = begins(at: bufferStart)
            guard heard else { return }
            if !first { fillGap(to: bufferStart) }
            if let out = convert(buffer) { feed(out) }
        }
        engine.prepare()
        try engine.start()
        if let mic { send(["kind": "using", "id": mic.id, "name": mic.name]) }
    }

    private func startFile(_ path: String, pace: Double) throws {
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: path))
        guard let all = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)) else { return }
        try file.read(into: all)
        converter = AVAudioConverter(from: file.processingFormat, to: format!)
        let rate = file.processingFormat.sampleRate
        fileTask = Task { [self] in
            let step = Int(rate / 10)
            var at = 0
            let total = Int(all.frameLength)
            let wall0 = Date()
            // At a real pace the file goes on as a quiet room does, until the stop: a key let go after its end is still cut at.
            while (at < total || (pace > 0 && !over)) && !Task.isCancelled {
                let n = pace > 0 ? step : min(step, total - at)
                let said = min(n, max(0, total - at))
                guard let piece = AVAudioPCMBuffer(pcmFormat: all.format, frameCapacity: AVAudioFrameCount(n)) else { break }
                piece.frameLength = AVAudioFrameCount(n)
                for c in 0..<Int(all.format.channelCount) {
                    let to = piece.floatChannelData![c]
                    if said > 0 { memcpy(to, all.floatChannelData![c] + at, said * MemoryLayout<Float>.size) }
                    memset(to + said, 0, (n - said) * MemoryLayout<Float>.size)
                }
                let from = Double(at) * 1000 / rate
                lock.withLock { fileMs = from }
                if begins(at: from).heard, let out = convert(piece) { feed(out) }
                at += n
                if pace > 0 {
                    let wait = Double(at) / rate / pace - Date().timeIntervalSince(wall0)
                    if wait > 0 { try? await Task.sleep(nanoseconds: UInt64(wait * 1e9)) }
                }
            }
        }
    }

    func stop() async {
        lock.withLock { ending = true }
        if let fileTask { await fileTask.value }
        micQueue.sync { closeMic() }
        let (ear, next) = lock.withLock { (self.ear, nextEar) }
        do { try await ear?.finish() } catch { send(["kind": "error", "message": error.localizedDescription]) }
        await ear?.over?.value
        send(["kind": "done"])
        await next?.cancel()
    }

    func cancel() async {
        lock.withLock { ending = true }
        fileTask?.cancel()
        micQueue.sync { closeMic() }
        let ears = lock.withLock { [ear, nextEar] }
        for ear in ears { await ear?.cancel() }
    }
}

private struct MicGone: LocalizedError {
    var errorDescription: String? { "The mic you picked is not connected. Pick another mic." }
}

private nonisolated(unsafe) var current: AnyObject?

private func copyString(_ s: String) -> UnsafeMutablePointer<CChar>? { strdup(s) }

// "" when Voice Notes can run here, else why not, for the person. Free with mg_speech_free.
@_cdecl("mg_speech_availability")
public func mg_speech_availability() -> UnsafeMutablePointer<CChar>? {
    guard #available(macOS 26.0, *) else { return copyString("Voice Notes needs macOS 26 or later.") }
    if !SpeechTranscriber.isAvailable { return copyString("Speech is not available on this Mac.") }
    return copyString("")
}

// "granted", "denied" or "undetermined": the mic's permission for this app, without asking.
@_cdecl("mg_speech_mic_permission")
public func mg_speech_mic_permission() -> UnsafeMutablePointer<CChar>? {
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: return copyString("granted")
    case .notDetermined: return copyString("undetermined")
    default: return copyString("denied")
    }
}

// The mics connected now, a JSON list of {"id","name","isDefault","isVirtual","muted","volume"}. Opens none.
// Free with mg_speech_free.
@_cdecl("mg_speech_mics")
public func mg_speech_mics() -> UnsafeMutablePointer<CChar>? {
    let list: [[String: Any]] = SpeechMics.all().map {
        ["id": $0.id, "name": $0.name, "isDefault": $0.isDefault, "isVirtual": $0.isVirtual, "muted": $0.muted, "volume": $0.volume]
    }
    guard let data = try? JSONSerialization.data(withJSONObject: list) else { return copyString("[]") }
    return copyString(String(decoding: data, as: UTF8.self))
}

// The running session hears this mic from now on (an id of mg_speech_mics; "" for the default).
@_cdecl("mg_speech_set_mic")
public func mg_speech_set_mic(_ id: UnsafePointer<CChar>) {
    guard #available(macOS 26.0, *), let session = current as? Session else { return }
    session.use(String(cString: id))
}

@_cdecl("mg_speech_free")
public func mg_speech_free(_ p: UnsafeMutablePointer<CChar>?) { free(p) }

// Starts a session: the mic when `wavPath` is null, else the wav (fed at real-time pace when
// `realtime` is 1, for tests that time acts against it; 4: four times as fast). `names`: the person's names, one a line
// ("Magerie", "OJPlay"), or null for none. The mic asks for its permission here the
// first time. Returns 0 when a session runs already or speech is unavailable; errors after the start
// come through the callback. `listening` 0: the mic stays closed until mg_speech_listen(1).
// `mic`: the one to hear, an id of mg_speech_mics; "" for the default.
@_cdecl("mg_speech_start")
public func mg_speech_start(_ wavPath: UnsafePointer<CChar>?, _ realtime: Int32, _ names: UnsafePointer<CChar>?, _ listening: Int32, _ mic: UnsafePointer<CChar>, _ callback: MGSpeechCallback, _ context: UnsafeMutableRawPointer?) -> Int32 {
    guard #available(macOS 26.0, *), current == nil else { return 0 }
    let list = names.map { String(cString: $0) }?.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty } ?? []
    let session = Session(callback: callback, context: context, names: list, listening: listening != 0, mic: String(cString: mic))
    let path = wavPath.map { String(cString: $0) }
    session.fromFile = path != nil
    current = session
    Task {
        if path == nil {
            let granted = await AVCaptureDevice.requestAccess(for: .audio)
            if !granted {
                session.send(["kind": "error", "message": "Magerie cannot hear the microphone. Turn it on in System Settings, Privacy and Security, Microphone."])
                session.send(["kind": "done"])
                // Over: the next Record may start.
                await MainActor.run { if current === session { current = nil } }
                return
            }
        }
        // Stopped or dropped while the person was asked for the mic.
        guard !session.over else { return }
        await session.start(wavPath: path, pace: Double(realtime))
    }
    return 1
}

// Stops: the audio ends here, the last words become final, then {"kind":"done"}.
@_cdecl("mg_speech_stop")
public func mg_speech_stop() {
    guard #available(macOS 26.0, *), let session = current as? Session else { return }
    current = nil
    Task { await session.stop() }
}

// Cuts the sound in two by `at` (ms on the session's clock), so the words before it come at once and not at the
// speaker's next pause: with `before` 1 just there, before what is said next, or not at all when speech runs
// through it; with 0 where the word being said ends. A cut result says where, a said result when they have come.
@_cdecl("mg_speech_cut")
public func mg_speech_cut(_ at: Double, _ before: Int32) {
    guard #available(macOS 26.0, *), let session = current as? Session else { return }
    session.cut(at: at, before: before != 0)
}

// Opens the running session's mic (1), or closes it at the first quiet moment, 1.5 s from now at most (0). The
// session goes on, its clock too; a mic result says when the first sound came, or the last.
@_cdecl("mg_speech_listen")
public func mg_speech_listen(_ on: Int32) {
    guard #available(macOS 26.0, *), let session = current as? Session else { return }
    session.listen(on != 0)
}

// Drops the session at once: no more results.
@_cdecl("mg_speech_cancel")
public func mg_speech_cancel() {
    guard #available(macOS 26.0, *), let session = current as? Session else { return }
    current = nil
    Task { await session.cancel() }
}
