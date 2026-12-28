// SpeechCut.swift: where the sound is cut in two for the talk key (docs/design/voice-notes.md section 10.2n).
// The transcriber ends a sentence by itself only about 1.2 s into a pause, and inside one its word times are
// off by up to 0.7 s (measured), too rough to say on which side of the key a word lies. So the sound is cut
// by the key and each part has transcribers of its own (SpeechEar.swift).
//
// Never into a word: only where the sound has been quiet for `quietFor`, but for a key let go in the middle
// of speech that runs on past `wait`. The Session calls it with its lock held. Times are ms.

struct SpeechCuts {
    /// Quiet this long is no stop inside a word, ms.
    static let quietFor = 80.0
    /// The key went down as the word before it ended: its quiet may start this much later, ms.
    static let late = 120.0
    /// A word that is still being said at the key's up is waited for this long, ms.
    static let wait = 1500.0

    private var asked: [(at: Double, before: Bool)] = []
    private var quiet = 0.0

    /// No word is being said.
    var isQuiet: Bool { quiet >= Self.quietFor }

    mutating func ask(_ at: Double, before: Bool) { asked.append((at, before)) }

    /// One 10 ms frame, over at `end` on the session's clock. Not nil: cut after it, for the ask of that time.
    mutating func frame(end: Double, quiet isQuiet: Bool) -> Double? {
        quiet = isQuiet ? quiet + 10 : 0
        while let next = asked.first, end >= next.at {
            if asked.count > 1 && end >= asked[1].at {
                asked.removeFirst()
                continue
            }
            if quiet >= Self.quietFor && (!next.before || end - quiet < next.at + Self.late) {
                asked.removeFirst()
                return next.at
            }
            guard end > next.at + (next.before ? Self.late + Self.quietFor : Self.wait) else { return nil }
            asked.removeFirst()
            // Its words are waited for: they come, whoever else is talking.
            if !next.before { return next.at }
        }
        return nil
    }
}
