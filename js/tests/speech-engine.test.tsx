// Voice Notes' streaming speech engine (src/core/voice/StreamingSpeechEngine.h,
// Windows'): tokens from the decoder to timed words, cuts, the mic opened and
// closed, stop, cancel, errors and the model's files. The real engine through magerie.voice, on a wav, with a
// decoder and a mic that follow a script (_fakeSpeechForTests), on both
// computers: no speech model, no sound. Opt-in, the real model on Windows:
// MAGERIE_SPEECH_CHECK=<a folder with model/ (the addon's files), and said, near
// and long .wav with their -truth.json (scripts/voice-notes-spike/make-voice.ps1)>.

import { hasNativeFS } from "../src/fs"
import { describe, describeIf, test, expect, afterEach, settle, skip, optIn, platform } from "./framework"
import { toneWav } from "./speech-addon-fixture"

type Script = NonNullable<Parameters<NonNullable<typeof magerie._fakeSpeechForTests>>[0]>
interface Word { w: string; t0: number; t1: number }
interface Result { kind: string; text?: string; start?: number; seq?: number; words?: Word[]; rms?: number; t?: number; at?: number; open?: boolean; id?: string; name?: string; message?: string }

const NATIVE = hasNativeFS() && !!magerie._fakeSpeechForTests

/** Half a second of quiet, then a voice, then quiet. */
const SPOKEN: [ms: number, loud: number][] = [[500, 0], [1500, 0.5], [2000, 0]]
/** What the decoder makes of it: each token comes 700 ms after its sound. */
const I_WANT_THIS: [string, number][] = [[" I", 1200], [" WANT", 1500], [" TH", 1810], ["IS", 1840]]

let files: string[] = []

function wavFile(parts: [number, number][], opts?: Parameters<typeof toneWav>[1]): string {
    const path = magerie.fs.join(magerie.fs.tempDir, `magerie-speech-${Date.now()}-${files.length}.wav`)
    expect(magerie.fs.writeFileBuffer(path, toneWav(parts, opts)).ok).toBe(true)
    files.push(path)
    return path
}

/** Starts a session on this script; null: on the engine the last one ran on. */
function begin(script: Script | null, options: Parameters<typeof magerie.voice.start>[0] = {}) {
    if (script) magerie._fakeSpeechForTests!({ lateMs: 700, ...script })
    const got: Result[] = []
    const ok = magerie.voice.start({ realtime: false, modelDir: "the-model", ...options }, (json) => got.push(JSON.parse(json)))
    return { ok, got, of: (kind: string) => got.filter((r) => r.kind === kind), done: () => settle("done", () => got.some((r) => r.kind === "done")) }
}

/** The whole file, then Stop. */
async function hear(script: Script, parts = SPOKEN, wav?: Parameters<typeof toneWav>[1]) {
    const run = begin(script, { wavPath: wavFile(parts, wav) })
    expect(run.ok).toBe(true)
    magerie.voice.stop()
    await run.done()
    return run
}

describeIf(NATIVE, "voice notes: the streaming speech engine", () => {
    afterEach(async () => {
        magerie.voice.cancel()
        await settle("the files are closed", () => !magerie.voice.holdsFiles())
        magerie._fakeSpeechForTests!(null)
        for (const f of files.splice(0)) magerie.fs.delete(f)
    })

    test("tokens become words: the text grows, then comes final with each word's time", async () => {
        const { got, of } = await hear({ tokens: I_WANT_THIS, pauseMs: 1200 })
        expect(of("volatile").map((r) => r.text)).toEqual(["I", "I want", "I want this"])
        expect(of("volatile")[0].start).toBe(500)
        expect(of("final")).toEqual([{
            kind: "final", seq: 0, text: "I want this.",
            words: [{ w: "I", t0: 500, t1: 800 }, { w: "want", t0: 800, t1: 1100 }, { w: "this.", t0: 1110, t1: 1440 }],
        }])
        expect(got[got.length - 1]).toEqual({ kind: "done" })
        expect(of("error")).toEqual([])
    })

    test("a word placed in the quiet before it starts where the voice does", async () => {
        const { of } = await hear({ tokens: [[" RED", 1100]], pauseMs: 1200 })
        expect(of("final")[0].words).toEqual([{ w: "Red.", t0: 500, t1: 700 }])
    })

    test("a word too soft for the bar keeps the start it was given", async () => {
        const { of } = await hear({ tokens: [[" RED", 1200], [" BLUE", 1500]], pauseMs: 1200 }, [[500, 0], [250, 0.5], [750, 0.005], [2000, 0]])
        expect(of("final")[0].words!.map((w) => [w.w, w.t0])).toEqual([["Red", 500], ["blue.", 800]])
    })

    test("silence of nothing but zeros never reaches the decoder, which would make up a word there", async () => {
        const parts: [number, number][] = [[500, 0], [500, 0.5], [3000, 0], [500, 0.5], [2500, 0]]
        const script: Script = { tokens: [[" RED", 1200], [" BLUE", 4700]], pauseMs: 1200, overZeros: " AND" }
        const { of } = await hear(script, parts)
        expect(of("final").map((r) => r.text)).toEqual(["Red.", "Blue."])
        expect(of("volatile").map((r) => r.text)).toEqual(["Red", "Blue"])
        // The meter still shows the sound as it was heard.
        expect(of("level")[0].rms).toBe(0)
        // What a software noise filter leaves, under half a 16-bit step, is as good as zero.
        const faint = await hear(script, parts.map(([ms, loud]): [number, number] => [ms, loud || 0.00001]), { float: true })
        expect(faint.of("final").map((r) => r.text)).toEqual(["Red.", "Blue."])
        // The key let go right after the word: what is added after it is no zeros either.
        const cut = await hear({ tokens: [[" RED", 1200]], pauseMs: 1200, overZeros: " AND" }, [[500, 0], [550, 0.5]])
        expect(cut.of("final").map((r) => r.text)).toEqual(["Red."])
    })

    test("a last word said very softly, with zeros after it, stays", async () => {
        const { of } = await hear({ tokens: [[" RED", 1200], [" AND", 1500]], pauseMs: 1200 }, [[500, 0], [250, 0.5], [450, 0.001], [2300, 0]])
        expect(of("final").map((r) => r.text)).toEqual(["Red and."])
    })

    test("the model's capitals become a sentence, I stays a capital", async () => {
        const { of } = await hear({
            tokens: [[" SO", 1200], [" I", 1300], ["'", 1340], ["M", 1380], [" IN", 1500], [" ", 1700], ["IT", 1740]], pauseMs: 1200,
        })
        expect(of("final")[0].text).toBe("So I'm in it.")
    })

    test("a pause ends a sentence: the next one counts on, on the same clock", async () => {
        const { of } = await hear(
            { tokens: [[" RED", 1200], [" BLUE", 4200]], pauseMs: 1200 },
            [[500, 0], [500, 0.5], [2500, 0], [500, 0.5], [1500, 0]],
        )
        expect(of("final").map((r) => [r.seq, r.text, r.words![0].t0])).toEqual([[0, "Red.", 500], [1, "Blue.", 3500]])
    })

    test("the meter: ten levels a second, each the loudest of its frames", async () => {
        const { of } = await hear({}, [[1000, 0], [1000, 0.5]])
        const levels = of("level").map((r) => r.rms!)
        expect(levels).toHaveLength(20)
        expect(Math.max(...levels.slice(0, 9))).toBeLessThan(0.001)
        for (const l of levels.slice(11)) expect(l).toBeCloseTo(0.5 / Math.SQRT2, 2)
        expect(of("level").map((r) => r.t)).toEqual(levels.map((_, i) => (i + 1) * 100))
        expect(of("final")).toEqual([])
    })

    test("a sentence's last word ends with the voice", async () => {
        const { of } = await hear({ tokens: [[" RED", 1400]], pauseMs: 1200 }, [[500, 0], [400, 0.5], [2100, 0]])
        expect(of("final")[0].words).toEqual([{ w: "Red.", t0: 700, t1: 900 }])
    })

    test("Stop: the words still in the decoder come final, then done, the files already closed", async () => {
        magerie._fakeSpeechForTests!({ lateMs: 700, tokens: [[" RED", 1200], [" BALL", 2100]], pauseMs: 5000, unloadMs: 30 })
        const order: string[] = []
        let heldAtDone = true
        expect(magerie.voice.start({ wavPath: wavFile([[500, 0], [1000, 0.5]]), realtime: false, modelDir: "m" }, (json) => {
            const r = JSON.parse(json) as Result
            if (!["level", "volatile", "mic"].includes(r.kind)) order.push(r.text ?? r.kind)
            if (r.kind === "done") heldAtDone = magerie.voice.holdsFiles()
        })).toBe(true)
        expect(magerie.voice.holdsFiles()).toBe(true)
        magerie.voice.stop()
        await settle("done", () => order.includes("done"))
        expect(order).toEqual(["Red ball.", "done"])
        expect(heldAtDone).toBe(false)
    })

    test("Cancel: not one more result, and the files close by themselves", async () => {
        const { ok, got } = begin({ tokens: I_WANT_THIS, pauseMs: 1200, loadMs: 150 }, { wavPath: wavFile(SPOKEN) })
        expect(ok).toBe(true)
        magerie.voice.cancel()
        expect(magerie.voice.nowMs()).toBe(-1)
        expect(magerie.voice.holdsFiles()).toBe(true)
        await settle("the files are closed", () => !magerie.voice.holdsFiles())
        expect(got).toEqual([])
    })

    test("Record right after a close starts, while the last one still lets go", async () => {
        const first = begin({ tokens: I_WANT_THIS, pauseMs: 1200, loadMs: 150 }, { wavPath: wavFile(SPOKEN) })
        magerie.voice.cancel()
        const second = begin(null, { wavPath: files[0] })
        expect(first.ok && second.ok).toBe(true)
        magerie.voice.stop()
        await second.done()
        expect(second.of("final")[0].text).toBe("I want this.")
        expect(first.got).toEqual([])
    })

    test("one session at a time", async () => {
        const first = begin({}, { wavPath: wavFile(SPOKEN) })
        expect(magerie.voice.start({ wavPath: files[0], realtime: false }, () => {})).toBe(false)
        magerie.voice.stop()
        await first.done()
    })

    test("the model does not load: says why, ends, holds nothing, and the next one starts", async () => {
        const bad = begin({ loadError: "The speech model is missing." }, { wavPath: wavFile(SPOKEN) })
        expect(bad.ok).toBe(true)
        await bad.done()
        expect(bad.got).toEqual([{ kind: "error", message: "The speech model is missing." }, { kind: "done" }])
        expect(magerie.voice.holdsFiles()).toBe(false)
        const good = await hear({ tokens: I_WANT_THIS, pauseMs: 1200 })
        expect(good.of("final")).toHaveLength(1)
    })

    test("the model's folder is the one start names", async () => {
        const { got, done } = begin({ modelDir: "another-model" }, { wavPath: wavFile(SPOKEN) })
        await done()
        expect(got[0]).toEqual({ kind: "error", message: "asked for the-model" })
    })

    test("the decoder breaks down half way: an error, the words so far, done", async () => {
        const run = begin({ tokens: [[" RED", 1200], [" BALL", 3400]], pauseMs: 1200, throwAtMs: 3000 }, { wavPath: wavFile(SPOKEN) })
        await run.done()
        expect(run.of("final").map((r) => r.text)).toEqual(["Red."])
        expect(run.of("error")).toHaveLength(1)
        expect(run.got[run.got.length - 1].kind).toBe("done")
        expect(magerie.voice.holdsFiles()).toBe(false)
    })

    test("a wav of another rate, in stereo, or in floats: the same words at the same times", async () => {
        const words = async (opts: Parameters<typeof toneWav>[1]) => (await hear({ tokens: I_WANT_THIS, pauseMs: 1200 }, SPOKEN, opts)).of("final")[0].words
        const plain = await words({})
        expect(await words({ rate: 44100, channels: 2 })).toEqual(plain)
        expect(await words({ rate: 22050, float: true })).toEqual(plain)
    })

    test("a file that is no wav: an error, then done", async () => {
        const path = wavFile(SPOKEN)
        magerie.fs.writeFileBuffer(path, new Uint8Array([1, 2, 3, 4]).buffer)
        const { got, done } = begin({}, { wavPath: path })
        await done()
        expect(got.map((r) => r.kind)).toEqual(["error", "done"])
    })

    test("a file at real-time pace is not read ahead, and a slow model does not shift it", async () => {
        const run = begin({ tokens: [[" RED", 500]], lateMs: 200, loadMs: 200 }, { wavPath: wavFile([[300, 0], [400, 0.5]]), realtime: true })
        magerie.voice.stop()
        // The clock stops with done: the time is read while the talk runs.
        let last = -1
        await settle("done", () => {
            last = Math.max(last, magerie.voice.nowMs())
            return run.got.some((r) => r.kind === "done")
        })
        expect(last).toBeGreaterThanOrEqual(650)
        expect(run.of("final")[0].words![0].t0).toBe(300)
    })

    test("the mic: its first sound is placed on the start's clock, a gap stays a gap", async () => {
        const run = begin({ tokens: [[" RED", 1200], [" BLUE", 2200]], pauseMs: 5000, mic: { parts: SPOKEN, offsetMs: 400, gapAtMs: 1000, gapMs: 500 } })
        expect(run.ok).toBe(true)
        await settle("the mic was heard", () => run.of("volatile").length === 2)
        magerie.voice.stop()
        await run.done()
        const [red, blue] = run.of("final")[0].words!
        expect(red.t0).toBeGreaterThanOrEqual(900)
        // 1000 ms of tokens apart, inside the voice either side of the gap.
        expect(blue.t0 - red.t0).toBe(1000)
    })

    test("talk with no pause comes final between words: at a quiet past 45 s, by 80 s at the latest", async () => {
        const tokens: [string, number][] = []
        // Two tokens a word, a word each 400 ms; half a second more after the 50th second.
        for (let ms = 1000, i = 0; ms < 145_000; ms += 400, i++) {
            if (i === 124) ms += 500
            tokens.push([" WO", ms], ["RD", ms + 150])
        }
        const run = begin({ tokens, pauseMs: 1200, mic: { parts: [[145_900, 0.5]] } })
        await settle("two finals with no pause", () => run.of("final").length === 2)
        magerie.voice.stop()
        await run.done()
        const finals = run.of("final")
        expect(finals.map((r) => r.seq)).toEqual([0, 1, 2])
        expect(finals[0].words).toHaveLength(124)
        const span = (r: Result) => r.words![r.words!.length - 1].t0 - r.words![0].t0
        expect(span(finals[1])).toBeGreaterThan(79_000)
        expect(span(finals[1])).toBeLessThan(80_500)
        // Every word once, whole, in order, at its time; one sentence, so one full stop.
        const words = finals.flatMap((r) => r.words!)
        expect(words.map((w) => w.w).join(" ").toLowerCase()).toBe(`${tokens.filter((_, i) => i % 2 === 0).map(() => "word").join(" ")}.`)
        words.forEach((w, i) => { if (Math.abs(w.t0 - words[0].t0 - (tokens[i * 2][1] - 1000)) > 20) throw new Error(`word ${i} at ${w.t0}`) })
        // The word just begun is shown again right behind the final.
        const after = run.got[run.got.indexOf(finals[0]) + 1]
        expect([after.kind, after.text]).toEqual(["volatile", "wo"])
    })

    test("the computer slept: a minute of silence at most, and the words after it at their time", async () => {
        const slept = 3 * 3600_000
        const run = begin({ tokens: [[" RED", 1200], [" BLUE", 61_900]], pauseMs: 1200, mic: { parts: SPOKEN, gapAtMs: 1000, gapMs: slept } })
        await settle("both were heard", () => run.of("final").length === 2)
        magerie.voice.stop()
        await run.done()
        const [red, blue] = run.of("final").map((r) => r.words![0])
        expect(Math.abs(blue.t0 - red.t0 - slept - 700)).toBeLessThanOrEqual(20)
        expect(run.of("level").filter((r) => r.t! > 0).length).toBeLessThan(700)
        const times = run.of("level").map((r) => r.t!)
        expect(times.every((t, i) => i === 0 || t >= times[i - 1])).toBe(true)
    })

    test("while the model loads the mic is open and the meter runs", async () => {
        const run = begin({ tokens: [[" RED", 1200]], pauseMs: 1200, loadMs: 100, mic: { parts: SPOKEN } })
        await settle("the model is in", () => run.of("final").length === 1)
        const [opened, ...first] = run.got.slice(0, run.got.findIndex((r) => r.kind === "volatile"))
        expect([opened.kind, opened.open]).toEqual(["mic", true])
        expect(first).toHaveLength(40)
        expect(first.every((r, i) => r.kind === "level" && Math.abs(r.t! - opened.at! - (i + 1) * 100) <= 1)).toBe(true)
        expect(Math.max(...first.map((r) => r.rms!))).toBeGreaterThan(0.3)
    })

    test("another mic takes over from one that goes: one talk, no error, the gap kept", async () => {
        const run = begin({
            tokens: [[" RED", 1200], [" BLUE", 4400]], pauseMs: 60_000, reopenMs: 5000,
            mic: [{ parts: [[500, 0], [800, 0.5]], lost: "unplugged" }, { error: "No microphone." }, { offsetMs: 3000, parts: [[500, 0], [3000, 0.5]] }],
        })
        await settle("both were heard", () => run.of("volatile").length === 2)
        magerie.voice.stop()
        await run.done()
        expect(run.of("error")).toEqual([])
        const [red, blue] = run.of("final")[0].words!
        expect(blue.w).toBe("blue.")
        expect(blue.t0 - red.t0).toBeGreaterThan(2500)
    })

    test("Stop while no mic is there: the words so far, no error", async () => {
        const run = begin({ tokens: [[" RED", 1200]], pauseMs: 60_000, reopenMs: 60_000, mic: { parts: [[500, 0], [800, 0.5]], lost: "unplugged" } })
        await settle("it was heard", () => run.of("volatile").length === 1)
        magerie.voice.stop()
        await run.done()
        expect(run.got.filter((r) => !["level", "volatile", "mic"].includes(r.kind)).map((r) => r.text ?? r.kind)).toEqual(["Red.", "done"])
    })

    test("no mic: says so, then done", async () => {
        const { got, done } = begin({ mic: { error: "No microphone." } })
        await done()
        expect(got).toEqual([{ kind: "error", message: "No microphone." }, { kind: "done" }])
    })

    const MICS = [{ id: "a", name: "Built in", isDefault: true }, { id: "b", name: "Headset", muted: true, volume: 0.5 }]

    test("the mics to pick from, as the computer has them", () => {
        magerie._fakeSpeechForTests!({ mics: MICS })
        expect(magerie.voice.mics()).toEqual([
            { id: "a", name: "Built in", isDefault: true, isVirtual: false, muted: false, volume: 1 },
            { id: "b", name: "Headset", isDefault: false, isVirtual: false, muted: true, volume: 0.5 },
        ])
        // This computer's own: listed with none opened, one default at most.
        magerie._fakeSpeechForTests!(null)
        const own = magerie.voice.mics()
        expect(own.filter((m) => m.isDefault).length).toBeLessThan(2)
        for (const m of own) expect([m.id !== "", m.name !== "", m.volume >= 0 && m.volume <= 1]).toEqual([true, true, true])
    })

    test("the mic picked is the one opened, and it says which; another picked meanwhile takes over", async () => {
        const quiet = { parts: [[500, 0]] as [number, number][] }
        const run = begin({ mics: MICS, mic: [quiet, quiet, quiet] }, { mic: "b" })
        await settle("it is open", () => run.of("using").length === 1)
        magerie.voice.setMic("")
        await settle("the default is", () => run.of("using").length === 2)
        // The same again opens nothing.
        magerie.voice.setMic("")
        magerie.voice.setMic("b")
        await settle("the headset is again", () => run.of("using").length === 3)
        expect(run.of("using")).toEqual([
            { kind: "using", id: "b", name: "Headset" }, { kind: "using", id: "a", name: "Built in" }, { kind: "using", id: "b", name: "Headset" },
        ])
        magerie.voice.stop()
        await run.done()
        expect(run.of("error")).toEqual([])
    })

    test("a picked mic that is not connected: an error, and no other is opened", async () => {
        const { got, done } = begin({ mics: MICS, mic: { parts: [[500, 0.5]] } }, { mic: "gone" })
        await done()
        expect(got).toEqual([{ kind: "error", message: "not connected" }, { kind: "done" }])
    })

    test("the mic goes away: what was said comes final, with the reason", async () => {
        const run = begin({ tokens: [[" RED", 1200]], pauseMs: 5000, mic: { parts: [[500, 0], [800, 0.5]], lost: "The microphone was unplugged." } })
        await run.done()
        expect(run.of("error").map((r) => r.message)).toEqual(["The microphone was unplugged."])
        expect(run.of("final").map((r) => r.text)).toEqual(["Red."])
    })

    /** RED at 500 to 1000 ms, BLUE at 2000 to 2500, never a pause of the decoder's own. */
    const TWO: Script = { tokens: [[" RED", 1200], [" BLUE", 2700]], pauseMs: 60_000, loadMs: 100 }
    const TWO_SAID: [number, number][] = [[500, 0], [500, 0.5], [1000, 0], [500, 0.5], [1500, 0]]
    /** The file with these cuts, asked before any of it is heard; no level or volatile. */
    async function cutAt(script: Script, parts: [number, number][], ...cuts: [at: number, before: boolean][]) {
        const run = begin(script, { wavPath: wavFile(parts) })
        for (const [at, before] of cuts) magerie.voice.cut(at, before)
        magerie.voice.stop()
        await run.done()
        return run.got.filter((r) => !["level", "volatile", "mic", "done"].includes(r.kind))
    }
    const CUTS = (got: Result[]) => got.filter((r) => r.kind === "cut").map((r) => [r.at, r.t])

    test("a cut: the words before it come final at once, then said; the ones after keep their time", async () => {
        const got = await cutAt(TWO, TWO_SAID, [1100, false])
        expect(got.map((r) => r.text ?? r.kind)).toEqual(["cut", "Red.", "said", "Blue."])
        expect(got[0]).toEqual({ kind: "cut", at: 1100, t: 1100 })
        expect(got[2]).toEqual({ kind: "said", at: 1100 })
        expect([got[1].seq, got[3].seq]).toEqual([0, 1])
        expect(got[1].words).toEqual([{ w: "Red.", t0: 500, t1: 800 }])
        expect(got[3].words![0].t0).toBe(2000)
    })

    test("a cut never lands in a word: it waits for the quiet after it, 1.5 s at the most", async () => {
        expect(CUTS(await cutAt(TWO, TWO_SAID, [800, false]))).toEqual([[800, 1080]])
        expect(CUTS(await cutAt(TWO, [[500, 0], [3500, 0.5]], [1000, false]))).toEqual([[1000, 2510]])
    })

    test("a cut for what is said next: at the word just ending, not at all in speech that runs on", async () => {
        expect(CUTS(await cutAt(TWO, TWO_SAID, [990, true]))).toEqual([[990, 1080]])
        const through = await cutAt(TWO, [[500, 0], [2500, 0.5], [1000, 0]], [1500, true])
        expect(through.map((r) => r.text ?? r.kind)).toEqual(["Red blue."])
    })

    test("two cuts in one file: three parts, each with its own words", async () => {
        const got = await cutAt(TWO, TWO_SAID, [1100, false], [1500, true])
        expect(got.map((r) => r.text ?? r.kind)).toEqual(["cut", "Red.", "said", "cut", "said", "Blue."])
        expect(CUTS(got)).toEqual([[1100, 1100], [1500, 1500]])
    })

    test("Stop answers a cut still asked for, once its words are out", async () => {
        const got = await cutAt(TWO, TWO_SAID, [9000, false])
        expect(got.map((r) => r.text ?? r.kind)).toEqual(["cut", "Red blue.", "said"])
        expect(got[0].t).toBe(4000)
    })

    test("a start that does not listen: the model loads, the mic stays closed, a cut is answered, Listen opens it", async () => {
        const run = begin({ tokens: [[" RED", 1200]], pauseMs: 1200, mic: { parts: SPOKEN } }, { listening: false })
        expect(run.ok).toBe(true)
        magerie.voice.cut(5, false)
        await settle("the cut is answered", () => run.of("said").length === 1)
        expect(run.got).toEqual([{ kind: "cut", at: 5, t: 5 }, { kind: "said", at: 5 }])
        const asked = magerie.voice.nowMs()
        magerie.voice.listen(true)
        await settle("the word", () => run.of("final").length === 1)
        const mic = run.of("mic")
        expect(mic.map((r) => r.open)).toEqual([true])
        expect(mic[0].at!).toBeGreaterThanOrEqual(asked - 5)
        expect(Math.abs(run.of("final")[0].words![0].t0 - mic[0].at! - 500)).toBeLessThanOrEqual(10)
        magerie.voice.stop()
        await run.done()
    })

    test("the mic closes with no sound coming, and opens again: the time between is skipped, not heard", async () => {
        const run = begin({
            tokens: [[" RED", 1200], [" BLUE", 2200]], pauseMs: 60_000,
            mic: [{ parts: [[500, 0], [500, 0.5]] }, { parts: [[500, 0], [500, 0.5]] }],
        })
        await settle("it is heard", () => run.of("level").length === 10)
        magerie.voice.listen(false)
        await settle("the mic closed", () => run.of("mic").length === 2, { budgetMs: 5000 })
        await settle("what was said is final, with no cut asked", () => run.of("final").length === 1)
        expect(run.of("final")[0].text).toBe("Red.")
        magerie.voice.listen(true)
        await settle("it is heard again", () => run.of("level").length === 20)
        magerie.voice.stop()
        await run.done()
        const mic = run.of("mic")
        expect(mic.map((r) => r.open)).toEqual([true, false, true])
        expect(Math.abs(mic[1].at! - mic[0].at! - 1000)).toBeLessThanOrEqual(1)
        expect(mic[2].at!).toBeGreaterThan(mic[1].at!)
        expect(run.of("final").map((r) => r.text)).toEqual(["Red.", "Blue."])
        expect(Math.abs(run.of("final")[1].words![0].t0 - mic[2].at! - 500)).toBeLessThanOrEqual(10)
        expect(run.of("level").every((r) => r.t! <= mic[1].at! + 1 || r.t! >= mic[2].at!)).toBe(true)
        expect(run.of("cut").concat(run.of("said"), run.of("error"))).toEqual([])
    })

    test("Listen off waits for the word being said; what comes before it is on again is not heard", async () => {
        const run = begin(
            { tokens: [[" RED", 500], [" BLUE", 1500]], lateMs: 200, pauseMs: 60_000 },
            { wavPath: wavFile([[200, 0], [500, 0.5], [300, 0], [300, 0.5]]), realtime: true },
        )
        await settle("the word is being said", () => magerie.voice.nowMs() >= 400)
        magerie.voice.listen(false)
        await settle("it closed", () => run.of("mic").length === 2)
        expect(run.of("mic")[1].at).toBe(780)
        await settle("the second one is over", () => magerie.voice.nowMs() >= 1350)
        magerie.voice.listen(true)
        await settle("it is open", () => run.of("mic").length === 3)
        magerie.voice.stop()
        await run.done()
        expect(run.of("final").map((r) => r.text)).toEqual(["Red."])
        const back = run.of("mic")[2].at!
        expect(back).toBeGreaterThanOrEqual(1300)
        expect(run.of("level").every((r) => r.t! <= 780 || r.t! > back)).toBe(true)
        expect(Math.max(...run.of("level").filter((r) => r.t! > back).map((r) => r.rms!), 0)).toBeLessThan(0.01)
    })

    test("Listen on right after off: the mic never closed", async () => {
        const run = begin({ tokens: [[" RED", 500]], lateMs: 200, pauseMs: 60_000 }, { wavPath: wavFile([[200, 0], [600, 0.5]]), realtime: true })
        await settle("the word is being said", () => magerie.voice.nowMs() >= 300)
        magerie.voice.listen(false)
        magerie.voice.listen(true)
        await settle("the file is over", () => magerie.voice.nowMs() >= 1000)
        magerie.voice.stop()
        await run.done()
        expect(run.of("mic")).toEqual([{ kind: "mic", open: true, at: 0 }])
        expect(run.of("final").map((r) => r.text)).toEqual(["Red."])
    })

    test("an engine that never ran holds no files", () => {
        magerie._fakeSpeechForTests!(null)
        expect(magerie.voice.holdsFiles()).toBe(false)
        magerie.voice.cancel()
        magerie.voice.stop()
        expect(magerie.voice.holdsFiles()).toBe(false)
    })
})

const CHECK = magerie.getenv?.("MAGERIE_SPEECH_CHECK") || ""

describe("voice notes: the real speech model", () => {
    /** Every word of <name>.wav, once and in order, near its true start. */
    async function check(name: string, budgetMs: number) {
        expect(magerie.voice.availability()).toBe("")
        const read = magerie.fs.readFile(magerie.fs.join(CHECK, `${name}-truth.json`))
        if (!read.ok) throw new Error(read.error.message)
        const truth: { word: string; startMs: number }[] = JSON.parse(read.value)
        const began = Date.now()
        const run = begin(null, { wavPath: magerie.fs.join(CHECK, `${name}.wav`), modelDir: magerie.fs.join(CHECK, "model") })
        expect(run.ok).toBe(true)
        magerie.voice.stop()
        await settle("the model is done", () => run.got.some((r) => r.kind === "done"), { budgetMs })
        expect(run.of("error")).toEqual([])
        const words = run.of("final").flatMap((r) => r.words ?? [])
        const plain = (w: string) => w.toLowerCase().replace(/[^a-z']/g, "")
        const late = words.map((w, i) => w.t0 - (truth[i]?.startMs ?? NaN))
        const heard = run.of("level").at(-1)?.t ?? 0
        console.log(`speech model, ${name}: ${heard} ms of sound in ${Date.now() - began} ms, ${words.length} words of ${truth.length}, ${run.of("final").length} finals; starts off by ${Math.min(...late)} to ${Math.max(...late)} ms${late.length > 40 ? "" : `: ${late.join(", ")}`}`)
        expect(words.map((w) => plain(w.w))).toEqual(truth.map((w) => plain(w.word)))
        for (const ms of late) expect(Math.abs(ms)).toBeLessThan(400)
        return run
    }

    /** Runs `body` where the model is, else skips. */
    async function onModel(body: () => Promise<void>): Promise<void> {
        if (!CHECK) skip(optIn("MAGERIE_SPEECH_CHECK", "a folder with the speech model and spoken wavs"))
        else if (magerie.platform !== "windows") skip(platform("windows", "the Mac's speech is its own"))
        else await body()
    }

    test("two sentences in one wav: each word, once, at its time (opt-in)", { timeout: 60_000 }, () => onModel(async () => {
        expect((await check("said", 50_000)).of("final").length).toBe(2)
    }))

    test("a word right as the sentence before it closes is neither lost nor clipped (opt-in)", { timeout: 60_000 }, () => onModel(async () => {
        await check("near", 50_000)
    }))

    test("an hour of talk: the last word as well placed as the first (opt-in)", { timeout: 580_000 }, () => onModel(async () => {
        await check("long", 570_000)
    }))
})
