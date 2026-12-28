// The Windows mix at a loop wrap and at a clip's edges (#787, 2026-10-12).
//
// The mix resamples each clip itself with a Kaiser-windowed sinc
// (win32-audio-resample). Near a clip's start or end its kernel used to
// narrow to the frames there were, and a kernel 1 to 3 taps wide is about
// nearest-neighbour: the first and last ms of every clip read up to half a
// source frame off. At a loop wrap the pass's end and the next pass's start
// both read that way, and golden-path step 1b's wrap went from 4.9x the
// tone's own step (Media Foundation's resampler, which also dulled the top
// octave) to 9.3x in every i5b run, 0.7x under the golden's bar.
// Now the kernel is always full width: silence outside a clip, and while
// the session loops and a clip covers the pass, the loop's other end across
// the join, as the loop plays it.
//
// The bars stand on a tone that loops seamlessly by construction: 441 Hz at
// 44.1 kHz is 100 frames a cycle, so 2 s is 882 whole cycles and a perfect
// join reads 1x. Anything the code adds shows plainly. Modelled on the Mac
// with the branch's code cut verbatim (2026-10-12): the join read 3.76x
// before and 1.00x after; a non-looping clip's last 2 ms 3.76x before, 2.21x
// after (a band-limited cut, the same at both ends).
//
// golden-path's clip (tone-loop-aac.mp4) reads about 7.8x at its join after
// the fix: that is the file's own seam (looped at 44.1 kHz with no
// resampling its decoded start breaks the tone's slope, 8.0x), rendered at
// the full bandwidth the mix keeps (cutoff 0.95 of Nyquist, not bought down
// by dulling the top end as Media Foundation did). Recorded here with its
// reason, under a bar that the edge bug crosses.

import { describeIf, test, expect, skip, repoPath, missing } from "./framework"

// Where the engine mixes its own sound (Windows; the Mac's renderer mixes).
const canMix = typeof magerie.video?._mixSoundForTests === "function" &&
    magerie.video?._holdOutputMixAtFadeForTests?.(-1) === true

function fixturePath(name: string): string {
    return repoPath(`js/tests/fixtures/video/${name}`)
}

const RATE = 48000
const LSB16 = 1 / 32768
/** How far a resume may read off the play, per clip.
 *  The seamless WAV is PCM: the decoder adds nothing, so a resume must be
 *  the play's bytes (1 LSB for rounding) and its join the play's within
 *  0.1x. That pins the mix itself. The AAC clip carries its decoder's floor
 *  after a seek: over 44 seek points 0.85 to 2.34 LSB off the read from 0
 *  (win32-audio-resample's 12: 0.85-1.67; this file's 16 resumes:
 *  1.47-2.34; before #787 the same reads were 4 to 140 LSB off). Its last
 *  50 ms are decoded from one seek however a read gets there (#797), so from
 *  TAIL_MS before the wrap on, and across it, a resume is the play's bytes
 *  too, and so is its join. Before #797 that end read 9-19 LSB off and moved
 *  the join 7.01-8.14x around the play's 7.61x. */
const RESUME_BARS = {
    seamless: { lsb: 1, join: 0.1 },
    aac: { lsb: 3, join: 0.1 },
}
/** From here to the wrap, and past it, every resume is the play's bytes (1
 *  LSB for rounding): inside the AAC clip's last 50 ms, less the kernel's
 *  reach. */
const TAIL_MS = 40
const TAIL_LSB = 1
const CLIP_SEC = 2

/** 441 Hz at 44.1 kHz, 16-bit mono, CLIP_SEC long: 882 whole cycles, so it
 *  loops without a seam. */
function writeSeamlessTone(path: string): boolean {
    const rate = 44100
    const n = CLIP_SEC * rate
    const bytes = new Uint8Array(44 + n * 2)
    const view = new DataView(bytes.buffer)
    const ascii = (off: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[off + i] = s.charCodeAt(i) }
    ascii(0, "RIFF"); view.setUint32(4, 36 + n * 2, true); ascii(8, "WAVE")
    ascii(12, "fmt "); view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)                 // PCM
    view.setUint16(22, 1, true)                 // mono
    view.setUint32(24, rate, true)
    view.setUint32(28, rate * 2, true)          // byte rate
    view.setUint16(32, 2, true)                 // block align
    view.setUint16(34, 16, true)                // bits
    ascii(36, "data"); view.setUint32(40, n * 2, true)
    const cycle = rate / 441
    const wave = new Int16Array(cycle)
    for (let i = 0; i < cycle; i++) wave[i] = Math.round(Math.sin((2 * Math.PI * i) / cycle) * 0.3 * 32767)
    for (let i = 0; i < n; i++) view.setInt16(44 + i * 2, wave[i % cycle], true)
    return magerie.fs.writeFileBuffer(path, bytes.buffer as ArrayBuffer).ok === true
}

function seamlessTonePath(): string | null {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-loop-join")
    magerie.fs.mkdir(dir, true)
    const path = magerie.fs.join(dir, `seamless-441-${Date.now()}.wav`)
    return writeSeamlessTone(path) ? path : null
}

/** The tone's own step: the 99th percentile of |second difference| over
 *  [a, b), as golden-path step 1b reads it. */
function ownStep(y: number[], a: number, b: number): number {
    const d: number[] = []
    for (let i = Math.max(2, a); i < b; i++) d.push(Math.abs(y[i] - 2 * y[i - 1] + y[i - 2]))
    d.sort((p, q) => p - q)
    return d[Math.floor(d.length * 0.99)] || 1
}

/** The sharpest |second difference| in [a, b), against `own`. */
function sharpest(y: number[], a: number, b: number, own: number): number {
    let w = 0
    for (let i = Math.max(2, a); i < Math.min(y.length, b); i++) w = Math.max(w, Math.abs(y[i] - 2 * y[i - 1] + y[i - 2]))
    return w / own
}

const WRAP = CLIP_SEC * RATE   // the first wrap, in frames from a play at 0
const MARGIN = RATE / 50       // 20 ms, golden-path's window

/** A play from 0 across the first wrap, looping. */
function playAcrossWrap(path: string): number[] | null {
    return magerie.video._mixSoundForTests(path, RATE, CLIP_SEC, 0, WRAP + RATE / 5, true)
}

describeIf(canMix, "Win32: a looping clip joins its end to its start", () => {
    test("a seamless tone loops without a step at the wrap (about 1x its own)", { timeout: 60000 }, () => {
        const path = seamlessTonePath()
        if (path === null) throw new Error("could not write the tone")
        const y = playAcrossWrap(path)
        if (y === null) return skip(missing("engine-mix"))
        const own = ownStep(y, MARGIN, WRAP - MARGIN)
        const peak = y.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
        // Liveness: the tone was read, through the wrap.
        expect(`tone read: ${peak > 0.2 && Math.abs(y[WRAP + 100]) + Math.abs(y[WRAP + 125]) > 0.1} (peak ${peak.toFixed(3)})`)
            .toBe(`tone read: true (peak ${peak.toFixed(3)})`)
        const join = sharpest(y, WRAP - MARGIN, WRAP + MARGIN, own)
        // 1.00x modelled after the fix, 3.76x before.
        expect(`join: ${join.toFixed(2)}x, under 1.5x: ${join < 1.5}`).toBe(`join: ${join.toFixed(2)}x, under 1.5x: true`)
    })

    test("golden-path's clip joins at its own seam, about 7.8x (the file's, not the mix's)", { timeout: 60000 }, () => {
        const path = fixturePath("tone-loop-aac.mp4")
        const y = playAcrossWrap(path)
        if (y === null) return skip(missing("engine-mix"))
        const own = ownStep(y, MARGIN, WRAP - MARGIN)
        const join = sharpest(y, WRAP - MARGIN, WRAP + MARGIN, own)
        // 7.81x modelled after the fix on Apple's decode of the file; 9.3x on
        // Windows before it (i5b goldens), 4.9x through Media Foundation's
        // resampler before #787.
        expect(`join: ${join.toFixed(2)}x, under 8.5x: ${join < 8.5}`).toBe(`join: ${join.toFixed(2)}x, under 8.5x: true`)
    })

    // A resume reads the decoder from a seek, and an AAC decoder's last frame
    // comes out differently after a seek than in a read from the start: Win
    // 003's probe (2026-10-12, 16 seeks into tone-loop-aac.mp4's last half
    // second) read 3-8 LSB in [-2, -1) ms and 9-19 LSB in the last 1 ms,
    // against the decoder's 1-2 LSB floor elsewhere (#797). The mix now
    // decodes every clip's last 50 ms from one seek, so this case holds the
    // end and the wrap to the play's bytes (TAIL_LSB), the rest to the
    // decoder's floor (RESUME_BARS), the end to the same frame, and each
    // resume's join to the play's. The 17th resume starts inside the tail.
    test("the wrap after a resume is the wrap after a play (17 resumes in the pass's last half second)", { timeout: 160000 }, () => {
        const lines: string[] = []
        const off: string[] = []
        const ms2 = RATE / 500
        const tailFrom = WRAP - TAIL_MS * RATE / 1000
        // Off any round number: each lands at a different fraction of an AAC
        // packet (1024 / 44100 s) and of a source frame. The last is 20 ms
        // from the end, inside the tail.
        const starts = [...Array.from({ length: 16 }, (_, j) => CLIP_SEC - 0.5 + j * 0.0293), CLIP_SEC - 0.0203]
        const clips = [["seamless tone", seamlessTonePath(), RESUME_BARS.seamless], ["golden clip", fixturePath("tone-loop-aac.mp4"), RESUME_BARS.aac]] as const
        for (const [name, path, bar] of clips) {
            if (path === null) throw new Error(`${name}: no file`)
            const play = playAcrossWrap(path)
            const once = magerie.video._mixSoundForTests(path, RATE, CLIP_SEC, 0, WRAP, false)
            if (play === null || once === null) return skip(missing("engine-mix"))
            const own = ownStep(play, MARGIN, WRAP - MARGIN)
            const playJoin = sharpest(play, WRAP - MARGIN, WRAP + MARGIN, own)
            const lastSound = (y: number[], at: number) => { for (let k = y.length - 1; k >= 0; k--) if (y[k] !== 0) return at + k; return -1 }
            const playEnd = lastSound(once, 0)
            let crossed = 0
            for (const startSec of starts) {
                const n0 = Math.round(startSec * RATE)
                const n = WRAP + RATE / 5 - n0
                const y = magerie.video._mixSoundForTests(path, RATE, CLIP_SEC, n0 / RATE, n, true)
                const tail = magerie.video._mixSoundForTests(path, RATE, CLIP_SEC, n0 / RATE, WRAP - n0, false)
                if (y === null || tail === null) return skip(missing("engine-mix"))
                let worst = 0, worstAt = 0, worstTail = 0, worstTailAt = 0
                for (let k = 0; k < n; k++) {
                    const at = n0 + k
                    const d = Math.abs(y[k] - play[at])
                    if (at >= tailFrom) {
                        if (d > worstTail) { worstTail = d; worstTailAt = at }
                    } else if (d > worst) { worst = d; worstAt = at }
                }
                if (n0 + n > WRAP + MARGIN) crossed++
                const end = lastSound(tail, n0)
                // The join, read off the resume's own frames against the
                // play's own step.
                const shifted: number[] = new Array(WRAP + MARGIN).fill(0)
                for (let k = 0; k < n && n0 + k < shifted.length; k++) shifted[n0 + k] = y[k]
                const join = sharpest(shifted, WRAP - MARGIN, WRAP + MARGIN, own)
                const at = (f: number) => `at ${((f - WRAP) / RATE * 1000).toFixed(1)} ms from the wrap`
                const line = `${name} from ${(n0 / RATE).toFixed(4)}: ${(worst / LSB16).toFixed(2)} LSB (${at(worstAt)}), tail ${(worstTail / LSB16).toFixed(2)} LSB (${at(worstTailAt)}), ends at ${end} (play ${playEnd}), join ${join.toFixed(2)}x (play ${playJoin.toFixed(2)}x)`
                lines.push(line)
                if (!(worst <= bar.lsb * LSB16) || !(worstTail <= TAIL_LSB * LSB16) || end !== playEnd || !(Math.abs(join - playJoin) <= bar.join)) off.push(line)
            }
            // Liveness: every resume's read ran through the wrap, and the
            // sound has an end to compare.
            expect(`${name}: resumes read through the wrap: ${crossed}, the play's sound ends: ${playEnd > WRAP - ms2}`)
                .toBe(`${name}: resumes read through the wrap: ${starts.length}, the play's sound ends: true`)
        }
        expect(`resumes off the play: ${off.length ? off.join("; ") : "none"} (all: ${lines.join("; ")})`)
            .toBe(`resumes off the play: none (all: ${lines.join("; ")})`)
    })

    // A clip's reader sought back to its tail after reading within 40 ms of
    // the end, at every pass, and the first read after that seek is where
    // Media Foundation's source stopped answering (#1094, the stall trace on
    // ramp8-audio.mp4: "last sought to 1.900 s ... last sample at 1.963 s").
    // The tail is now decoded once, on a reader of its own, and every pass
    // plays it from there: the clip's reader never seeks into its last
    // 100 ms. The resumes case above holds the tail to the play's bytes.
    test("a looping clip's reader never seeks back into its tail (two passes read through it)", { timeout: 60000 }, () => {
        const path = fixturePath("tone-loop-aac.mp4")
        const before = magerie.video._joinHeadStatsForTests()
        // From 1.5 s for 2.6 s: through the tail of the first pass and of the
        // second.
        const y = magerie.video._mixSoundForTests(path, RATE, CLIP_SEC, 1.5, Math.round(2.6 * RATE), true)
        const after = magerie.video._joinHeadStatsForTests()
        if (y === null || before === null || after === null) return skip(missing("engine-mix"))
        // Liveness: it played into the second pass's tail.
        const tail2 = Math.round((2 * CLIP_SEC - 0.03 - 1.5) * RATE)
        expect(`sound in the second pass's tail: ${y.slice(tail2, tail2 + RATE / 100).some(v => v !== 0)}`).toBe("sound in the second pass's tail: true")
        expect(`the clip's reader sought into its tail ${after.clipTailSeeks - before.clipTailSeeks} times`).toBe("the clip's reader sought into its tail 0 times")
    })
}, { platformGated: magerie.platform !== "windows" })

describeIf(canMix, "Win32: a clip's first and last ms", () => {
    test("not looping, a seamless tone's edges are band-limited cuts, the same at both ends", { timeout: 60000 }, () => {
        const path = seamlessTonePath()
        if (path === null) throw new Error("could not write the tone")
        const y = magerie.video._mixSoundForTests(path, RATE, CLIP_SEC, 0, WRAP, false)
        if (y === null) return skip(missing("engine-mix"))
        const own = ownStep(y, MARGIN, WRAP - MARGIN)
        const peak = y.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
        expect(`tone read: ${peak > 0.2} (peak ${peak.toFixed(3)})`).toBe(`tone read: true (peak ${peak.toFixed(3)})`)
        const ms2 = RATE / 500
        const first = sharpest(y, 2, ms2, own)
        const last = sharpest(y, WRAP - ms2, WRAP, own)
        // 2.21x at both ends modelled after the fix; 2.64x and 3.76x before.
        expect(`first 2 ms ${first.toFixed(2)}x, last 2 ms ${last.toFixed(2)}x, both under 2.5x: ${first < 2.5 && last < 2.5}`)
            .toBe(`first 2 ms ${first.toFixed(2)}x, last 2 ms ${last.toFixed(2)}x, both under 2.5x: true`)
    })
}, { platformGated: magerie.platform !== "windows" })
