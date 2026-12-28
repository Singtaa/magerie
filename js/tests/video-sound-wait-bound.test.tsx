// #1099: a play waits for its sound half a second at most.
//
// A resume's clock waits at its anchor while the sound starts, so the sound
// and the picture start together (video-resume-clock). That wait had no end:
// a slow decoder (one Windows read is bounded at 2 s, #1094) held the picture
// at the start for all of it, and on the Mac a read that never returned held
// it for good. Past kSoundWaitMs the clock now goes without the sound, and
// the sound joins it once its read returns: on Windows the clock holds where
// it stood until the sound passes it, on the Mac the sound is read again at
// the running clock, ramping in. Either way the clock never steps back.
//
// The stall hook holds every audio read the way a stuck decoder does, until
// the test releases it.

import { describe, describeIf, test, expect, skip, settle, advanceFrames, wallSleep, repoPath, missing } from "./framework"
import type { VideoCompositionDesc } from "../src/video"

const DUR = 2
const SOUND_WAIT_MS = 500
// The clock moves a Tick or two after the wait, and a loaded box adds more.
// On the Mac it goes as every start goes, one output latency after (260 ms on
// the built-in speakers, more on a headset): the sound the renderer may hold
// plays then, and a clock gone at once was pulled back to it (#1000).
const MOVE_BUDGET_MS = SOUND_WAIT_MS + (magerie.platform === "macos" ? 600 : 250)
// A start's stalled read is released after that, so the clock went without it.
const START_RELEASE_MS = 1300
const READ_LIMIT_MS = 300
// The stalled read is released after the clock has gone, under the 2 s read bound.
const RELEASE_MS = 1000

function toneDescriptor(): string {
    const path = repoPath("js/tests/fixtures/video/tiny-tone.m4a")
    const desc: VideoCompositionDesc = {
        width: 64, height: 48, fps: 8, duration: DUR,
        tracks: [{ kind: "audio", clips: [{ kind: "audio", sourceRef: { path, guid: "g-sound-wait-bound" }, timelineStart: 0, duration: DUR, sourceIn: 0, speed: 1 }] }],
    }
    return JSON.stringify(desc)
}

interface ClockWatch { movedAtMs: number; backs: string[]; last: number; soundJoinedAtMs: number }

/** Read the clock with a Tick every 4 ms for `ms`, the way the frame loop
 *  runs it: when it first moved from `from`, any step back, and when the
 *  sound first drove it (`soundDrives`). `atRelease` runs once,
 *  `releaseAtMs` after the start. */
async function readClockFor(sid: string, from: number, ms: number, releaseAtMs: number, atRelease: () => void): Promise<ClockWatch> {
    const w: ClockWatch = { movedAtMs: -1, backs: [], last: from, soundJoinedAtMs: -1 }
    const start = Date.now()
    let lastTick = start
    let released = false
    let prev = from
    while (Date.now() - start < ms) {
        const now = Date.now()
        if (!released && now - start >= releaseAtMs) { atRelease(); released = true }
        if (now - lastTick >= 4) { advanceFrames(1); lastTick = now }
        const t = magerie.video.getStatus(sid)?.time
        if (t !== undefined) {
            if (w.movedAtMs < 0 && t > from + 0.005) w.movedAtMs = now - start
            if (t < prev - 0.0005 && w.backs.length < 6) w.backs.push(`${prev.toFixed(4)} -> ${t.toFixed(4)} at ${now - start} ms`)
            prev = t
        }
        if (w.soundJoinedAtMs < 0 && magerie.video._clockDiagForTests(sid)?.soundDrives === 1) w.soundJoinedAtMs = now - start
        await wallSleep(1)
    }
    w.last = prev
    return w
}

/** Play until the clock moves (3 s at most), then pause and park at `at`:
 *  a session's first play starts the audio device, and a resume is measured. */
async function warmAndPark(sid: string, at: number): Promise<void> {
    magerie.video.play(sid)
    await settle("the warm-up play moves the clock", () => {
        advanceFrames(1)
        return (magerie.video.getStatus(sid)?.time ?? 0) > 0.01
    }, { budgetMs: 3000 })
    magerie.video.pause(sid)
    magerie.video.seek(sid, at)
    await settle(`the paused clock reads ${at}`, () => {
        advanceFrames(1)
        const st = magerie.video.getStatus(sid)
        return !!st && !st.playing && Math.abs(st.time - at) < 0.01
    }, { budgetMs: 3000 })
}

describe("a play waits for its sound half a second at most (#1099)", () => {
    test("a slow sound: the clock goes within the wait, never steps back, and the sound joins it", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const sid = magerie.video.createSession(toneDescriptor())
        try {
            expect(sid).not.toBe("")
            await warmAndPark(sid, 0.4)
            expect(magerie.video._stallAudioReadsForTests(-1)).toBe(true)
            magerie.video.play(sid)
            const w = await readClockFor(sid, 0.4, 2200, START_RELEASE_MS, () => magerie.video._stallAudioReadsForTests(0))
            magerie.video.pause(sid)
            expect(`moved ${w.movedAtMs < 0 ? "never" : w.movedAtMs <= MOVE_BUDGET_MS ? "within the wait" : `at ${w.movedAtMs} ms`}`).toBe("moved within the wait")
            // Liveness: the sound was held past the wait (it joined after the release, not before).
            expect(`sound joined ${w.soundJoinedAtMs < 0 ? "never" : w.soundJoinedAtMs >= START_RELEASE_MS ? "after the release" : `at ${w.soundJoinedAtMs} ms`}`).toBe("sound joined after the release")
            expect(`steps back ${JSON.stringify(w.backs)}`).toBe("steps back []")
            expect(w.last).toBeGreaterThan(0.4 + 0.8)
            expect(magerie.video.getStatus(sid)!.soundFailure).toBeUndefined()
        } finally {
            magerie.video._stallAudioReadsForTests(0)
            magerie.video.destroySession(sid)
        }
    })

    test("a sound stuck for good: the picture plays on, the session says why, and pause and destroy return", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const sid = magerie.video.createSession(toneDescriptor())
        let destroyed = false
        try {
            expect(sid).not.toBe("")
            await warmAndPark(sid, 0.4)
            magerie.video._setAudioReadLimitForTests(READ_LIMIT_MS)
            expect(magerie.video._stallAudioReadsForTests(-1)).toBe(true)
            magerie.video.play(sid)
            const w = await readClockFor(sid, 0.4, 1100, Infinity, () => {})
            expect(`moved ${w.movedAtMs < 0 ? "never" : w.movedAtMs <= MOVE_BUDGET_MS ? "within the wait" : `at ${w.movedAtMs} ms`}`).toBe("moved within the wait")
            expect(`steps back ${JSON.stringify(w.backs)}`).toBe("steps back []")
            await settle("the session reports its sound failed", () => !!magerie.video.getStatus(sid)?.soundFailure, { budgetMs: 2000 })
            expect(magerie.video.getStatus(sid)!.soundFailure!).toContain("did not answer")
            let t0 = Date.now()
            magerie.video.pause(sid)
            expect(Date.now() - t0).toBeLessThan(100)
            expect(magerie.video.getStatus(sid)!.playing).toBe(false)
            t0 = Date.now()
            magerie.video.destroySession(sid)
            destroyed = true
            expect(Date.now() - t0).toBeLessThan(100)
        } finally {
            magerie.video._stallAudioReadsForTests(0)
            magerie.video._setAudioReadLimitForTests(0)
            if (!destroyed) magerie.video.destroySession(sid)
        }
    })
})

interface StandWatch { longestMs: number; longestAt: number; backs: string[]; last: number; soundLeftAtMs: number; soundBackAtMs: number }

/** Read the clock with a Tick every 4 ms for `ms`: its longest stand while
 *  playing (short of the clip's end), any step back, and when the sound
 *  stopped leading the clock and when it led it again (`soundDrives`).
 *  `atRelease` runs once, `releaseAtMs` after the start. */
async function readStandsFor(sid: string, from: number, ms: number, releaseAtMs: number, atRelease: () => void): Promise<StandWatch> {
    const w: StandWatch = { longestMs: 0, longestAt: -1, backs: [], last: from, soundLeftAtMs: -1, soundBackAtMs: -1 }
    const start = Date.now()
    let lastTick = start
    let released = false
    let prev = from
    let stillFrom = start
    while (Date.now() - start < ms) {
        const now = Date.now()
        if (!released && now - start >= releaseAtMs) { atRelease(); released = true }
        if (now - lastTick >= 4) { advanceFrames(1); lastTick = now }
        const t = magerie.video.getStatus(sid)?.time
        if (t !== undefined) {
            if (t < prev - 0.0005 && w.backs.length < 6) w.backs.push(`${prev.toFixed(4)} -> ${t.toFixed(4)} at ${now - start} ms`)
            if (Math.abs(t - prev) > 1e-4) stillFrom = now
            else if (t < DUR - 0.05 && now - stillFrom > w.longestMs) { w.longestMs = now - stillFrom; w.longestAt = t }
            prev = t
        }
        const drives = magerie.video._clockDiagForTests(sid)?.soundDrives
        if (w.soundLeftAtMs < 0 && drives === 0) w.soundLeftAtMs = now - start
        else if (w.soundLeftAtMs >= 0 && w.soundBackAtMs < 0 && drives === 1) w.soundBackAtMs = now - start
        await wallSleep(1)
    }
    w.last = prev
    return w
}

// A read that sticks while the sound already leads the clock (#1094's stall,
// mid-play). The clock follows the DAC, and once the mixed half second has
// played the DAC stands: the clock goes on without the sound after a tenth
// of a second dry, and the sound starts over at the clock once it can,
// joining it without a step back. Where the engine mixes its own sound
// (Windows): the Mac's clock runs on its own through a stuck feed (1.4 s in
// a 1.4 s watch, never standing), and its sound never stops leading it.
const STAND_BAR_MS = 250
const clockFollowsMix = typeof magerie.video?._mixSoundForTests === "function" &&
    magerie.video?._holdOutputMixAtFadeForTests?.(-1) === true
describeIf(clockFollowsMix, "a sound that stops mid-play: the picture plays on (#1094)", () => {
    test("a read stuck while the sound leads: the clock stands 250 ms at most, never steps back, and the sound joins it again", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const sid = magerie.video.createSession(toneDescriptor())
        try {
            expect(sid).not.toBe("")
            await warmAndPark(sid, 0.1)
            magerie.video.play(sid)
            await settle("the sound leads the clock", () => {
                advanceFrames(1)
                return magerie.video._clockDiagForTests(sid)?.soundDrives === 1
            }, { budgetMs: 3000 })
            const from = magerie.video.getStatus(sid)!.time
            magerie.video._outputStatsForTests(sid, true)
            expect(magerie.video._stallAudioReadsForTests(-1)).toBe(true)
            const w = await readStandsFor(sid, from, 1400, RELEASE_MS, () => magerie.video._stallAudioReadsForTests(0))
            const dry = magerie.video._outputStatsForTests(sid, false)?.dryWakes ?? 0
            magerie.video.pause(sid)
            // Liveness: the stuck read ran the device dry.
            expect(`device ran dry: ${dry > 0}`).toBe("device ran dry: true")
            expect(`stood ${w.longestMs <= STAND_BAR_MS ? `${STAND_BAR_MS} ms at most` : `${w.longestMs} ms at ${w.longestAt.toFixed(3)} s`}`).toBe(`stood ${STAND_BAR_MS} ms at most`)
            expect(`steps back ${JSON.stringify(w.backs)}`).toBe("steps back []")
            // The clock went on without the sound, and the release brought the sound back to it.
            expect(`sound left the clock: ${w.soundLeftAtMs >= 0}, back after the release: ${w.soundBackAtMs >= RELEASE_MS}`).toBe("sound left the clock: true, back after the release: true")
            expect(w.last).toBeGreaterThan(from + 1)
            expect(magerie.video.getStatus(sid)!.soundFailure).toBeUndefined()
        } finally {
            magerie.video._stallAudioReadsForTests(0)
            magerie.video.destroySession(sid)
        }
    })
}, { platformGated: magerie.platform !== "windows" })

// #1000: a start the wait let go (above) ran its clock without the app's own
// sound output, the silent stream that keeps the device running (#904): only
// a start that went with its sound started it. So the next resume found the
// device stopped and stood 300-700 ms more while it started again (a resume
// waits for that output), and under load the 0.4 s resume in
// video-resume-clock read no move in 800 ms. The output is the Mac's, which
// reports it as ownRuns.
describeIf(magerie.platform === "macos", "a start the wait let go keeps the sound output running (#1000)", () => {
    test("after a start the wait let go, the output runs, and the next resume goes as fast as any", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const sid = magerie.video.createSession(toneDescriptor())
        try {
            expect(sid).not.toBe("")
            // The session's first play, its sound held past the wait.
            expect(magerie.video._stallAudioReadsForTests(-1)).toBe(true)
            magerie.video.play(sid)
            const w = await readClockFor(sid, 0, START_RELEASE_MS + 200, START_RELEASE_MS, () => magerie.video._stallAudioReadsForTests(0))
            // Liveness: the wait let it go (the clock moved before the release).
            expect(`moved ${w.movedAtMs < 0 ? "never" : w.movedAtMs <= MOVE_BUDGET_MS ? "within the wait" : `at ${w.movedAtMs} ms`}`).toBe("moved within the wait")
            await settle("the sound output runs", () => {
                advanceFrames(1)
                return magerie.video._clockDiagForTests(sid)?.ownRuns === 1
            }, { budgetMs: 2000 })
            magerie.video.pause(sid)
            magerie.video.seek(sid, 0.4)
            await settle("the paused clock reads 0.4", () => {
                advanceFrames(1)
                const st = magerie.video.getStatus(sid)
                return !!st && !st.playing && Math.abs(st.time - 0.4) < 0.01
            }, { budgetMs: 3000 })
            expect(`output runs at the resume: ${magerie.video._clockDiagForTests(sid)?.ownRuns === 1}`).toBe("output runs at the resume: true")
            magerie.video.play(sid)
            const r = await readClockFor(sid, 0.4, 900, Infinity, () => {})
            magerie.video.pause(sid)
            expect(`steps back ${JSON.stringify(r.backs)}`).toBe("steps back []")
            expect(r.last).toBeGreaterThan(0.4 + 0.1)
        } finally {
            magerie.video._stallAudioReadsForTests(0)
            magerie.video.destroySession(sid)
        }
    })
}, { platformGated: magerie.platform !== "macos" })
