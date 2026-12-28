// Voice Notes hears the person's names (docs/design/voice-notes.md section
// 6.3): a project's name is no word the transcriber knows, so it writes the
// ordinary word nearest in sound ("major" for Magerie), and the agent reads
// that. The Mac's speech transcriber takes no word list, so a second one that
// does runs on the same audio, and a listed name it heard replaces the words
// heard there. The clip says "Can you make Magerie open faster? The Magerie
// board looks wrong. Put it in O J Play." (a made voice): with no names it
// comes out "Madgeri", "Maggiri" and "OJ Play."; with them, as written.

import { describe, describeIf, test, expect, afterEach, settle, repoPath } from "./framework"
import { voiceNames, voiceNotesRun } from "../src/voice"
import { _setVoiceWordsFileForTests } from "../src/voice/testing"

/** The room's noise, at its peak. */
const NOISE = 0.05
const NAMES_WAV = repoPath("js/tests/fixtures/voice/magerie-names.wav")
const FIRST_SYLLABLE_WAV = repoPath("js/tests/fixtures/voice/magerie-first-syllable.wav")

/** The finals of one engine session over `wav`, fed as fast as it reads. */
async function transcribe(names: string[], wavPath = NAMES_WAV): Promise<{ text: string; words: { w: string; t0: number; t1: number }[]; revised: number }> {
    const finals: { seq: number; text: string; words: { w: string; t0: number; t1: number }[] }[] = []
    let revised = 0
    let heard = false
    let done = false
    let error = ""
    const ok = magerie.voice.start({ wavPath, realtime: false, names }, (json) => {
        const r = JSON.parse(json) as { kind: string; seq?: number; text?: string; words?: { w: string; t0: number; t1: number }[]; message?: string }
        if (r.kind === "volatile" || r.kind === "final") heard = true
        if (r.kind === "final") finals.push({ seq: r.seq ?? -1, text: r.text ?? "", words: r.words ?? [] })
        // A revise is that final again, the names put in.
        if (r.kind === "revise") {
            const f = finals.find((x) => x.seq === r.seq)
            expect(f !== undefined).toBe(true)
            if (f) { f.text = r.text ?? ""; f.words = r.words ?? [] }
            revised++
        }
        if (r.kind === "error") error = r.message ?? "error"
        if (r.kind === "done") done = true
    })
    expect(ok).toBe(true)
    // Fed faster than real time, the file is in once words come; Stop then makes the rest final
    // (the names' transcriber finalizes only at a pause or a stop).
    await settle("words heard", () => heard || error !== "", { budgetMs: 15000 })
    await settle("the file read", () => magerie.voice.nowMs() > 1500, { budgetMs: 5000 })
    magerie.voice.stop()
    await settle("the session done", () => done, { budgetMs: 15000 })
    expect(error).toBe("")
    return { text: finals.map((f) => f.text).join(" "), words: finals.flatMap((f) => f.words), revised }
}

/** The clip in a loud room: noise so high that many of its words stay under the voice bar (four times the room). */
function inLoudRoom(): string {
    const read = magerie.fs.readFileBuffer(NAMES_WAV)
    if (!read.ok) throw new Error(read.error.message)
    const bytes = read.value.slice(0)
    const view = new DataView(bytes)
    let at = 12
    while (view.getUint32(at) !== 0x64617461) at += 8 + view.getUint32(at + 4, true)   // "data"
    let seed = 1
    for (let i = at + 8; i + 1 < bytes.byteLength; i += 2) {
        seed = (seed * 48271) % 2147483647
        const noise = (seed / 2147483647 - 0.5) * 2 * NOISE
        view.setInt16(i, Math.max(-32768, Math.min(32767, Math.round(view.getInt16(i, true) + noise * 32767))), true)
    }
    const path = magerie.fs.join(magerie.fs.tempDir, `magerie-loud-room-${Date.now()}.wav`)
    expect(magerie.fs.writeFileBuffer(path, bytes).ok).toBe(true)
    return path
}

// The Mac's engine only: Windows' takes no names yet (docs/design/voice-notes.md 15.3).
describeIf(magerie.platform === "macos" && voiceNotesRun(), "voice notes: the person's names, heard as written", () => {
    test("Magerie, Magerie board and OJPlay as written with the names; the words between kept, each timed", { timeout: 60000 }, async () => {
        const plain = await transcribe([])
        console.log(`[voice-names] no names: ${plain.text}`)
        expect(plain.text.includes("Magerie")).toBe(false)
        expect(plain.revised).toBe(0)

        const named = await transcribe(["Magerie", "OneJS", "OJPlay", "TinyHarbor"])
        console.log(`[voice-names] names: ${named.text}`)
        expect(named.text.split("Magerie").length - 1).toBe(2)
        expect(named.text).toContain("The Magerie board looks wrong.")
        expect(named.text).toContain("OJPlay.")
        expect(named.text).toContain("open faster?")
        expect(named.revised).toBeGreaterThan(0)
        // Each word still timed, in order, inside the clip (6.1 s).
        const ws = named.words
        expect(ws.length).toBeGreaterThan(12)
        for (let i = 0; i < ws.length; i++) {
            expect(ws[i].t1 >= ws[i].t0).toBe(true)
            if (i > 0) expect(ws[i].t0 >= ws[i - 1].t0).toBe(true)
        }
        expect(ws[ws.length - 1].t1).toBeLessThan(6500)
        const magerieWord = ws.find((w) => w.w === "Magerie")!
        expect(magerieWord.t0).toBeGreaterThan(300)
        expect(magerieWord.t0).toBeLessThan(1500)
    })

    test("Magerie with its first syllable stressed comes out Madgeri, which is no word: it is the name too", { timeout: 60000 }, async () => {
        const plain = await transcribe([], FIRST_SYLLABLE_WAV)
        console.log(`[voice-names] first syllable, no names: ${plain.text}`)
        expect(plain.text.includes("Magerie")).toBe(false)

        const named = await transcribe(["Magerie", "OneJS", "OJPlay"], FIRST_SYLLABLE_WAV)
        console.log(`[voice-names] first syllable, names: ${named.text}`)
        // The first one is said so fast that it comes out "Madri": too far from the name to be taken for it.
        expect(named.text).toContain("The Magerie board looks wrong.")
        for (let i = 1; i < named.words.length; i++) expect(named.words[i].t0 >= named.words[i - 1].t0).toBe(true)
    })

    test("in a loud room a word too soft for the voice bar keeps its start: it does not begin at its end", { timeout: 60000 }, async () => {
        const path = inLoudRoom()
        const { text, words } = await transcribe([], path)
        magerie.fs.delete(path)
        console.log(`[voice-names] loud room: ${words.map((w) => `${w.w} ${Math.round(w.t0)}-${Math.round(w.t1)}`).join(", ")}`)
        expect(text.toLowerCase()).toContain("board looks wrong")
        expect(words.filter((w) => w.t1 - w.t0 < 30).map((w) => w.w)).toEqual([])
    })
}, { platformGated: magerie.platform !== "macos" })

describe("voice notes: the names it is given", () => {
    afterEach(() => _setVoiceWordsFileForTests(null))

    test("Magerie's own, then the person's file, one a line: comments and blanks skipped, each once", () => {
        const file = magerie.fs.join(magerie.fs.tempDir, `voice-words-${Date.now()}.txt`)
        _setVoiceWordsFileForTests(file)
        expect(voiceNames()).toEqual(["Magerie", "OneJS", "OJPlay"])
        expect(magerie.fs.writeFile(file, "# my projects\nTinyHarbor\n\n  Ember  \nojplay\nRed Kite # a game\nmagerie\n").ok).toBe(true)
        expect(voiceNames()).toEqual(["Magerie", "OneJS", "OJPlay", "TinyHarbor", "Ember", "Red Kite"])
        magerie.fs.delete(file)
    })
})
