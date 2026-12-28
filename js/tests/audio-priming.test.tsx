// AAC priming and padding are not audio (both engines).
//
// An AAC encoder puts 1024-2112 samples of priming before the audio and
// padding after it, and the file says which samples are real: an edit list
// (tone-loop-aac.mp4, ffmpeg) or an iTunSMPB tag (tiny-tone.m4a, Apple). Media
// Foundation applies an edit list only through its buffer timestamps and
// ignores iTunSMPB, so the Windows engine read the priming as ~23-48 ms of
// silence at every start, seek and loop wrap, and counted the padding into an
// m4a's duration (a loop of it then had ~66 ms of silence per pass). The
// envelope reads through the same placed reader the playback mixer and export
// do, so a silent start here is a silent start in what you hear.
//
// The loop's own sound (no gap or click at a wrap) is measured from the
// output device by the golden path, step 1b.

import { skip, describe, test, expect, repoPath, missing } from "./framework"
import { envelopeSamples } from "./test-helpers"

/** The tone's steady level: a window in the middle of the file. */
async function steadyRms(path: string): Promise<number> {
    const mid = await envelopeSamples(path, 0.5, 0.5, 10, "rms")
    const sorted = [...mid].sort((a, b) => a - b)
    return sorted[Math.floor(sorted.length / 2)] ?? 0
}

const TONES = [
    { name: "tone-loop-aac.mp4", signal: "an edit list" },
    { name: "tiny-tone.m4a", signal: "an iTunSMPB tag" },
]

describe("AAC priming and padding are not audio", () => {
    for (const { name, signal } of TONES) {
        test(`${name} (${signal}): the tone sounds from its first 10 ms`, async () => {
            if (!magerie.video.isAvailable()) return skip(missing("video"))
            const path = repoPath(`js/tests/fixtures/video/${name}`)
            const steady = await steadyRms(path)
            expect(steady > 0.05).toBe(true)
            // 10 ms bins hold 4.4 cycles of 440 Hz, so a bin of tone reads
            // within a few percent of the steady level. Priming read as audio
            // is silence (or, where it overlaps the tone, a bin diluted to
            // ~0.7 of it).
            const start = await envelopeSamples(path, 0, 0.06, 100, "rms")
            expect(start.length).toBe(6)
            const quiet = start.map((v, i) => ({ ms: i * 10, level: +(v / steady).toFixed(2) })).filter(b => b.level < 0.9)
            expect(JSON.stringify(quiet)).toBe("[]")
        })

        test(`${name} (${signal}): a window after a seek starts on the tone, not the decoder's warm-up`, async () => {
            if (!magerie.video.isAvailable()) return skip(missing("video"))
            const path = repoPath(`js/tests/fixtures/video/${name}`)
            const steady = await steadyRms(path)
            // 5 ms bins: the first decoded buffer after a seek fades in over
            // ~4 ms, which would read ~0.7 here.
            const win = await envelopeSamples(path, 1.0, 0.03, 200, "rms")
            expect(win.length).toBe(6)
            const quiet = win.map((v, i) => ({ ms: 1000 + i * 5, level: +(v / steady).toFixed(2) })).filter(b => b.level < 0.85)
            expect(JSON.stringify(quiet)).toBe("[]")
        })
    }

    test("tiny-tone.m4a: its duration is its 2.0 s of audio, without the priming and padding", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const path = repoPath("js/tests/fixtures/video/tiny-tone.m4a")
        const info = await new Promise<{ duration: number } | null>(resolve => magerie.video.probe(path, i => resolve(i)))
        expect(info).not.toBe(null)
        // iTunSMPB: length 0x15888 = 88200 samples at 44.1 kHz. The whole
        // stream (priming + audio + padding) is 2.0666 s.
        expect(Math.round((info?.duration ?? 0) * 200) / 200).toBe(2)
    })
})
