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
import { PAUSE_BAR, pauseStep, readPause, toneOf, type Tone } from "./pause-fade"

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
                // Mid-pass, so the sound before the fade holds no join.
                const step = pauseStep(fade, toneOf(fade))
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
 *  is not carried over. With `once`, the first time past the target ends it
 *  (null): the next pass is another sound. `widthMs` is how far past the
 *  target still counts. `look` is filled with why it missed, in numbers. */
function spinToClock(sid: string, target: number, ms: number,
    opts: { standMs?: number, loopDur?: number, once?: boolean, widthMs?: number, look?: { miss: string } } = {}): number | null {
    const standMs = opts.standMs ?? Infinity
    const loopDur = opts.loopDur ?? Infinity
    const width = (opts.widthMs ?? 1.5) / 1000
    const start = Date.now()
    const end = start + ms
    let lastV = status(sid).time
    let lastW = -1
    // The looks on each side of the target, and the longest wait between two
    // looks: a process that slept across it, or a clock that jumped it.
    let prevEst = lastV, prevW = start, slept = 0, step = 0, passed = ""
    const missed = (how: string) => {
        if (opts.look) opts.look.miss = `${how}${passed}, longest ${slept} ms between looks, longest clock step ${(step * 1000).toFixed(1)} ms`
        return null
    }
    while (Date.now() < end) {
        const v = status(sid).time
        const w = Date.now()
        slept = Math.max(slept, w - prevW)
        if (v !== lastV) { if (lastW >= 0) step = Math.max(step, v - lastV); lastV = v; lastW = w }
        if (w - (lastW < 0 ? start : lastW) > standMs) return missed(`clock stood at ${v.toFixed(3)}`)
        if (lastW >= 0) {
            let est = lastV + Math.min(w - lastW, 12) / 1000
            if (est >= loopDur && lastV < loopDur - 1e-6) est -= loopDur
            if (est >= target && est < target + width) return est
            const wrapped = est < prevEst - 0.5
            if (wrapped ? prevEst < target || est > target : prevEst < target && est > target) {
                passed = `, went ${prevEst.toFixed(4)} to ${est.toFixed(4)} in ${w - prevW} ms past ${target.toFixed(4)}`
                if (opts.once) return missed("passed")
            }
            prevEst = est
        }
        prevW = w
    }
    return missed(`not in ${ms} ms, clock at ${lastV.toFixed(3)}`)
}

/** spinToClock until the clock lands on `target`, a pass at a time, within
 *  `budgetMs`; with the clock it paused at and how many passes it took, or
 *  null and the last pass's numbers. Between passes it ticks, so a clock that
 *  stands waits only for the next tick: when the sound does not start in time (a device lost and
 *  reopened under load, and the clock goes on without it, #1099) the clock
 *  stops at the end of the pass and only Tick wraps it, and a spin never
 *  ticks. Without the tick, every point after one such stop is missed.
 *  A tick also takes the next pass after one the spin was descheduled across.
 *  A point a clock never reaches in the budget is still null. */
async function reachClock(sid: string, target: number, budgetMs: number): Promise<{ at: number | null, tries: number, miss: string }> {
    const dur = status(sid).duration
    const deadline = Date.now() + budgetMs
    const look = { miss: "" }
    let tries = 0
    while (Date.now() < deadline) {
        tries++
        // One pass and a margin; a clock that stands 100 ms (ten of its
        // steps) is waiting for the tick below.
        const at = spinToClock(sid, target, Math.min(dur * 1000 + 500, Math.max(0, deadline - Date.now())), { standMs: 100, loopDur: dur, look })
        if (at !== null) return { at, tries, miss: "" }
        await run(30)
    }
    return { at: null, tries, miss: `${tries} passes, the last: ${look.miss}` }
}

/** A fade's content: equal for two pauses that landed in the same place. */
const fadeSig = (f: { frames: number, mixedAtFade: number, queuedMs: number, samples: number[] }) =>
    `${f.frames}/${f.mixedAtFade}/${f.queuedMs}/${f.samples.join(",")}`

/** How many fades the session has recorded: a new fade moves it even when its
 *  content repeats one before it (#1039). */
const fadeSeq = (sid: string) => magerie.video._lastOutputFadeForTests(sid)?.seq ?? 0

/** A pause that recorded no fade, with its numbers: how often the output fed
 *  the device since the last look at its stats, and whether its stream is
 *  open. Fed and no fade is a cut. */
function noFade(sid: string): string {
    const st = magerie.video._outputStatsForTests(sid, false)
    return `no fade recorded in 2 s (${st ? st.wakes : "no"} output wakes before it, stream ${streamOpen(sid) ? "open" : "closed"})`
}

/** Wait until a pause's sound has stopped for good: the output gives its last
 *  sound at most 300 ms to play out (kDrainLimit), so a play after this starts
 *  afresh. A play sooner than that is #1540, which has its own case below. */
const soundStopped = () => run(400)

/** The tone's own values, from a pause in the middle of a pass: the fades the
 *  two sweeps below measure hold the loop's join, so they are no measure of
 *  the tone themselves (pause-fade.ts, #1536). Leaves the session playing;
 *  `why` says what went wrong, with its numbers, or "ok". */
async function midPassTone(sid: string): Promise<{ tone: Tone, why: string }> {
    const none: Tone = { step: 1, peak: 0 }
    const seq0 = fadeSeq(sid)
    const reach = await reachClock(sid, DUR / 2, DUR * 4000 + 1000)
    if (reach.at === null) return { tone: none, why: `never paused at ${DUR / 2} s: ${reach.miss}` }
    magerie.video.pause(sid)
    const landed = await until(() => fadeSeq(sid) !== seq0, 2000)
    const fade = magerie.video._lastOutputFadeForTests(sid)
    const why = landed && fade ? "ok" : noFade(sid)
    await soundStopped()
    magerie.video.play(sid)
    if (why !== "ok" || !fade) return { tone: none, why }
    if (!(await clockRuns(sid))) return { tone: none, why: `the clock stands at ${status(sid).time.toFixed(3)} after the replay` }
    const tone = toneOf(fade)
    return { tone, why: tone.peak > 0.01 ? "ok" : `its peak is ${tone.peak.toFixed(4)}` }
}

// Known fault #1540: a play while the last pause's sound still plays out (up
// to about 40 ms after that pause) leaves the output half stopped, and the
// next pause cuts the sound with no fade. Only that pause is forgiven, and it
// is printed; the fix's branch asserts it.
const QUICK_REPLAY_MS = 40

describeIf(canHoldMix, "Win32: pauses around a quick replay fade the video sound out", () => {
    test("paused, played at once and paused again: only the pause after a replay within 40 ms may miss its fade (#1540)", { timeout: 90000 }, async () => {
        const path = fixturePath("tone-loop-aac.mp4")
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        magerie.video.setPlaybackClockMs(null)
        const sid = magerie.video.createSession(loopDescriptor(path, "g-win-out-replay"))
        // Record only: a hold larger than anything mixed holds nothing back.
        expect(magerie.video._holdOutputMixAtFadeForTests(1 << 30)).toBe(true)
        try {
            magerie.video.setLooping(sid, true)
            magerie.video.play(sid)
            if (!(await until(() => streamOpen(sid), 3000))) return skip(missing("audio-out"))
            expect(await clockRuns(sid)).toBe(true)
            const { tone, why } = await midPassTone(sid)
            expect(`the tone mid-pass: ${why}`).toBe("the tone mid-pass: ok")
            const bad: string[] = []
            const known: string[] = []
            let quick = 0
            for (let round = 1; round <= 8 && quick < 4; round++) {
                const reach = await reachClock(sid, 0.5, DUR * 4000 + 1000)
                if (reach.at === null) { bad.push(`round ${round}: never at 0.5 s: ${reach.miss}`); break }
                // The sound before this pause started afresh: no fade is red.
                const seq0 = fadeSeq(sid)
                const t0 = Date.now()
                magerie.video.pause(sid)
                while (fadeSeq(sid) === seq0 && Date.now() - t0 < 2000) { /* the output runs on its own thread */ }
                const first = magerie.video._lastOutputFadeForTests(sid)
                if (fadeSeq(sid) === seq0 || !first) { bad.push(`round ${round}, first pause: ${noFade(sid)}`); break }
                const read1 = readPause(first, tone)
                if (read1.bad || first.frames !== first.fadeFrames) bad.push(`round ${round}, first pause: ${read1.text}, fade ${first.frames}/${first.fadeFrames}`)
                magerie.video._outputStatsForTests(sid, true)
                // Too late for a quick replay (this process slept): then a
                // settled one, whose pause must fade.
                const gap = Date.now() - t0
                const isQuick = gap <= QUICK_REPLAY_MS
                if (isQuick) quick++
                else await soundStopped()
                magerie.video.play(sid)

                const again = await reachClock(sid, 1.2, DUR * 4000 + 1000)
                if (again.at === null) { bad.push(`round ${round}: never at 1.2 s: ${again.miss}`); break }
                const seq1 = fadeSeq(sid)
                magerie.video.pause(sid)
                const landed2 = await until(() => fadeSeq(sid) !== seq1, 2000)
                const second = magerie.video._lastOutputFadeForTests(sid)
                const label = `round ${round}, ${isQuick ? `replayed ${gap} ms after the pause` : "replayed once stopped"} (${first.queuedMs} ms queued)`
                if (!landed2 || !second) {
                    (isQuick ? known : bad).push(`${label}: ${noFade(sid)}`)
                } else {
                    const read = readPause(second, tone)
                    if (read.bad || second.frames !== second.fadeFrames) bad.push(`${label}: ${read.text}, fade ${second.frames}/${second.fadeFrames}`)
                }
                await soundStopped()
                magerie.video.play(sid)
                expect(await clockRuns(sid)).toBe(true)
            }
            // A line that starts with "=" is shown by test.ps1 too.
            console.log(`=== KNOWN FAULT #1540: ${known.length} of ${quick} pauses after a replay within ${QUICK_REPLAY_MS} ms had no fade${known.length ? `: ${known.join("; ")}` : ""}`)
            expect(`other pauses that cut or clicked: ${bad.length ? bad.join("; ") : "none"}`).toBe("other pauses that cut or clicked: none")
        } finally {
            magerie.video._holdOutputMixAtFadeForTests(-1)
            magerie.video.destroySession(sid)
        }
    })
}, { platformGated: magerie.platform !== "windows" })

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
            const { tone, why } = await midPassTone(sid)
            expect(`the tone mid-pass: ${why}`).toBe("the tone mid-pass: ok")
            const missed: string[] = []
            const clicks: string[] = []
            const seen = new Set<string>()
            // ms before the wrap (negative: after it), every 3 ms.
            const points: number[] = []
            for (let before = 45; before >= -9; before -= 3) points.push(before)
            for (const before of points) {
                const target = before > 0 ? dur - before / 1000 : -before / 1000
                // Wait for the point: a pass at a time, at most four.
                const seq0 = fadeSeq(sid)
                magerie.video._outputStatsForTests(sid, true)
                const reach = await reachClock(sid, target, dur * 4000 + 1000)
                if (reach.at === null) {
                    missed.push(`${before}ms: missed (${reach.miss})`)
                    console.log(`[loop-wrap sweep] ${missed[missed.length - 1]}`)
                    // A clock that stood: the next point starts from a play.
                    magerie.video.pause(sid)
                    await soundStopped()
                    magerie.video.play(sid)
                    expect(await clockRuns(sid)).toBe(true)
                    continue
                }
                const at = reach.at
                const tries = reach.tries > 1 ? `, pass ${reach.tries}` : ""
                magerie.video.pause(sid)
                // The output fades at its next wake, at the next write, so it
                // pauses in ~10 ms steps, and two points can land in one
                // place: seq, not the content, says a new fade landed (#1039).
                // The sound started afresh after the last point (soundStopped)
                // and has played since, so a pause with no new fade cut it off.
                const landed = await until(() => fadeSeq(sid) !== seq0, 2000)
                const fade = magerie.video._lastOutputFadeForTests(sid)
                let line = `${before}ms (clock ${at.toFixed(3)}${tries}): `
                if (!landed || !fade) {
                    line += noFade(sid)
                    clicks.push(line)
                } else {
                    seen.add(fadeSig(fade))
                    const read = readPause(fade, tone)
                    line += `${read.text}, fade ${fade.frames}/${fade.fadeFrames}, queued ${fade.queuedMs} ms`
                    if (read.bad || fade.frames !== fade.fadeFrames) clicks.push(line)
                }
                console.log(`[loop-wrap sweep] ${line}`)
                await soundStopped()
                magerie.video.play(sid)
                expect(await clockRuns(sid)).toBe(true)
            }
            // Liveness: every point was reached (each is a place a pause can
            // land, so a missed one is a fade not measured), and the pauses
            // landed in at least 4 places around the wrap. Every point's own
            // line is in the log; a failure lists only the bad ones.
            expect(`points missed: ${missed.length ? missed.join("; ") : "none"}`).toBe("points missed: none")
            expect(`distinct fades: ${seen.size >= 4} (${seen.size})`).toBe(`distinct fades: true (${seen.size})`)
            expect(`clicks at the wrap: ${clicks.length ? clicks.join("; ") : "none"}`).toBe("clicks at the wrap: none")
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
            const unmeasured: string[] = []
            const outside: string[] = []
            const clicks: string[] = []
            let measured = 0
            let joinsInside = 0
            // The tone's own values first, from a pause mid-pass.
            magerie.video.play(sid)
            if (!(await until(() => streamOpen(sid), 3000))) return skip(missing("audio-out"))
            const { tone, why } = await midPassTone(sid)
            expect(`the tone mid-pass: ${why}`).toBe("the tone mid-pass: ok")
            // This pause's fade lands before the first resume reads the seq.
            const seqTone = fadeSeq(sid)
            magerie.video.pause(sid)
            await until(() => fadeSeq(sid) !== seqTone, 2000)
            // From the start first (the join a steady loop plays, ~7x), then
            // 16 resumes 21.3 ms apart: about one AAC packet (23.2 ms) each,
            // so each restarts the resampler at a different fraction of a
            // 48 kHz frame.
            const starts = [0, ...Array.from({ length: 16 }, (_, i) => dur - 0.45 + i * 0.0213)]
            // One resume from `start`, paused just before the wrap. Every try's
            // click goes into `clicks`. Only the first time past the point
            // counts: the pass after it follows a wrap, not a resume. The
            // point is 4 ms wide: where the join fell is worked out from the
            // clock and the queue below, so a pause a little later is as good.
            const resume = async (start: number, label: string): Promise<{ line: string, measured: boolean, inside: boolean }> => {
                const seq0 = fadeSeq(sid)
                magerie.video._outputStatsForTests(sid, true)
                magerie.video.seek(sid, start)
                magerie.video.play(sid)
                const look = { miss: "" }
                const at = spinToClock(sid, dur - PAUSE_BEFORE, 3000, { once: true, widthMs: 4, look })
                if (at === null) {
                    magerie.video.pause(sid)
                    await until(() => fadeSeq(sid) !== seq0, 2000)
                    return { line: `${label}: missed (${look.miss})`, measured: false, inside: false }
                }
                magerie.video.pause(sid)
                // A retry from the same start can fade to the same samples: seq,
                // not the content, says a new fade landed.
                const landed = await until(() => fadeSeq(sid) !== seq0, 2000)
                const fade = magerie.video._lastOutputFadeForTests(sid)
                if (!landed || !fade) {
                    const line = `${label} (paused at ${at.toFixed(3)}): ${noFade(sid)}`
                    clicks.push(line)
                    return { line, measured: false, inside: false }
                }
                const read = readPause(fade, tone)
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
                const line = `${label} (paused at ${at.toFixed(3)}): ${read.text}, ${msBefore} ms before the fade (join ${joinMs.toFixed(0)}-${(joinMs + 10).toFixed(0)}), queued ${fade.queuedMs} ms`
                if (read.bad || fade.frames !== fade.fadeFrames) clicks.push(line)
                return { line, measured: true, inside: joinMs >= 0 && joinMs + 10 <= 20 }
            }
            for (const start of starts) {
                // A retry only re-takes the precondition, a pause near the
                // point with the join inside the lead-in. A queue of 20 or
                // 40 ms instead of 30 puts the join outside, and a process
                // that slept past the point never pauses there: blips under
                // load that the next try rarely repeats (#1039). Every try's
                // click is still asserted, so a retry hides none.
                let r = { line: "", measured: false, inside: false }
                for (let attempt = 1; attempt <= 4; attempt++) {
                    r = await resume(start, `from ${start.toFixed(4)}${attempt > 1 ? ` try ${attempt}` : ""}`)
                    console.log(`[resume wrap] ${r.line}`)
                    if (r.measured && (r.inside || start === 0 || attempt >= 3)) break
                }
                if (r.measured) measured++
                else unmeasured.push(r.line)
                if (start > 0 && r.inside) joinsInside++
                else if (start > 0) outside.push(r.line)
            }
            if (decoderStalled(sid)) return skip(DECODER_STALL)
            // The clicks first, or a red liveness line below hides them. Every
            // try's own line is in the log; a failure lists only the bad ones.
            expect(`clicks at the wrap after a resume: ${clicks.length ? clicks.join("; ") : "none"}`)
                .toBe("clicks at the wrap after a resume: none")
            // Liveness: the resumes ran and paused past the join.
            const notMeasured = `${measured} of ${starts.length}, not measured: ${unmeasured.join("; ") || "none"}`
            expect(`resumes measured: ${measured >= starts.length - 3} (${notMeasured})`).toBe(`resumes measured: true (${notMeasured})`)
            const notInside = `${joinsInside} of 16, not inside: ${outside.join("; ") || "none"}`
            expect(`joins inside the lead-in: ${joinsInside >= 10} (${notInside})`).toBe(`joins inside the lead-in: true (${notInside})`)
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
