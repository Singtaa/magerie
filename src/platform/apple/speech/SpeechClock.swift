// SpeechClock.swift: the sound's place on the session's clock (docs/design/voice-train.md). The mic is open only
// while the talk key is held and a little after, and the time between is skipped, not filled with silence: the
// transcriber never works through a pause. So one stretch of sound follows another in what is heard, each with
// a start of its own on the clock.
//
// Pure; the Session calls it with its lock held. All times are ms.

struct SpeechClock {
    /// Each stretch: where it begins in the sound, and on the clock.
    private var stretches: [(sound: Double, clock: Double)] = [(0, 0)]

    /// What comes next, `sound` into it all, was heard at `clock`.
    mutating func resume(sound: Double, clock: Double) {
        // Never back: a word may not come before the one it follows.
        let start = max(clock, self.clock(sound, end: true))
        if stretches[stretches.count - 1].sound == sound { stretches.removeLast() }
        stretches.append((sound, start))
    }

    /// The clock's time for a place in the sound. At an edge: the later stretch's, or for something's `end`
    /// the earlier one's.
    func clock(_ sound: Double, end: Bool = false) -> Double {
        let s = stretches.last { end ? $0.sound < sound : $0.sound <= sound } ?? stretches.first ?? (0, 0)
        return s.clock + sound - s.sound
    }

    /// The other way round; a time nothing was heard at is the end of the sound before it.
    func sound(_ clock: Double) -> Double {
        guard let i = stretches.lastIndex(where: { $0.clock <= clock }) else { return stretches.first?.sound ?? 0 }
        let at = stretches[i].sound + clock - stretches[i].clock
        return i + 1 < stretches.count ? min(at, stretches[i + 1].sound) : at
    }

    /// A word's start and end on the clock. The transcriber begins a first word where the silence before it
    /// began, which may be the stretch before: a word is in one stretch, the one it ends in.
    func word(_ from: Double, _ to: Double) -> (from: Double, to: Double) {
        let s = stretches.last { $0.sound < to }?.sound ?? 0
        return (clock(max(from, s)), clock(to, end: true))
    }
}
