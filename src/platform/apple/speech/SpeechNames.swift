// SpeechNames.swift: the person's names into the transcript (docs/design/voice-notes.md section 6.3).
//
// Apple's SpeechTranscriber hears ordinary speech best but takes no word list (its AnalysisContext's
// contextual strings change nothing, measured): "Magerie" comes out "major", "magiri" or
// "magi reboard". The DictationTranscriber, run on the same audio, takes the list and hears the names,
// but hears ordinary words worse ("make this one brighter" came out "make this bright brighter"). So the
// words are SpeechTranscriber's, and a listed name replaces them only where the dictation heard that
// name at that time and the words there sound like it. A real "major" stays: there the dictation heard
// no listed name. The dictation misses a name too ("Magerie" with its first syllable stressed), so a
// word that is no word at all ("Madgerie") becomes the name it sounds like without it.
import Foundation
import NaturalLanguage

struct SpokenWord: Equatable {
    var w: String
    var t0: Double
    var t1: Double
}

enum SpeechNames {
    /// The letters and digits of `s`, lowercased: how a name and the words heard are compared.
    static func letters(_ s: String) -> String {
        String(s.lowercased().filter { $0.isLetter || $0.isNumber })
    }

    /// The consonants as they sound: a soft g is a j (dg too), c a k or an s, ph an f; vowels, h, w and y
    /// dropped after the first letter. "major", "magiri" and "Magerie" are all "mjr".
    static func sound(_ s: String) -> String {
        let a = Array(letters(s))
        var out: [Character] = []
        var i = 0
        while i < a.count {
            let c = a[i]
            let next: Character? = i + 1 < a.count ? a[i + 1] : nil
            var k: Character? = c
            switch c {
            case "a", "e", "i", "o", "u", "y", "h", "w": k = i == 0 ? c : nil
            case "d" where next == "g" && i + 2 < a.count && "eiy".contains(a[i + 2]): k = "j"; i += 1
            case "g": k = next == "e" || next == "i" || next == "y" ? "j" : "g"
            case "c": k = next == "e" || next == "i" || next == "y" ? "s" : "k"
            case "q": k = "k"
            case "z": k = "s"
            case "p" where next == "h": k = "f"; i += 1
            default: break
            }
            if let k, out.last != k { out.append(k) }
            i += 1
        }
        return String(out)
    }

    static func distance(_ a: String, _ b: String) -> Int {
        let x = Array(a), y = Array(b)
        if x.isEmpty { return y.count }
        if y.isEmpty { return x.count }
        var row = Array(0...y.count)
        for i in 1...x.count {
            var prev = row[0]
            row[0] = i
            for j in 1...y.count {
                let cur = row[j]
                row[j] = x[i - 1] == y[j - 1] ? prev : min(prev, row[j], row[j - 1]) + 1
                prev = cur
            }
        }
        return row[y.count]
    }

    /// 0 to 1: how alike `a` and `b` are, by their letters or by their sound, whichever is closer.
    static func likeness(_ a: String, _ b: String) -> Double {
        func ratio(_ p: String, _ q: String) -> Double {
            let n = max(p.count, q.count)
            return n == 0 ? 0 : 1 - Double(distance(p, q)) / Double(n)
        }
        return max(ratio(letters(a), letters(b)), ratio(sound(a), sound(b)))
    }

    /// A name as the words it is, over [t0, t1]: "Red Kite" is two, sharing the time; `tail`
    /// (the punctuation after it) on the last.
    static func spoken(_ name: String, _ t0: Double, _ t1: Double, tail: String) -> [SpokenWord] {
        let parts = name.split(separator: " ").map(String.init)
        let step = (t1 - t0) / Double(max(parts.count, 1))
        return parts.enumerated().map { k, w in
            SpokenWord(w: k == parts.count - 1 ? w + tail : w, t0: t0 + step * Double(k), t1: k == parts.count - 1 ? t1 : t0 + step * Double(k + 1))
        }
    }

    /// A name spelt like an ordinary word: one word, no capital or digit past its first letter.
    static func plain(_ name: String) -> Bool {
        !name.contains(" ") && !name.dropFirst().contains { $0.isUppercase || $0.isNumber }
    }

    /// How alike the words replaced must be to the words put in.
    static let alike = 0.6

    /// The speech words with each listed name the dictation heard put in. `names` as the person wrote
    /// them ("OJPlay", "Red Kite"); `heard` the dictation's words, on the same clock.
    /// `known`: whether a word is one of the language's own.
    static func merge(_ speech: [SpokenWord], heard: [SpokenWord], names: [String], known: (String) -> Bool) -> [SpokenWord] {
        let keys = Dictionary(names.map { (letters($0), $0) }, uniquingKeysWith: { a, _ in a })
        let said = heard.filter { !letters($0.w).isEmpty }
        var out = speech
        var i = 0
        while i < said.count {
            // A name the dictation heard: up to three of its words, joined ("Red" "Kite").
            var found: (name: String, from: Int, to: Int)?
            for n in stride(from: min(3, said.count - i), through: 1, by: -1) {
                let key = said[i..<(i + n)].map { letters($0.w) }.joined()
                if let name = keys[key] { found = (name, i, i + n - 1); break }
            }
            guard let hit = found else { i += 1; continue }
            i = hit.to + 1
            let a = said[hit.from].t0, b = said[hit.to].t1
            let over = out.indices.filter { out[$0].t0 < b && out[$0].t1 > a }
            guard let lo = over.first, let hi = over.last else { continue }
            if out[lo...hi].contains(where: { letters($0.w) == letters(hit.name) }) { continue }
            // The run of speech words the name replaces: the one most like what the dictation heard
            // over the same time, the shorter on a tie.
            var best: (p: Int, q: Int, words: [SpokenWord], score: Double)?
            for p in lo...hi {
                for q in p...hi {
                    let s0 = out[p].t0, s1 = out[q].t1
                    // A word the dictation heard, mostly inside the run: a word half outside it is its
                    // neighbour's, which stays as the speech heard it. So is one that is the very word
                    // beside the run, timed a little early or late: "Magerie board" is one board.
                    let before = p > 0 ? letters(out[p - 1].w) : "", after = q + 1 < out.count ? letters(out[q + 1].w) : ""
                    let inside = said.indices.filter {
                        if $0 >= hit.from && $0 <= hit.to { return true }
                        let w = said[$0], len = max(w.t1 - w.t0, 1)
                        if letters(w.w) == ($0 < hit.from ? before : after) { return false }
                        return (min(w.t1, s1) - max(w.t0, s0)) / len >= 0.6
                    }
                    guard inside.contains(hit.from), inside.contains(hit.to) else { continue }
                    var put: [SpokenWord] = []
                    for k in inside where k < hit.from || k > hit.to { put.append(said[k]) }
                    put += spoken(hit.name, a, b, tail: "")
                    put.sort { $0.t0 < $1.t0 }
                    let score = likeness(out[p...q].map(\.w).joined(), put.map(\.w).joined())
                    if score < alike { continue }
                    if best == nil || score > best!.score + 1e-9 || (abs(score - best!.score) <= 1e-9 && q - p < best!.q - best!.p) {
                        best = (p, q, put, score)
                    }
                }
            }
            guard var run = best else { continue }
            // The two transcribers time a word a little differently: what is put in stays within the
            // time of the words it replaces, so no word starts before the one ahead of it.
            let from = out[run.p].t0, to = max(out[run.q].t1, from)
            for k in run.words.indices {
                run.words[k].t0 = min(max(run.words[k].t0, from), to)
                run.words[k].t1 = min(max(run.words[k].t1, from), to)
            }
            // The speech's own punctuation and capital stay: "OJ Play." becomes "OJPlay.".
            let last = out[run.q].w
            let tail = String(last.reversed().prefix { !$0.isLetter && !$0.isNumber }.reversed())
            if !tail.isEmpty { run.words[run.words.count - 1].w += tail }
            if let first = out[run.p].w.first, first.isUppercase, let c = run.words[0].w.first, c.isLowercase {
                run.words[0].w = c.uppercased() + run.words[0].w.dropFirst()
            }
            out.replaceSubrange(run.p...run.q, with: run.words)
        }
        return sounded(spelled(out, keys: keys), names: names, known: known)
    }

    /// How alike the letters of a word that is no word must be to a name: one it sounds like, and one
    /// only a hard g keeps it from ("magrie", a letter off "Magerie").
    static let near = 0.7, nearest = 0.83

    /// A word that is no word of the language and spelt nearly like a listed one-word name becomes the
    /// name, spelt nearer when only the g sounds different: "Madgerie" is "Magerie". One with a sound more
    /// or less stays: people's names are not in the list either ("Margery"). A real word stays, however close:
    /// "major", and "amber" beside "Ember".
    static func sounded(_ words: [SpokenWord], names: [String], known: (String) -> Bool) -> [SpokenWord] {
        // One last sound, many spellings: "Madgery", "Madgerie", "Madgeri".
        func spelt(_ s: String) -> String {
            let l = letters(s)
            for end in ["ie", "ee", "ey", "y"] where l.hasSuffix(end) { return l.dropLast(end.count) + "i" }
            return l
        }
        func anyG(_ sound: String) -> String { sound.replacingOccurrences(of: "g", with: "j") }
        let single = names.filter { !$0.contains(" ") }.map { (name: $0, letters: spelt($0), sound: sound($0)) }
        return words.map { word in
            let said = spelt(word.w), heard = sound(word.w)
            if single.contains(where: { word.w.contains($0.name) }) { return word }
            func like(_ name: String) -> Double { 1 - Double(distance(said, name)) / Double(max(said.count, name.count, 1)) }
            guard let best = single.filter({ anyG($0.sound) == anyG(heard) && like($0.letters) >= ($0.sound == heard ? near : nearest) }).max(by: { like($0.letters) < like($1.letters) }),
                  !known(word.w.lowercased().trimmingCharacters(in: .punctuationCharacters)) else { return word }
            let head = String(word.w.prefix { !$0.isLetter && !$0.isNumber })
            let tail = String(word.w.reversed().prefix { !$0.isLetter && !$0.isNumber }.reversed())
            return SpokenWord(w: head + best.name + tail, t0: word.t0, t1: word.t1)
        }
    }

    /// The words of `locale`'s language, by Apple's own list; all of them where there is none, so
    /// nothing is taken for a name there.
    static func vocabulary(_ locale: Locale) -> (String) -> Bool {
        guard let code = locale.language.languageCode?.identifier, let list = NLEmbedding.wordEmbedding(for: NLLanguage(rawValue: code)) else { return { _ in true } }
        return { list.contains($0) }
    }

    /// Words that spell a listed name between them become it: "OJ Play." is "OJPlay.", "Tiny Harbor"
    /// "TinyHarbor", "red kite" "Red Kite". Safe with no dictation: the letters are the name's.
    /// One word becomes a plain name ("Ember") only through the dictation: "the ember" stays.
    static func spelled(_ words: [SpokenWord], keys: [String: String]) -> [SpokenWord] {
        var out = words
        var i = 0
        while i < out.count {
            var put = 1
            for n in stride(from: min(3, out.count - i), through: 1, by: -1) {
                let run = out[i..<(i + n)]
                guard let name = keys[run.map { letters($0.w) }.joined()] else { continue }
                if n == 1 && plain(name) { continue }
                let bare = run.map { String($0.w.filter { $0.isLetter || $0.isNumber || $0 == " " }) }.joined(separator: " ")
                if bare == name { break }
                let last = out[i + n - 1].w
                let tail = String(last.reversed().prefix { !$0.isLetter && !$0.isNumber }.reversed())
                let named = spoken(name, run.first!.t0, run.last!.t1, tail: tail)
                out.replaceSubrange(i..<(i + n), with: named)
                put = named.count
                break
            }
            i += put
        }
        return out
    }
}
