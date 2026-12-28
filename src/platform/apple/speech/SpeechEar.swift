// SpeechEar.swift: the transcribers of one part of the sound: the SpeechTranscriber and, given names, the
// DictationTranscriber that hears them (SpeechNames.swift). The talk key cuts the sound (SpeechCut.swift), and
// each part has an ear of its own, ended where the part ends: that brings its last words, named, in about
// 0.1 s, not at the speaker's next pause. One ear cannot do it for the whole talk: after a finalize in the
// middle it misses the next words, and silence put in after a sentence closes it only most of the time (both
// measured). The next ear is made before it is needed, so its first word waits for nothing.
import AVFoundation
import Speech

@available(macOS 26.0, *)
final class SpeechEar: @unchecked Sendable {
    let analyzer: SpeechAnalyzer
    let transcriber: SpeechTranscriber
    let dictation: DictationTranscriber?
    let input: AsyncStream<AnalyzerInput>.Continuation
    private let sound: AsyncStream<AnalyzerInput>
    private let names: [String]
    /// The analyzer runs, or could not start: then this ear is no good.
    private var starting: Task<Void, Error>?

    // The Session's, under its lock.
    /// Where its part starts, ms of the sound fed.
    var from: Double = 0
    /// The dictation's final words, and up to where it is final, ms.
    var heard: [SpokenWord] = []
    var heardThrough: Double = 0
    /// No dictation, or it is done.
    var heardAll: Bool
    /// Finals sent, the dictation not yet past them.
    var pending: [(seq: Int, text: String, words: [SpokenWord])] = []
    /// Every result of it is given out.
    var over: Task<Void, Never>?

    /// What the ears of a session are made with.
    struct Kind {
        let locale: Locale
        /// The dictation's, nil for none.
        let near: Locale?
        let names: [String]
    }

    /// The names' ear beside the speech's: the dictation takes the word list, the speech transcriber does not.
    static func transcribers(_ kind: Kind) -> (speech: SpeechTranscriber, named: DictationTranscriber?) {
        let speech = SpeechTranscriber(locale: kind.locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [.audioTimeRange])
        let named = kind.near.map { DictationTranscriber(locale: $0, contentHints: [], transcriptionOptions: [.punctuation], reportingOptions: [.frequentFinalization], attributeOptions: [.audioTimeRange]) }
        return (speech, named)
    }

    init(_ kind: Kind) {
        let (speech, named) = SpeechEar.transcribers(kind)
        let modules: [any SpeechModule] = named.map { [speech, $0] } ?? [speech]
        analyzer = SpeechAnalyzer(modules: modules, options: .init(priority: .userInitiated, modelRetention: .processLifetime))
        transcriber = speech
        dictation = named
        names = kind.names
        heardAll = named == nil
        (sound, input) = AsyncStream<AnalyzerInput>.makeStream()
    }

    /// Loads it and lets it wait for its sound; what is fed meanwhile is kept.
    func warm(_ format: AVAudioFormat) {
        starting = Task { [self] in
            if dictation != nil {
                let context = AnalysisContext()
                context.contextualStrings = [.general: names]
                try await analyzer.setContext(context)
            }
            try await analyzer.prepareToAnalyze(in: format)
            try await analyzer.start(inputSequence: sound)
        }
    }

    func ready() async throws { try await starting?.value }

    /// Its part ends with what was fed: the last words come final.
    func finish() async throws {
        input.finish()
        try await ready()
        try await analyzer.finalizeAndFinishThroughEndOfInput()
    }

    func cancel() async {
        input.finish()
        await analyzer.cancelAndFinishNow()
    }
}
