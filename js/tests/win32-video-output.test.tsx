// The Windows video engine's sound output across a system sleep, a wake and
// a lost device (#762). A playing session's sound goes to the default render
// endpoint as it stood when its output stream opened; after a sleep or a wake
// that device may be gone (a Bluetooth headset that did not reconnect), and a
// device can go away under a playing stream (unplugged, disabled). The policy:
// the device is read afresh at the next play, and a lost one is replaced.
//
// What a test can see is getStatus().outputVolume: the binding omits it while
// the session has no output stream open. The sleep and wake are the real
// WM_POWERBROADCAST through WindowProc (magerie.video._postSystemSleepForTests);
// a lost device and a machine with no output come from WM_MAGERIE_TEST_INPUT
// (WinMain.cpp, src/platform/windows/WindowsVideoEngine.h), which only a
// --test run handles. Windows only: the Mac's output follows the system
// device on its own (AVSampleBufferAudioRenderer).
//
// And a pause's fade-out: the output ramps the next 5 ms of mixed sound down
// to silence before it stops. A fade cut short to the frames already mixed is
// a step in the waveform, which is a click; the mix runs half a second
// ahead, so it is short only when it is behind (a decode stalls, a play just
// started). magerie.video._holdOutputMixAtFadeForTests holds the mix behind
// at the fade, and _lastOutputFadeForTests reads back what the fade wrote.
//
// And a pause at the loop wrap (2026-10-11): golden-path's pause 6 lands a
// few ms before the 2 s loop clip wraps, and clicked (16.9x, 17x the tone's
// own step) in 2 of 9 runs beside another suite. The case below pauses on
// purpose at a sweep of points around the wrap, so the click needs no load
// to show.
//
// And the first wrap after a resume mid-pass. The clip is 44.1 kHz AAC that
// Media Foundation resamples to the device's 48 kHz. A resume repositions the
// decoder: it restarts at an AAC packet boundary and its buffers are placed
// at whole 48 kHz frames, so the pass mixed from there can sit a fraction of
// a sample off the one a play from the start mixes. The wrap repositions to
// the start, exactly, and a pure tone that jumps by d samples steps by about
// d / (2 pi 440 / 48000) = 17 d times its own second difference: the 17x and
// 8.9x golden-path read at pause 6, whose fade follows the first wrap after
// resume 5. The case below resumes from points across the last half second
// of a pass and pauses just after the wrap, so the fade's 20 ms of lead-in
// holds the join.
//
// And both sound threads at MMCSS priority (#776): only the registration is
// pinned here, the load measurement is on the issue.

import { describeIf, test, expect, skip, advanceFrames, afterEach, wallSleep, repoPath, missing } from "./framework"
import type { VideoCompositionDesc } from "../src/video"
import { decoderStalled, DECODER_STALL } from "./test-helpers"

// WinMain.cpp, "Test-only input (#767)".
const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_INPUT_RESET = 0
const TEST_VIDEO_OUTPUT_LOST = 6
const TEST_VIDEO_OUTPUT_DEVICE = 7

const canSend = magerie._sendNativeMessageForTests?.(0, 0, 0) === true
const canHoldMix = magerie.video?._holdOutputMixAtFadeForTests?.(-1) === true

function testInput(op: number, lParam = 0): void {
    expect(magerie._sendNativeMessageForTests(WM_MAGERIE_TEST_INPUT, op, lParam)).toBe(true)
}

const DUR = 2

function fixturePath(name: string): string {
    return repoPath(`js/tests/fixtures/video/${name}`)
}
const tonePath = () => fixturePath("tiny-tone.m4a")

function toneDescriptor(path: string, guid: string): string {
    const desc: VideoCompositionDesc = {
        width: 64, height: 48, fps: 8, duration: DUR,
        tracks: [{ kind: "audio", clips: [{ kind: "audio", sourceRef: { path, guid }, timelineStart: 0, duration: DUR, sourceIn: 0, speed: 1 }] }],
    }
    return JSON.stringify(desc)
}

const status = (sid: string) => magerie.video.getStatus(sid)!
const streamOpen = (sid: string) => status(sid).outputVolume !== undefined

/** Tick the engine the way the app's frame loop does, for `ms`. */
async function run(ms: number): Promise<void> {
    const start = Date.now()
    while (Date.now() - start < ms) { advanceFrames(1); await wallSleep(4) }
}

/** Tick until `cond` holds or `ms` pass; whether it held. */
async function until(cond: () => boolean, ms: number): Promise<boolean> {
    const start = Date.now()
    while (!cond() && Date.now() - start < ms) await run(10)
    return cond()
}

/** Playing, and the clock moves past where it was. */
async function clockRuns(sid: string): Promise<boolean> {
    const from = status(sid).time
    // A looping 2 s clip: compare across a wrap too.
    return until(() => status(sid).playing && Math.abs(status(sid).time - from) > 0.05, 3000)
}

describeIf(canSend, "Win32: video sound output after a sleep, a wake and a lost device (#762)", () => {
    afterEach(() => {
        testInput(TEST_INPUT_RESET)
    })

    test("a sleep closes the sound stream once it is quiet; the play after the wake opens the default device again", async () => {
        const path = tonePath()
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(toneDescriptor(path, "g-win-out-sleep"))
        try {
            magerie.video.setLooping(sid, true)
            magerie.video.play(sid)
            // Liveness: the session plays through an open stream.
            expect(await clockRuns(sid)).toBe(true)
            expect(`stream open while playing: ${streamOpen(sid)}`).toBe("stream open while playing: true")

            expect(magerie.video._postSystemSleepForTests(true)).toBe(true)
            expect(status(sid).playing).toBe(false)
            expect(`stream closed after the sleep: ${await until(() => !streamOpen(sid), 2000)}`)
                .toBe("stream closed after the sleep: true")

            // The wake reads no device: that waits for a play.
            expect(magerie.video._postSystemSleepForTests(false)).toBe(true)
            await run(300)
            expect(`stream open after the wake, before a play: ${streamOpen(sid)}`)
                .toBe("stream open after the wake, before a play: false")

            magerie.video.play(sid)
            expect(`stream opened by the play: ${await until(() => streamOpen(sid), 3000)}`)
                .toBe("stream opened by the play: true")
            expect(await clockRuns(sid)).toBe(true)
        } finally {
            magerie.video.destroySession(sid)
        }
    })

    test("a device lost mid-play with no other output: the clock runs on, and the next play opens the device again", async () => {
        const path = tonePath()
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(toneDescriptor(path, "g-win-out-nodevice"))
        try {
            magerie.video.setLooping(sid, true)
            magerie.video.play(sid)
            expect(await clockRuns(sid)).toBe(true)
            expect(`stream open while playing: ${streamOpen(sid)}`).toBe("stream open while playing: true")

            testInput(TEST_VIDEO_OUTPUT_DEVICE, 0)
            testInput(TEST_VIDEO_OUTPUT_LOST)
            expect(`stream closed once its device was lost: ${await until(() => !streamOpen(sid), 2000)}`)
                .toBe("stream closed once its device was lost: true")
            // No sound, but the picture's clock does not stall.
            expect(await clockRuns(sid)).toBe(true)

            // A device again: it is read at the next play, not mid-play.
            testInput(TEST_VIDEO_OUTPUT_DEVICE, 1)
            await run(300)
            expect(`stream open before the next play: ${streamOpen(sid)}`).toBe("stream open before the next play: false")

            magerie.video.pause(sid)
            magerie.video.play(sid)
            expect(`stream opened by the next play: ${await until(() => streamOpen(sid), 3000)}`)
                .toBe("stream opened by the next play: true")
            expect(await clockRuns(sid)).toBe(true)
        } finally {
            magerie.video.destroySession(sid)
        }
    })

    test("a device lost mid-play is replaced by the default one, and playback goes on", async () => {
        // The replacement itself is not visible from here (the new stream
        // reports the same volume); this pins that the path through it keeps
        // playing and ends with a stream open.
        const path = tonePath()
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(toneDescriptor(path, "g-win-out-lost"))
        try {
            magerie.video.setLooping(sid, true)
            magerie.video.play(sid)
            expect(await clockRuns(sid)).toBe(true)

            testInput(TEST_VIDEO_OUTPUT_LOST)
            await run(500)
            expect(status(sid).playing).toBe(true)
            expect(await clockRuns(sid)).toBe(true)
            expect(`stream open after the replacement: ${await until(() => streamOpen(sid), 2000)}`)
                .toBe("stream open after the replacement: true")
        } finally {
            magerie.video.destroySession(sid)
        }
    })
}, { platformGated: magerie.platform !== "windows" })

// At normal priority, under heavy CPU load (a build, a big export) the output
// thread woke up to tens of ms late, and the mix, waiting on Media
// Foundation's own work queues, fell behind until the device ran dry (#776).
// The queues are registered only while sound plays: the registration is
// process-wide.
describeIf(canHoldMix, "Win32: the video sound threads run at MMCSS priority (#776)", () => {
    test("while a session plays, its output and mix threads are registered, and the output keeps the device fed", async () => {
        const path = tonePath()
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(toneDescriptor(path, "g-win-out-mmcss"))
        try {
            magerie.video.setLooping(sid, true)
            magerie.video.play(sid)
            if (!(await until(() => streamOpen(sid), 3000))) return skip(missing("audio-out"))
            expect(await clockRuns(sid)).toBe(true)
            magerie.video._outputStatsForTests(sid, true)
            await run(300)
            const st = magerie.video._outputStatsForTests(sid, false)!
            // Liveness: the output thread fed the device through those 300 ms.
            expect(`output wakes: ${st.wakes > 0} (${st.wakes}, period ${st.periodMs} ms)`)
                .toBe(`output wakes: true (${st.wakes}, period ${st.periodMs} ms)`)
            expect(`MMCSS: output ${st.mmcssOutput}, mix ${st.mmcssMix}`).toBe("MMCSS: output true, mix true")
        } finally {
            magerie.video.destroySession(sid)
        }
    })

    test("Media Foundation's work queues are at MMCSS while a session's sound output is open, paused too, until the last one goes", async () => {
        const path = tonePath(), silentPath = fixturePath("tiny.mp4")
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        magerie.video.setPlaybackClockMs(null)
        // The registration is process-wide, a share per open output pass. A
        // session with no sound has no output and holds none, so it reads the
        // registration after the others are gone.
        const silent: VideoCompositionDesc = {
            width: 64, height: 48, fps: 8, duration: DUR,
            tracks: [{ clips: [{ sourceRef: { path: silentPath, guid: "g-win-out-mmcss-probe", hasAudio: false }, timelineStart: 0, duration: DUR, sourceIn: 0, speed: 1, audioEnabled: false }] }],
        }
        const probe = magerie.video.createSession(JSON.stringify(silent))
        const queues = () => magerie.video._outputStatsForTests(probe, false)!.mmcssMediaQueues
        let a = "", b = ""
        try {
            // Liveness: an earlier test's session gives its share back as its
            // threads exit, so wait for that first, or a leftover share passes
            // the first claim below for free.
            expect(`MF queues released before the test: ${await until(() => !queues(), 3000)}`)
                .toBe("MF queues released before the test: true")
            a = magerie.video.createSession(toneDescriptor(path, "g-win-out-mmcss-mf-a"))
            b = magerie.video.createSession(toneDescriptor(path, "g-win-out-mmcss-mf-b"))
            if (!(await until(() => streamOpen(a) && streamOpen(b), 3000))) return skip(missing("audio-out"))
            // Taken when the output opens, so the sources open boosted and a
            // play finds the registration settled.
            expect(`MF queues at MMCSS before any play: ${await until(queues, 2000)}`)
                .toBe("MF queues at MMCSS before any play: true")

            magerie.video.setLooping(a, true)
            magerie.video.play(a)
            expect(await clockRuns(a)).toBe(true)
            expect(`MF queues at MMCSS while playing: ${queues()}`).toBe("MF queues at MMCSS while playing: true")
            magerie.video.pause(a)
            await run(500)
            expect(`MF queues held through a pause: ${queues()}`).toBe("MF queues held through a pause: true")

            // One of two going keeps them: b's share holds. A teardown's
            // share comes back well inside this wait (the release below).
            magerie.video.destroySession(a)
            expect(`MF queues released with b's output still open: ${await until(() => !queues(), 1500)}`)
                .toBe("MF queues released with b's output still open: false")

            magerie.video.destroySession(b)
            expect(`MF queues released after the last output goes: ${await until(() => !queues(), 2000)}`)
                .toBe("MF queues released after the last output goes: true")
        } finally {
            if (a) magerie.video.destroySession(a)
            if (b) magerie.video.destroySession(b)
            magerie.video.destroySession(probe)
        }
    })
}, { platformGated: magerie.platform !== "windows" })

// The golden path's bar for a pause (scripts/golden-path.mjs, step 1b): the
// sharpest second difference near the edge under 10x the tone's own.
const PAUSE_BAR = 10

/** The sharpest second difference in `samples`, against the 99th percentile
 *  of the stretch before the fade (the tone's own), as golden-path.mjs reads
 *  a pause. */
function pauseStep(samples: number[], fadeFrames: number): number {
    const d2 = (i: number) => Math.abs(samples[i] - 2 * samples[i - 1] + samples[i - 2])
    const own: number[] = []
    for (let i = 2; i < samples.length - fadeFrames; i++) own.push(d2(i))
    own.sort((a, b) => a - b)
    const base = own[Math.floor(own.length * 0.99)] || 1
    let worst = 0
    for (let i = 2; i < samples.length; i++) worst = Math.max(worst, d2(i))
    // Past the last sample the output is silent: the step from it to 0.
    const n = samples.length
    worst = Math.max(worst, Math.abs(0 - 2 * samples[n - 1] + samples[n - 2]), Math.abs(samples[n - 1]))
    return worst / base
}

describeIf(canHoldMix, "Win32: a pause fades the video sound out over the full 5 ms, even with the mix behind", () => {
    for (const held of [16, 0]) {
        test(`with ${held} frames mixed ahead at the pause, the fade is full length and does not click`, async () => {
            const path = tonePath()
            if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
            magerie.video.setPlaybackClockMs(null)
            const sid = magerie.video.createSession(toneDescriptor(path, `g-win-out-fade-${held}`))
            try {
                // Held from the start, so the output records what it writes;
                // only a fade-out uses the hold.
                expect(magerie.video._holdOutputMixAtFadeForTests(held)).toBe(true)
                magerie.video.setLooping(sid, true)
                magerie.video.play(sid)
                if (!(await until(() => streamOpen(sid), 3000))) return skip(missing("audio-out"))
                expect(await clockRuns(sid)).toBe(true)
                await run(300)

                magerie.video.pause(sid)
                expect(await until(() => magerie.video._lastOutputFadeForTests(sid) !== null, 2000)).toBe(true)
                const fade = magerie.video._lastOutputFadeForTests(sid)!
                // Liveness: the fade followed 20 ms of the tone (the 440 Hz
                // tone peaks well above silence).
                const before = fade.samples.slice(0, fade.samples.length - fade.frames)
                expect(`tone before the fade: ${before.length >= fade.rate / 50 && Math.max(...before.map(Math.abs)) > 0.01}`)
                    .toBe("tone before the fade: true")

                // Liveness: the mix was behind when the fade began.
                expect(`behind at the fade: ${fade.mixedAtFade >= 0 && fade.mixedAtFade <= held} (${fade.mixedAtFade} mixed ahead)`)
                    .toBe(`behind at the fade: true (${fade.mixedAtFade} mixed ahead)`)
                expect(`fade frames: ${fade.frames} of ${fade.fadeFrames} (queued ${fade.queuedMs} ms)`)
                    .toBe(`fade frames: ${fade.fadeFrames} of ${fade.fadeFrames} (queued ${fade.queuedMs} ms)`)
                const step = pauseStep(fade.samples, fade.frames)
                expect(`step under ${PAUSE_BAR}x the tone's own: ${step < PAUSE_BAR} (${step.toFixed(1)}x)`)
                    .toBe(`step under ${PAUSE_BAR}x the tone's own: true (${step.toFixed(1)}x)`)
            } finally {
                magerie.video._holdOutputMixAtFadeForTests(-1)
                magerie.video.destroySession(sid)
            }
        })
    }
}, { platformGated: magerie.platform !== "windows" })

// The 2 s, 8 fps clip golden-path loops (its 440 Hz tone's AAC priming is
// signalled by an edit list), as an audio clip.
function loopDescriptor(path: string, guid: string): string {
    const desc: VideoCompositionDesc = {
        width: 64, height: 48, fps: 8, duration: DUR,
        tracks: [{ kind: "audio", clips: [{ kind: "audio", sourceRef: { path, guid }, timelineStart: 0, duration: DUR, sourceIn: 0, speed: 1 }] }],
    }
    return JSON.stringify(desc)
}

/** Spin (no timers, no ticks: the output and its clock run on their own
 *  threads) until the session clock is at `target` (within 1.5 ms), or `ms`
 *  pass. Returns the estimate it paused at, or null. The clock follows the
 *  device in ~10 ms steps (measured: it read only x.xx0), so between steps the
 *  time is the last step plus the wall time since it, which needs one step
 *  seen first. With `standMs`, a clock that has not moved for that long gives
 *  up early (null): it is waiting for a tick (reachClock). With `loopDur`, the
 *  estimate runs on across the wrap, as a looping clock does: the steps keep
 *  one phase through a resume's passes (a pass is 200 of them), so a point
 *  just after the wrap that no step lands near would never be reached. A
 *  clock standing at the end (a step AT the duration) is not running, so it
 *  is not carried over. */
function spinToClock(sid: string, target: number, ms: number, opts: { standMs?: number, loopDur?: number } = {}): number | null {
    const standMs = opts.standMs ?? Infinity
    const loopDur = opts.loopDur ?? Infinity
    const start = Date.now()
    const end = start + ms
    let lastV = status(sid).time
    let lastW = -1
    while (Date.now() < end) {
        const v = status(sid).time
        const w = Date.now()
        if (v !== lastV) { lastV = v; lastW = w }
        if (w - (lastW < 0 ? start : lastW) > standMs) return null
        if (lastW < 0) continue
        let est = lastV + Math.min(w - lastW, 12) / 1000
        if (est >= loopDur && lastV < loopDur - 1e-6) est -= loopDur
        if (est >= target && est < target + 0.0015) return est
    }
    return null
}

/** spinToClock until the clock lands on `target`, a pass at a time, within
 *  `budgetMs`; with the clock it paused at and how many passes it took, or
 *  null. Between passes it ticks, so a clock that stands waits only for the
 *  next tick: when the sound does not start in time (a device lost and
 *  reopened under load, and the clock goes on without it, #1099) the clock
 *  stops at the end of the pass and only Tick wraps it, and a spin never
 *  ticks. Without the tick, every point after one such stop is missed.
 *  A tick also takes the next pass after one the spin was descheduled across.
 *  A point a clock never reaches in the budget is still null. */
async function reachClock(sid: string, target: number, budgetMs: number): Promise<{ at: number | null, tries: number, clock: number }> {
    const dur = status(sid).duration
    const deadline = Date.now() + budgetMs
    let tries = 0
    while (Date.now() < deadline) {
        tries++
        // One pass and a margin; a clock that stands 100 ms (ten of its
        // steps) is waiting for the tick below.
        const at = spinToClock(sid, target, Math.min(dur * 1000 + 500, Math.max(0, deadline - Date.now())), { standMs: 100, loopDur: dur })
        if (at !== null) return { at, tries, clock: at }
        await run(30)
    }
    return { at: null, tries, clock: status(sid).time }
}

/** A fade's content: equal for two pauses that landed in the same place. */
const fadeSig = (sid: string) => {
    const f = magerie.video._lastOutputFadeForTests(sid)
    return f ? `${f.frames}/${f.mixedAtFade}/${f.queuedMs}/${f.samples.join(",")}` : ""
}

/** How many fades the session has recorded: a new fade moves it even when its
 *  content repeats one before it (#1039). */
const fadeSeq = (sid: string) => magerie.video._lastOutputFadeForTests(sid)?.seq ?? 0

describeIf(canHoldMix, "Win32: a pause at the loop wrap fades the video sound out without a click", () => {
    test("paused at points from 45 ms before the wrap to just after it, each fade is full and does not click", { timeout: 240000 }, async () => {
        const path = fixturePath("tone-loop-aac.mp4")
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(loopDescriptor(path, "g-win-out-wrap"))
        // A hold larger than anything mixed holds nothing back: it only
        // records each fade.
        expect(magerie.video._holdOutputMixAtFadeForTests(1 << 30)).toBe(true)
        try {
            magerie.video.setLooping(sid, true)
            magerie.video.play(sid)
            if (!(await until(() => streamOpen(sid), 3000))) return skip(missing("audio-out"))
            expect(await clockRuns(sid)).toBe(true)
            const dur = status(sid).duration
            expect(dur).toBeGreaterThan(1.5)
            const results: string[] = []
            const clicks: string[] = []
            const seen = new Set<string>()
            // ms before the wrap (negative: after it), every 3 ms.
            const points: number[] = []
            for (let before = 45; before >= -9; before -= 3) points.push(before)
            for (const before of points) {
                const target = before > 0 ? dur - before / 1000 : -before / 1000
                // Wait for the point: a pass at a time, at most four.
                const seq0 = fadeSeq(sid)
                const reach = await reachClock(sid, target, dur * 4000 + 1000)
                if (reach.at === null) {
                    results.push(`${before}ms: missed (${reach.tries} passes, clock at ${reach.clock.toFixed(3)})`)
                    // A clock that stood: the next point starts from a play.
                    magerie.video.pause(sid)
                    magerie.video.play(sid)
                    expect(await clockRuns(sid)).toBe(true)
                    continue
                }
                const at = reach.at
                const tries = reach.tries > 1 ? `, pass ${reach.tries}` : ""
                magerie.video.pause(sid)
                // The output fades at its next wake, at the next write, so it
                // pauses in ~10 ms steps. A point 3 ms after the last one
                // can pause before the replayed sound reaches the output:
                // nothing new plays, so no fade is recorded (seq stays) and
                // the last one, measured already, is still there (#1039).
                const landed = await until(() => fadeSeq(sid) !== seq0, 2000)
                const fade = magerie.video._lastOutputFadeForTests(sid)
                if (!landed && fade && seen.has(fadeSig(sid))) { results.push(`${before}ms: no new sound to fade`) } else if (!landed || !fade) { results.push(`${before}ms: no fade`); clicks.push(`${before}ms: no fade recorded`) } else {
                    seen.add(fadeSig(sid))
                    const step = pauseStep(fade.samples, fade.frames)
                    const line = `${before}ms (clock ${at.toFixed(3)}${tries}): ${step.toFixed(1)}x, fade ${fade.frames}/${fade.fadeFrames}, queued ${fade.queuedMs} ms`
                    results.push(line)
                    if (!(step < PAUSE_BAR) || fade.frames !== fade.fadeFrames) clicks.push(line)
                }
                magerie.video.play(sid)
                expect(await clockRuns(sid)).toBe(true)
            }
            // Liveness: every point was reached (each is a place a pause can
            // land, so a missed one is a fade not measured), and the pauses
            // landed in at least 4 places around the wrap.
            console.log(`[loop-wrap sweep] ${results.join("; ")}`)
            const missed = results.filter(r => r.includes(": missed"))
            expect(`points missed: ${missed.length ? missed.join("; ") : "none"} (all: ${results.join("; ")})`)
                .toBe(`points missed: none (all: ${results.join("; ")})`)
            expect(`distinct fades: ${seen.size >= 4} (${seen.size})`).toBe(`distinct fades: true (${seen.size})`)
            expect(`clicks at the wrap: ${clicks.length ? clicks.join("; ") : "none"} (all: ${results.join("; ")})`)
                .toBe(`clicks at the wrap: none (all: ${results.join("; ")})`)
        } finally {
            magerie.video._holdOutputMixAtFadeForTests(-1)
            magerie.video.destroySession(sid)
        }
    })
}, { platformGated: magerie.platform !== "windows" })

describeIf(canHoldMix, "Win32: the first loop wrap after a resume mid-pass joins without a click", () => {
    test("resumed from 16 points in a pass's last half second, the wrap after each does not click", { timeout: 150000 }, async () => {
        const path = fixturePath("tone-loop-aac.mp4")
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(loopDescriptor(path, "g-win-out-resume-wrap"))
        // Record only (above).
        expect(magerie.video._holdOutputMixAtFadeForTests(1 << 30)).toBe(true)
        try {
            magerie.video.setLooping(sid, true)
            const dur = DUR
            // The pause lands ~24 ms before the wrap on the clock; the fade
            // starts at the next output wake, a queue (~30 ms) later in the
            // sound, so the join sits in the fade's 20 ms of lead-in.
            const PAUSE_BEFORE = 0.024
            const results: string[] = []
            const clicks: string[] = []
            let joinsInside = 0
            // From the start first (the join a steady loop plays, ~5x), then
            // 16 resumes 21.3 ms apart: about one AAC packet (23.2 ms) each,
            // so each restarts the resampler at a different fraction of a
            // 48 kHz frame.
            const starts = [0, ...Array.from({ length: 16 }, (_, i) => dur - 0.45 + i * 0.0213)]
            let first = true
            // One resume from `start`, paused just before the wrap. Every try's
            // click goes into `clicks`; null when the stream never opened.
            const resume = async (start: number, label: string): Promise<{ line: string, inside: boolean } | null> => {
                const seq0 = fadeSeq(sid)
                magerie.video.seek(sid, start)
                magerie.video.play(sid)
                if (first) {
                    first = false
                    if (!(await until(() => streamOpen(sid), 3000))) return null
                }
                const at = spinToClock(sid, dur - PAUSE_BEFORE, 3000)
                if (at === null) {
                    magerie.video.pause(sid)
                    await until(() => fadeSeq(sid) !== seq0, 2000)
                    return { line: `${label}: missed`, inside: false }
                }
                magerie.video.pause(sid)
                // A retry from the same start can fade to the same samples: seq,
                // not the content, says a new fade landed.
                const landed = await until(() => fadeSeq(sid) !== seq0, 2000)
                const fade = magerie.video._lastOutputFadeForTests(sid)
                if (!landed || !fade) { clicks.push(`${label}: no fade recorded`); return { line: `${label}: no fade`, inside: false } }
                const step = pauseStep(fade.samples, fade.frames)
                // Where the sharpest step is: ms before the fade starts.
                let worst = 0, worstAt = 0
                for (let i = 2; i < fade.samples.length; i++) {
                    const v = Math.abs(fade.samples[i] - 2 * fade.samples[i - 1] + fade.samples[i - 2])
                    if (v > worst) { worst = v; worstAt = i }
                }
                const msBefore = ((fade.samples.length - fade.frames - worstAt) * 1000 / fade.rate).toFixed(1)
                // The fade starts at the next output wake (0-10 ms after the
                // pause), a queue later in the sound: the join is that far
                // before it, and the lead-in is 20 ms.
                const joinMs = (at - dur) * 1000 + fade.queuedMs
                const line = `${label} (paused at ${at.toFixed(3)}): ${step.toFixed(1)}x, ${msBefore} ms before the fade (join ${joinMs.toFixed(0)}-${(joinMs + 10).toFixed(0)}), queued ${fade.queuedMs} ms`
                if (!(step < PAUSE_BAR) || fade.frames !== fade.fadeFrames) clicks.push(line)
                return { line, inside: joinMs >= 0 && joinMs + 10 <= 20 }
            }
            for (const start of starts) {
                let r = await resume(start, `from ${start.toFixed(4)}`)
                if (!r) return skip(missing("audio-out"))
                // A retry only re-takes the precondition, the join inside the
                // lead-in: a queue of 20 or 40 ms instead of 30 puts it outside,
                // a blip under load that the next try rarely repeats (#1039).
                // Every try's click is still asserted, so a retry hides none.
                for (let retry = 1; start > 0 && !r.inside && r.line.endsWith("ms") && retry <= 2; retry++) {
                    r = (await resume(start, `from ${start.toFixed(4)} try ${retry + 1}`)) ?? r
                }
                results.push(r.line)
                if (start > 0 && r.inside) joinsInside++
            }
            if (decoderStalled(sid)) return skip(DECODER_STALL)
            // Liveness: the resumes ran and paused past the join.
            expect(`resumes measured: ${results.filter(r => r.endsWith("ms")).length >= starts.length - 3} (${results.join("; ")})`)
                .toBe(`resumes measured: true (${results.join("; ")})`)
            expect(`joins inside the lead-in: ${joinsInside >= 10} (${joinsInside} of 16: ${results.join("; ")})`)
                .toBe(`joins inside the lead-in: true (${joinsInside} of 16: ${results.join("; ")})`)
            expect(`clicks at the wrap after a resume: ${clicks.length ? clicks.join("; ") : "none"} (all: ${results.join("; ")})`)
                .toBe(`clicks at the wrap after a resume: none (all: ${results.join("; ")})`)
        } finally {
            magerie.video._holdOutputMixAtFadeForTests(-1)
            magerie.video.destroySession(sid)
        }
    })
}, { platformGated: magerie.platform !== "windows" })

// And where the loop join's head is loaded (#800). The mix reads the loop's
// other end across a looping clip's join (#787), from a head decoded by a
// second reader. It used to load lazily, the first time the mix came within
// the kernel's half-width of the clip's out point: on the mix thread, inside
// a 10 ms chunk, 94 ms measured cold. It now loads when the mix opens, before
// the output can start, so no wrap opens a reader.
const canJoinStats = magerie.video?._joinHeadStatsForTests?.() != null

describeIf(canJoinStats, "Win32: a looping clip's join head loads when the sound opens, not at the first wrap (#800)", () => {
    test("a fresh looping session plays across its first wrap with no join-head load inside the mix", { timeout: 20000 }, async () => {
        const path = fixturePath("tone-loop-aac.mp4")
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        magerie.video.setPlaybackClockMs(null)
        const before = magerie.video._joinHeadStatsForTests()!
        const sid = magerie.video.createSession(loopDescriptor(path, "g-win-out-joinhead"))
        try {
            magerie.video.setLooping(sid, true)
            magerie.video.play(sid)
            if (!(await until(() => streamOpen(sid), 3000))) return skip(missing("audio-out"))
            // Liveness: the clock reaches the last half second, then wraps.
            const dur = status(sid).duration
            expect(dur).toBeGreaterThan(1.5)
            let nearEnd = false
            const wrapped = await until(() => {
                const t = status(sid).time
                if (t > dur - 0.5) nearEnd = true
                return nearEnd && t < 1.0
            }, 8000)
            expect(`crossed the first wrap: ${wrapped}`).toBe("crossed the first wrap: true")
            const after = magerie.video._joinHeadStatsForTests()!
            const atOpen = after.loadsAtOpen - before.loadsAtOpen
            const inMix = after.loadsInMix - before.loadsInMix
            const timing = `preload ${after.preloadLastMs.toFixed(2)} ms (slowest ${after.preloadMaxMs.toFixed(2)}), slowest wrap chunk ${after.wrapChunkMaxMs.toFixed(2)} ms`
            console.log(`[#800] ${timing}`)
            expect(`loaded at open: ${atOpen >= 1}, inside the mix: ${inMix} (${timing})`)
                .toBe(`loaded at open: true, inside the mix: 0 (${timing})`)
        } finally {
            magerie.video.destroySession(sid)
        }
    })
}, { platformGated: magerie.platform !== "windows" })
