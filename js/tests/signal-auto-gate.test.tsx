// The Speech Gate has to work on a REAL recording (docs/signal-design.md).
//
// The report: "I have Opacity set to Narration. But during places where
// there's a gap in the audio (where I cut), the video is still showing."
//
// It was not the gap. Measured on the reporter's file,
// ~/Downloads/Oakhaven.mp3, through the real native envelope: in PEAK mode
// its 10th percentile is 0.133, so only 26 of 450 windows fall below the
// stock gate's close point of 0.10 (threshold 0.15 minus hysteresis 0.05).
// The gate opened in the first second and never shut again. The level was
// right and the gate was right; the THRESHOLD was a guess about someone
// else's recording.
//
// Two changes, pinned here. Audio Level in the preset reads RMS, which
// separates speech from room tone where peak does not (same file: pauses 0.05,
// speech 0.18 and up). And the Gate derives its threshold from the material's
// own level distribution instead of taking a number - `autoGateThreshold`, on
// by default, with the manual numbers still there for anyone who wants them.
//
// The recording case runs on fixtures/video/speech-room-tone.wav, a synthetic
// clip with the same two properties (scripts/make-speech-gate-fixture.mjs), so
// it gates on every machine. The real file stays out of the repo; its case is an
// opt-in local check: MAGERIE_OAKHAVEN=<path to Oakhaven.mp3> ./test.sh --filter ...

import { test, expect, describe, skip, repoPath, missing, optIn } from "./framework"
import { getNodeRegistry } from "../src/nodes"
import { createMockContext, envelopeSamples } from "./test-helpers"
import { autoGateThreshold, makeChannel } from "../src/signal"
import type { SignalChannel } from "../src/signal"
import type { NodeOutput, PortOutput } from "../src/pipeline"

const HZ = 30
const OAKHAVEN = magerie.getenv?.("MAGERIE_OAKHAVEN") ?? ""
/** The file's audio as a level channel, through the real native envelope. */
async function envelopeOf(path: string, seconds: number, mode: "rms" | "peak"): Promise<SignalChannel> {
    return makeChannel(await envelopeSamples(path, 0, seconds, HZ, mode, { budgetMs: 60000 }), HZ)
}
function fixturePath(name: string): string {
    return repoPath(`js/tests/fixtures/video/${name}`)
}
async function runNode(type: string, params: Record<string, unknown>, inputs: Record<string, NodeOutput>) {
    const def = getNodeRegistry().get(type)!
    const ctx = createMockContext({ getInput: (p: string) => inputs[p] ?? null })
    const outs = await def.execute({ ...(def.getDefaultParams() as unknown as Record<string, unknown>), ...params } as never, ctx) as PortOutput[]
    return new Map(outs.map(o => [o.portId, o.output]))
}
/** Gate a level channel the way the Speech Gate preset does. */
async function gated(level: SignalChannel, params: Record<string, unknown> = {}): Promise<SignalChannel> {
    const out = await runNode("gate", params, { "in-signal": { type: "signal", channel: level } })
    const g = out.get("out-signal")
    if (!g || g.type !== "signal") throw new Error("gate produced no signal")
    return g.channel
}
const at = (ch: SignalChannel, t: number): number =>
    ch.values[Math.max(0, Math.min(ch.values.length - 1, Math.round((t - ch.start) * ch.hz)))] ?? -1

/** Speech at `speech` for 6 of 12 seconds, room tone at `floor` otherwise. */
function speechOverRoomTone(floor: number, speech: number): number[] {
    const values: number[] = []
    for (let i = 0; i < 12 * HZ; i++) {
        const t = i / HZ
        values.push(((t < 3) || (t >= 8 && t < 11)) ? speech : floor)
    }
    return values
}
const FALLBACK = { threshold: 0.15, hysteresis: 0.05 }

describe("auto gate: the threshold comes from the material", () => {
    test("speech over room tone: opens on the speech, shuts in the pauses", () => {
        // Two populations a quarter apart is exactly what the derivation is for.
        const values = speechOverRoomTone(0.09, 0.6)
        const { threshold, hysteresis } = autoGateThreshold(makeChannel(values, HZ))
        // Between the floor and the speech, nearer the floor.
        expect(threshold > 0.09 && threshold < 0.6).toBe(true)
        expect(threshold < 0.3).toBe(true)
        // And the close point still clears the floor.
        expect(threshold - hysteresis > 0.09).toBe(true)
        // It comes from THIS material: the same recording at half the level
        // derives exactly half the threshold, where a fixed number stays put.
        // Half of this one opens below the stock 0.15.
        const half = autoGateThreshold(makeChannel(values.map(v => v / 2), HZ))
        expect(half).toEqual({ threshold: threshold / 2, hysteresis: hysteresis / 2 })
        expect(half.threshold < 0.15).toBe(true)
    })

    test("NOT separable: falls back to the absolute default, and that answers all three", () => {
        // The cases where a derived threshold would be reading noise. Each has
        // one right answer and the fallback gives it. Real material wobbles,
        // so each has a spread, under the 0.05 that counts as two populations.
        const wobble = (lo: number, hi: number) =>
            makeChannel(Array.from({ length: 6 * HZ }, (_, i) => lo + (hi - lo) * ((i % 4) / 3)), HZ)
        for (const [what, lo, hi, shouldOpen] of [
            ["silence", 0, 0, false],
            ["room tone only, no speech", 0.05, 0.08, false],
            ["constant speech", 0.66, 0.7, true],
        ] as const) {
            const ch = wobble(lo, hi)
            const { threshold, hysteresis } = autoGateThreshold(ch)
            expect({ what, threshold, hysteresis }).toEqual({ what, ...FALLBACK })
            const open = shouldOpen ? ch.values.every(v => v > threshold) : ch.values.some(v => v > threshold)
            expect({ what, open }).toEqual({ what, open: shouldOpen })
        }
        // The same room tone with speech over it IS two populations, and
        // derives its own threshold between them.
        const both = makeChannel(speechOverRoomTone(0.05, 0.66).map((v, i) => v + 0.03 * ((i % 4) / 3)), HZ)
        const derived = autoGateThreshold(both)
        expect(derived).not.toEqual(FALLBACK)
        expect(derived.threshold - derived.hysteresis > 0.08 && derived.threshold < 0.66).toBe(true)
    })

    test("an empty or unusable channel is the fallback, not a crash", () => {
        expect(autoGateThreshold(null)).toEqual(FALLBACK)
        expect(autoGateThreshold({ hz: 0, start: 0, duration: 0, values: [] })).toEqual(FALLBACK)
        // Unusable SAMPLES are skipped, not the whole channel: a script's
        // division by zero on every fifth sample derives what the clean
        // channel derives.
        const clean = speechOverRoomTone(0.09, 0.6)
        const dirty = clean.flatMap((v, i) => i % 4 === 0 ? [v, Infinity] : [v])
        const derived = autoGateThreshold(makeChannel(clean, HZ))
        expect(derived).not.toEqual(FALLBACK)
        expect(autoGateThreshold(makeChannel(dirty, HZ))).toEqual(derived)
    })
})

describe("auto gate: through the real Gate node", () => {
    /** A level channel: `floor` in the pauses, `speech` while talking. */
    function twoPopulation(floor: number, speech: number): SignalChannel {
        const values: number[] = []
        for (let i = 0; i < 12 * HZ; i++) {
            const t = i / HZ
            values.push(((t < 3) || (t >= 8 && t < 11)) ? speech : floor)
        }
        return makeChannel(values, HZ)
    }

    test("THE REPORTED CASE: a floor the stock threshold cannot close on", async () => {
        // A floor of 0.13 is above the stock gate's 0.10 close point - which is
        // where Oakhaven's 10th percentile sits in peak mode.
        const level = twoPopulation(0.13, 0.9)
        const manual = await gated(level, { auto: false })
        expect(at(manual, 5.5) > 0.9).toBe(true)      // stuck OPEN in the pause
        const auto = await gated(level, { auto: true })
        expect(at(auto, 1.5) > 0.9).toBe(true)        // speaking: open
        expect(at(auto, 5.5) < 0.1).toBe(true)        // THE PAUSE: shut
        expect(at(auto, 9.5) > 0.9).toBe(true)        // speaking again
    })

    test("a -24 dBFS room tone still closes, as it always did", async () => {
        const auto = await gated(twoPopulation(0.06, 0.85), { auto: true })
        expect(at(auto, 1.5) > 0.9).toBe(true)
        expect(at(auto, 5.5) < 0.1).toBe(true)
    })

    test("a SILENT file never opens", async () => {
        const auto = await gated(makeChannel(new Array(8 * HZ).fill(0), HZ), { auto: true })
        expect(auto.values.every(v => v < 0.05)).toBe(true)
    })

    test("turning Auto off restores the manual numbers exactly", async () => {
        // The escape hatch has to still work, or "keep the manual numbers" is
        // a comment rather than a feature.
        const level = twoPopulation(0.02, 0.5)
        const tight = await gated(level, { auto: false, threshold: 0.4, hysteresis: 0.05 })
        const loose = await gated(level, { auto: false, threshold: 0.1, hysteresis: 0.02 })
        expect(at(tight, 1.5) > 0.9).toBe(true)
        expect(at(loose, 1.5) > 0.9).toBe(true)
        // A threshold ABOVE the speech never opens - proving the number is read.
        const impossible = await gated(level, { auto: false, threshold: 0.9, hysteresis: 0.05 })
        expect(impossible.values.every(v => v < 0.05)).toBe(true)
    })
})

/** Where the generator put things, from its own sidecar. */
interface ClipSchedule {
    seconds: number
    speech: [number, number][]
    /** The room tone between sentences, the lead-in first. */
    pauses: [number, number][]
    deepSilence: [number, number]
}
/** The windows wholly inside [a, b): window i covers [i / HZ, (i + 1) / HZ). */
function windowsIn(a: number, b: number): number[] {
    const out: number[] = []
    for (let i = Math.ceil(a * HZ - 1e-9); (i + 1) / HZ <= b + 1e-9; i++) out.push(i)
    return out
}
/** Times of the windows in `spans` where `bad` holds: [] is the pass. */
function timesWhere(ch: SignalChannel, spans: [number, number][], bad: (v: number) => boolean): number[] {
    return spans.flatMap(([a, b]) => windowsIn(a, b)).filter(i => bad(ch.values[i])).map(i => i / HZ)
}
function crossingsOf(ch: SignalChannel): number {
    let n = 0
    for (let i = 1; i < ch.values.length; i++) if ((ch.values[i - 1] > 0.5) !== (ch.values[i] > 0.5)) n++
    return n
}
const shutFor = (ch: SignalChannel) => ch.values.filter(v => v < 0.2).length

describe("auto gate: on a recording", () => {
    test("speech over a crackling room: dark in the pauses, lit on the speech, no flicker", async () => {
        if (!magerie.video?.audioEnvelope) return skip(missing("audio-envelope"))
        const wav = fixturePath("speech-room-tone.wav")
        const read = magerie.fs.readFile(fixturePath("speech-room-tone.json"))
        if (!read.ok) throw new Error(`speech-room-tone.json: ${read.error.message}`)
        const clip = JSON.parse(read.value) as ClipSchedule

        // RMS, which is what the preset asks Audio Level for.
        const level = await envelopeOf(wav, clip.seconds, "rms")
        expect(level.values.length).toBe(Math.ceil(clip.seconds * HZ))
        const auto = await gated(level, { auto: true })

        // Lit through every sentence, its word gaps included (the hold bridges
        // them), from the first syllable's attack on.
        expect(timesWhere(auto, clip.speech.map(([a, b]) => [a + 0.1, b]), v => v <= 0.8)).toEqual([])
        // Dark in every pause and in the silent tail, once hold and release
        // (~0.45 s) have run out. The lead-in starts dark.
        const dark: [number, number][] = [...clip.pauses, clip.deepSilence].map(([a, b]) => [a === 0 ? 0 : a + 0.5, b])
        expect(timesWhere(auto, dark, v => v >= 0.2)).toEqual([])
        // NO FLICKER: one open edge and one close edge per sentence.
        expect(crossingsOf(auto)).toBe(2 * clip.speech.length)

        // Why it takes the derived threshold: this speech never reaches the
        // absolute 0.15, so the manual numbers on the same RMS never open.
        const absolute = await gated(level, { auto: false, threshold: 0.15, hysteresis: 0.05 })
        expect(absolute.values.every(v => v < 0.2)).toBe(true)

        // THE BEFORE: the preset as it shipped, PEAK level with the absolute
        // 0.15/0.05 threshold. An ordinary pause (room tone, after a sentence)
        // is quiet in RMS and still above the old close point in PEAK, because
        // the room crackles.
        const peak = await envelopeOf(wav, clip.seconds, "peak")
        const ordinary = clip.pauses.filter(([a]) => a > 0)
        expect(timesWhere(level, ordinary, v => v >= 0.04)).toEqual([])
        const pausePeaks = ordinary.flatMap(([a, b]) => windowsIn(a, b)).map(i => peak.values[i]).sort((x, y) => x - y)
        expect(pausePeaks[pausePeaks.length >> 1] > 0.1).toBe(true)
        const before = await gated(peak, { auto: false, threshold: 0.15, hysteresis: 0.05 })
        // There the shipped preset held the graphic up all the way through...
        expect(timesWhere(before, ordinary, v => v <= 0.8)).toEqual([])
        // ...and closed only on true silence.
        expect(timesWhere(before, [[clip.deepSilence[0] + 0.5, clip.deepSilence[1]]], v => v >= 0.2)).toEqual([])
        expect(shutFor(auto) > shutFor(before) * 1.5).toBe(true)
    })
})

describe("auto gate: on a real file (opt-in)", () => {
    test("Oakhaven.mp3: dark in his pauses, lit on his speech, no flicker", async () => {
        if (!OAKHAVEN) return skip(optIn("MAGERIE_OAKHAVEN", "the path of Oakhaven.mp3"))
        if (!magerie.video?.audioEnvelope) return skip(missing("audio-envelope"))
        if (!magerie.fs.exists(OAKHAVEN)) throw new Error(`MAGERIE_OAKHAVEN: no file at ${OAKHAVEN}`)
        const DUR = 180
        const level = await envelopeOf(OAKHAVEN, DUR, "rms")

        const auto = await gated(level, { auto: true })
        // Pauses located by measuring the file: the quietest 0.4s windows.
        for (const t of [146.2, 178.6, 179.4]) {
            expect(at(auto, t) < 0.2).toBe(true)
        }
        // And loud stretches drive it open.
        for (const t of [8.2, 10.9]) expect(at(auto, t) > 0.8).toBe(true)

        // NO FLICKER: the gate must not chatter between words. Three minutes
        // of narration: a few dozen open/close edges is speech, several
        // hundred is chatter.
        expect(crossingsOf(auto) < 200).toBe(true)

        // THE BEFORE, on the same file: the preset as it shipped, PEAK level
        // with the absolute 0.15/0.05 threshold.
        const peak = await envelopeOf(OAKHAVEN, DUR, "peak")
        const before = await gated(peak, { auto: false, threshold: 0.15, hysteresis: 0.05 })

        // Stated precisely, because the dramatic version is not true: the old
        // gate DOES close on this file's deepest silences (peak 0.015 at the
        // very end). What it cannot close on is an ORDINARY pause, where the
        // speech has stopped but the room has not - and that is most of them.
        // Find one from the data rather than naming a timestamp: a frame that
        // is quiet in RMS and still above the old close point in PEAK.
        let ordinaryPause = -1
        for (let i = 0; i < peak.values.length; i++) {
            if (level.values[i] < 0.04 && peak.values[i] > 0.12) { ordinaryPause = i / HZ; break }
        }
        expect(ordinaryPause >= 0).toBe(true)
        // There, the shipped preset held the graphic up and the fix takes it down.
        expect(at(before, ordinaryPause) > 0.8).toBe(true)
        expect(at(auto, ordinaryPause) < 0.2).toBe(true)

        // And over the whole file the fix is shut for roughly twice as much of
        // it, which is what "the graphic goes away between sentences" is as a
        // number.
        expect(shutFor(auto) > shutFor(before) * 1.5).toBe(true)
    })
})
