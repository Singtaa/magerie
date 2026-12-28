// #1094: a playing session's audio read is bounded (Windows).
//
// The Windows mix read each clip's sound with a synchronous ReadSample on its
// own thread. A decoder that never answered (an MFT that stops posting
// events: the dump in #1094, from video-resume-clock run back to back) held
// the thread inside the call: the sound stopped, a resume's clock waited for
// it at its anchor ("played to 0.700"), and engine teardown joined the mix
// for good, so the app never exited. Each read now waits at most the bound;
// past it the clip's sound ends, the session says why (soundFailure), the
// clock goes on over the silence, and teardown returns.
//
// The stall hook holds every audio read the way that decoder did. It is
// positive (8 s), not stuck: a build without the bound then fails here in
// seconds instead of hanging the run.

import { describeIf, test, expect, settle, repoPath } from "./framework"
import type { VideoCompositionDesc } from "../src/video"

const DUR = 2
const BOUND_MS = 300
const STALL_MS = 8000

function toneDescriptor(): string {
    const path = repoPath("js/tests/fixtures/video/tiny-tone.m4a")
    const desc: VideoCompositionDesc = {
        width: 64, height: 48, fps: 8, duration: DUR,
        tracks: [{ kind: "audio", clips: [{ kind: "audio", sourceRef: { path, guid: "g-audio-read-bound" }, timelineStart: 0, duration: DUR, sourceIn: 0, speed: 1 }] }],
    }
    return JSON.stringify(desc)
}

const windowsPlayback = magerie.platform === "windows" && !!magerie.video?.capabilities?.().playback

describeIf(windowsPlayback, "a playing session's audio read is bounded (#1094)", () => {
    test("a stuck read stops that clip's sound within the bound, says why, and the clock goes on", async () => {
        const timedOutBefore = magerie.video._audioReadsTimedOutForTests()
        magerie.video._setAudioReadLimitForTests(BOUND_MS)
        expect(magerie.video._stallAudioReadsForTests(STALL_MS)).toBe(true)
        const sid = magerie.video.createSession(toneDescriptor())
        try {
            expect(sid).not.toBe("")
            magerie.video.play(sid)
            await settle("the session reports its sound failed", () => !!magerie.video.getStatus(sid)?.soundFailure, { budgetMs: 3000 })
            expect(magerie.video.getStatus(sid)!.soundFailure!).toContain("did not answer")
            // The trigger fired: a read gave up at the bound.
            expect(magerie.video._audioReadsTimedOutForTests()).toBeGreaterThan(timedOutBefore)
            // The clock runs on over the failed clip's silence.
            const from = magerie.video.getStatus(sid)!.time
            await settle(`the clock runs on from ${from.toFixed(3)}`, () => (magerie.video.getStatus(sid)?.time ?? from) > from + 0.1, { budgetMs: 2000 })
        } finally {
            magerie.video.destroySession(sid)
            magerie.video._stallAudioReadsForTests(0)
            magerie.video._setAudioReadLimitForTests(0)
        }
    })

    test("engine teardown returns with a session's read stuck, and leaves no session behind", async () => {
        const before = magerie.video._teardownStatsForTests()!
        const timedOutBefore = magerie.video._audioReadsTimedOutForTests()
        magerie.video._setAudioReadLimitForTests(BOUND_MS)
        magerie.video._stallAudioReadsForTests(STALL_MS)
        try {
            const sid = magerie.video.createSession(toneDescriptor())
            expect(sid).not.toBe("")
            magerie.video.play(sid)
            // Liveness: the mix is inside a read when the engine goes (a
            // play reaches its first read with no time bound).
            await settle("a read is held in the stall", () => magerie.video._audioReadsStalledForTests() > 0, { budgetMs: 3000 })
            const t0 = Date.now()
            expect(magerie.video._recreateEngineForTests()).toBe(true)
            const tookMs = Date.now() - t0
            const after = magerie.video._teardownStatsForTests()!
            expect(after.teardowns).toBe(before.teardowns + 1)
            // Liveness: the teardown found the read stuck and gave up on it.
            expect(magerie.video._audioReadsTimedOutForTests()).toBeGreaterThan(timedOutBefore)
            // Within the read bound plus the MF worker wait, far under the stall.
            expect(tookMs).toBeLessThan(BOUND_MS + 2500)
            expect(after.sessionsLeft).toBe(before.sessionsLeft)
        } finally {
            magerie.video._stallAudioReadsForTests(0)
            magerie.video._setAudioReadLimitForTests(0)
        }
    })

    test("with the stall released, the replacement engine plays sound normally", async () => {
        const sid = magerie.video.createSession(toneDescriptor())
        try {
            magerie.video.play(sid)
            await settle("the replacement engine plays past 0.2 s", () => (magerie.video.getStatus(sid)?.time ?? 0) > 0.2, { budgetMs: 3000 })
            expect(magerie.video.getStatus(sid)!.soundFailure).toBeUndefined()
        } finally {
            magerie.video.destroySession(sid)
        }
    })
}, { platformGated: magerie.platform !== "windows" })
