// The names Voice Notes should hear as written (docs/design/voice-notes.md
// section 6.3): Magerie's own, then the person's, one a line in
// ~/.magerie/voice-words.txt. Read at each Record, so a word added there
// counts from the next note. The Mac's engine hears them through a second
// transcriber that takes a word list; an engine that cannot ignores them.

/** Magerie's own names, as the app writes them. */
const BUILT_IN = ["Magerie", "OneJS", "OJPlay"]

/** The most the engine is given: Apple's word list is meant to be short. */
const MOST = 100

let fileOverride: string | null = null

/** The person's word file: one name a line, `#` starts a comment. */
function voiceWordsFile(): string {
    if (fileOverride !== null) return fileOverride
    // agentDir: ~/.magerie in every build, where agents look; a test run's own folder under --test.
    return magerie.fs.join(magerie.fs.agentDir, "voice-words.txt")
}

/** Magerie's names, then the person's, each once (by its letters), at most MOST. */
export function voiceNames(): string[] {
    const read = magerie.fs.exists(voiceWordsFile()) ? magerie.fs.readFile(voiceWordsFile()) : null
    const theirs = read?.ok ? read.value.split(/\r?\n/).map((l) => l.replace(/#.*/, "").trim()).filter((l) => l.length > 0 && l.length <= 60) : []
    const seen = new Set<string>()
    const out: string[] = []
    for (const name of [...BUILT_IN, ...theirs]) {
        const key = name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")
        if (!key || seen.has(key)) continue
        seen.add(key)
        out.push(name)
        if (out.length >= MOST) break
    }
    return out
}

/** Tests: read `path` in place of ~/.magerie/voice-words.txt; null restores it. */
export function _setVoiceWordsFileForTests(path: string | null): void {
    fileOverride = path
}
