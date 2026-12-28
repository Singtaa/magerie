// The Windows mix's resampling (2026-10-11). A clip's sound must not depend on
// where its decode started.
//
// The bug: Media Foundation resampled each clip to the device rate (a 44.1 kHz
// AAC clip to 48 kHz), and its resampler restarts at every seek, at an AAC
// packet boundary, with its output placed at whole 48 kHz frames. So a pass
// mixed after a play or a resume mid-clip sat a fraction of a sample off the
// pass a play from the start mixed. A loop wrap repositions to the start
// exactly, and the tone jumped there: golden-path's pause 6 (which follows the
// first wrap after resume 5) read 17x and 8.9x the tone's own step, and
// win32-video-output's resume-wrap case 11.5x on main. The mix now
// decodes each clip at its own rate, placed by its exact stamps, and
// resamples itself from the absolute source position, as the Mac's
// AVSampleBufferAudioRenderer does (src/platform/apple/shared/AppleOwnedPlayback.mm).
//
// magerie.video._clipSoundForTests reads a clip as the mix does, from a fresh
// position, without a device: one case reads from seeks and compares with
// one read from the start; the other runs a sine sweep through the mix's
// resampler and through Media Foundation's, against the sweep itself, so
// placement that does not move cannot cost quality.
//
// The seek bar is 2 LSB of 16-bit audio, not zero. A read from a seek cannot
// beat the AAC decoder's own floor there: the decode that starts at a seek is
// not the bits of the one that ran from the start. On e9a0f2411 the mix's
// reads from 12 seeks sat 0.85 to 1.15 LSB off the read from 0 at the tone's
// steady peak (2.0e-4 to 2.7e-4 of it; 1.67 LSB at the file's largest peak),
// flat across the seeks and the same in 3 runs, where the resampler itself is
// seek-independent by construction (same output index, same source position,
// same weights). Measured 2026-10-12. Before the fix the same reads were 4 to
// 140 LSB off (9.5e-4 to 3.3e-2 of the peak): a bar at 2 stays clear of both.

import { describeIf, test, expect, skip, repoPath, missing } from "./framework"

// Where the engine mixes its own sound (Windows; the Mac's renderer mixes).
const canRead = typeof magerie.video?._clipSoundForTests === "function" &&
    magerie.video?._holdOutputMixAtFadeForTests?.(-1) === true

function fixturePath(name: string): string {
    return repoPath(`js/tests/fixtures/video/${name}`)
}

const RATE = 48000
/** One LSB of 16-bit audio, in float sample units. */
const LSB16 = 1 / 32768
/** The seek bar: the decoder's own floor at a seek, with margin (see above). */
const SEEK_BAR_LSB = 2

describeIf(canRead, "Win32: a clip's sound read from a seek is the sound read from the start", () => {
    test("44.1 kHz AAC at 48 kHz: 12 seeks across the clip match the read from 0 within the decoder's floor", { timeout: 60000 }, () => {
        const path = fixturePath("tone-loop-aac.mp4")
        const whole = magerie.video._clipSoundForTests(path, RATE, 0, 2 * RATE)
        if (whole === null) return skip(missing("engine-mix"))
        const peak = whole.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
        // Liveness: the read from 0 is the tone.
        expect(`tone read: ${peak > 0.05} (peak ${peak.toFixed(3)})`).toBe(`tone read: true (peak ${peak.toFixed(3)})`)
        const N = RATE / 20   // 50 ms from each seek
        const lines: string[] = []
        const off: string[] = []
        for (let j = 0; j < 12; j++) {
            // Spread over the clip, off any round number: each lands at a
            // different fraction of an AAC packet (1024 / 44100 s).
            const from = 0.1 + j * 0.1471
            const n0 = Math.round(from * RATE)
            const part = magerie.video._clipSoundForTests(path, RATE, n0 / RATE, N)!
            const ref = magerie.video._clipSoundForTests(path, RATE, n0 / RATE, N, true)
            let worst = 0, worstRef = 0
            for (let k = 0; k < N; k++) {
                worst = Math.max(worst, Math.abs(part[k] - whole[n0 + k]))
                if (ref) worstRef = Math.max(worstRef, Math.abs(ref[k] - whole[n0 + k]))
            }
            const line = `from ${(n0 / RATE).toFixed(4)}: ${(worst / LSB16).toFixed(2)} LSB, ${(worst / peak).toExponential(1)} of the peak (Media Foundation's own: ${(worstRef / LSB16).toFixed(1)} LSB)`
            lines.push(line)
            if (!(worst < SEEK_BAR_LSB * LSB16)) off.push(line)
        }
        expect(`reads off the read from 0: ${off.length ? off.join("; ") : "none"} (all: ${lines.join("; ")})`)
            .toBe(`reads off the read from 0: none (all: ${lines.join("; ")})`)
    })
}, { platformGated: magerie.platform !== "windows" })

// The sweep fixture: 0.5 sin(2 pi 20 T / ln 1000 (e^(t ln 1000 / T) - 1)),
// T = 3 s, 20 Hz to 20 kHz, 44.1 kHz 16-bit mono (js/tests/fixtures/README.md).
const SWEEP_T = 3
const sweepAt = (t: number) => 0.5 * Math.sin(2 * Math.PI * 20 * SWEEP_T / Math.log(1000) * (Math.exp(t / SWEEP_T * Math.log(1000)) - 1))
const sweepTime = (hz: number) => SWEEP_T * Math.log(hz / 20) / Math.log(1000)

/** The error of `y` (from output frame `n0`) against the sweep, in dB of the
 *  sweep's power, at the delay that fits best (whole frames, then a parabola
 *  through the three around the best): a resampler's delay is not its error. */
function sweepError(y: number[], n0: number): { db: number, delay: number } {
    const err = (d: number) => {
        let e = 0
        for (let k = 0; k < y.length; k++) { const v = y[k] - sweepAt((n0 + k - d) / RATE); e += v * v }
        return e
    }
    let best = 0, bestE = err(0)
    for (let d = -64; d <= 64; d++) { const e = err(d); if (e < bestE) { bestE = e; best = d } }
    const a = err(best - 1), c = err(best + 1)
    const den = a - 2 * bestE + c
    const d = den > 0 ? best + 0.5 * (a - c) / den : best
    let p = 0
    for (let k = 0; k < y.length; k++) { const v = sweepAt((n0 + k - d) / RATE); p += v * v }
    return { db: 10 * Math.log10(Math.max(err(d), 1e-30) / p), delay: d }
}

describeIf(canRead, "Win32: the mix's resampler is as clean as Media Foundation's", () => {
    test("a 20 Hz - 20 kHz sweep at 44.1 kHz, read at 48 kHz: the mix's error is no worse than Media Foundation's", { timeout: 60000 }, () => {
        const path = fixturePath("sweep-44k.wav")
        const ours = magerie.video._clipSoundForTests(path, RATE, 0, SWEEP_T * RATE)
        const mf = magerie.video._clipSoundForTests(path, RATE, 0, SWEEP_T * RATE, true)
        if (ours === null || mf === null) return skip(missing("engine-mix"))
        const lines: string[] = []
        const worse: string[] = []
        for (const hz of [100, 1000, 5000, 10000, 15000, 18000, 19500]) {
            const n0 = Math.round((sweepTime(hz) - 0.005) * RATE)
            const o = sweepError(ours.slice(n0, n0 + 480), n0)
            const m = sweepError(mf.slice(n0, n0 + 480), n0)
            const line = `${hz} Hz: mix ${o.db.toFixed(1)} dB (delay ${o.delay.toFixed(2)}), Media Foundation ${m.db.toFixed(1)} dB (delay ${m.delay.toFixed(2)})`
            lines.push(line)
            // No worse than Media Foundation by 3 dB, or under -70 dB (the
            // 16-bit fixture's floor is ~-92).
            if (!(o.db <= Math.max(m.db + 3, -70))) worse.push(line)
        }
        expect(`bands where the mix is worse: ${worse.length ? worse.join("; ") : "none"} (all: ${lines.join("; ")})`)
            .toBe(`bands where the mix is worse: none (all: ${lines.join("; ")})`)
    })
}, { platformGated: magerie.platform !== "windows" })
