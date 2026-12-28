// Native looping e2e - REAL session over the tiny.mp4 fixture, real wall time
// (#419 V2i). Stub pins cannot verify looping: the loop lives in the native engine
// Tick (setLooping -> at end, seek(0) + play, sequenced so the seek lands before
// the resumed rate). The v2h JS seek-then-play raced the coalesced seek and left
// the player paused at the end frame - it played ONCE, never looped, and the UI's
// playing flag stuck true (Pause icon on a stopped video). This drives an actual
// playback session past its 2.0s end and asserts it wrapped + is still playing.
// Gated on isAvailable + gpu (macOS).
//
// #747: the tests watched FIXED windows (3 s to pass the 2 s end, 3.2 s to see
// a wrap) and read the status once. End-of-item handling and the status both
// run in the engine Tick on the main thread, so in a loaded full run the end
// was reported after the window closed ("Expected true to be false" on
// playing). They now sample until the state they are about holds, capped (the
// #671 / #746 pattern): a regression that never stops or never wraps still
// fails, at the cap.

import { skip, describe, test, expect, repoPath, missing, settle } from "./framework"
import { makeSingleClipDescriptor } from "../src/video"

function fixturePath(): string {
    return repoPath("js/tests/fixtures/video/tiny.mp4")
}

const INFO = { duration: 2, fps: 8, width: 64, height: 36, rotation: 0, hasAudio: false, codec: "avc1" }

// Sample getStatus over `ms` of REAL wall time (the native run loop ticks the
// video engine during these waits), returning the observed frames.
async function sample(sessionId: string, ms: number, stepMs = 60): Promise<Array<{ time: number; playing: boolean }>> {
    const out: Array<{ time: number; playing: boolean }> = []
    const start = Date.now()
    while (Date.now() - start < ms) {
        const st = magerie.video.getStatus(sessionId)
        if (st) out.push({ time: st.time, playing: st.playing })
        await new Promise(r => setTimeout(r, stepMs))
    }
    return out
}

const UNTIL_CAP_MS = 10000

// Sample getStatus in REAL time until `done(frames)` holds or the cap passes.
async function sampleUntil(
    sessionId: string,
    done: (frames: Array<{ time: number; playing: boolean }>) => boolean,
    stepMs = 60,
): Promise<{ frames: Array<{ time: number; playing: boolean }>, waitedMs: number }> {
    const frames: Array<{ time: number; playing: boolean }> = []
    const start = Date.now()
    while (Date.now() - start < UNTIL_CAP_MS) {
        const st = magerie.video.getStatus(sessionId)
        if (st) frames.push({ time: st.time, playing: st.playing })
        if (done(frames)) break
        await new Promise(r => setTimeout(r, stepMs))
    }
    return { frames, waitedMs: Date.now() - start }
}

/** A paused looping session seeked to its end. The engine promises the
 *  frame at a paused seek lands (decoded on the session's serial queue,
 *  uploaded by a later tick), with no time bound: under a loaded full it
 *  can take past a second (#1159). So wait for the compose, then watch
 *  900 ms for a play or a drift off the seam. `stallMs` holds the
 *  session's open back (`_stallSessionOpenForTests`), as a slow queue does. */
async function seekPausedToEnd(guid: string, stallMs: number): Promise<{ landedMs: number; frames: Array<{ time: number; playing: boolean }> } | null> {
    const desc = JSON.stringify(makeSingleClipDescriptor({ path: fixturePath(), guid }, INFO))
    if (stallMs > 0 && !magerie.video._stallSessionOpenForTests(stallMs)) return null
    const t0 = Date.now()
    const session = magerie.video.createSession(desc)
    try {
        magerie.video.setLooping(session, true)
        const before = magerie.video.getStatus(session)?.composeCount ?? 0
        magerie.video.seek(session, INFO.duration)
        const composed = () => magerie.video.getStatus(session)?.composeCount ?? 0
        await settle("a frame lands after the paused seek", () => composed() > before,
            { budgetMs: UNTIL_CAP_MS, diagnose: () => `composeCount ${composed()} (before the seek ${before})` })
        const landedMs = Date.now() - t0
        const frames = await sample(session, 900)
        return { landedMs, frames }
    } finally {
        magerie.video._stallSessionOpenForTests(0)
        magerie.video.destroySession(session)
    }
}

/** A session played to its end (paused on the last frame), then
 *  seekAndPlay(0). The engine promises the rewind lands and then plays, with
 *  no time bound, so wait for that state: playing, back inside the clip
 *  (0.05 < time < end - 0.25). The old seek()+play() re-paused at the end and
 *  never gets there. `stallMs` blocks the JS thread right after the call, as
 *  a loaded full does. Then 300 ms more: a re-pause before the end is the
 *  Monitor race. */
async function replayFromEnd(guid: string, stallMs: number): Promise<{ landed: { time: number; playing: boolean }; repaused: boolean }> {
    const desc = JSON.stringify(makeSingleClipDescriptor({ path: fixturePath(), guid }, INFO))
    const session = magerie.video.createSession(desc)
    try {
        magerie.video.play(session)
        await sampleUntil(session, stoppedAtEnd)
        const atEnd = magerie.video.getStatus(session)
        expect(atEnd?.playing).toBe(false)
        expect((atEnd?.time ?? 0) >= INFO.duration - 0.25).toBe(true)

        magerie.video.seekAndPlay(session, 0)
        const until = Date.now() + stallMs
        while (Date.now() < until) { /* the JS thread held, as under load */ }
        const status = () => magerie.video.getStatus(session)
        const rewound = () => { const st = status(); return !!st && st.playing && st.time > 0.05 && st.time < INFO.duration - 0.25 }
        await settle("the rewind lands and plays", rewound,
            { budgetMs: UNTIL_CAP_MS, diagnose: () => JSON.stringify(status() ? { time: status()!.time, playing: status()!.playing } : null) })
        const st = status()!
        const frames = await sample(session, 300)
        return { landed: { time: st.time, playing: st.playing }, repaused: frames.some(f => !f.playing && f.time < INFO.duration - 0.25) }
    } finally {
        magerie.video.destroySession(session)
    }
}

/** The end and the start are one point in a loop: either side of the seam
 *  holds (the Mac lands seek(duration) near 0, Windows at the end). */
function heldAtSeam(frames: Array<{ time: number; playing: boolean }>): { playing: boolean; offSeam: boolean } {
    const fromSeam = (t: number) => { const m = ((t % INFO.duration) + INFO.duration) % INFO.duration; return Math.min(m, INFO.duration - m) }
    return { playing: frames.some(f => f.playing), offSeam: frames.some(f => fromSeam(f.time) > 0.25) }
}

/** Near-end then back in the first half: the loop fired. */
function sawWrap(frames: Array<{ time: number }>): { sawNearEnd: boolean, wrapped: boolean } {
    let sawNearEnd = false
    for (const f of frames) {
        if (f.time >= INFO.duration - 0.25) sawNearEnd = true
        if (sawNearEnd && f.time < INFO.duration * 0.5) return { sawNearEnd, wrapped: true }
    }
    return { sawNearEnd, wrapped: false }
}

/** Stopped at the end: not playing, time at (or within 0.25 s of) the end. */
function stoppedAtEnd(frames: Array<{ time: number; playing: boolean }>): boolean {
    const last = frames[frames.length - 1]
    return !!last && !last.playing && last.time >= INFO.duration - 0.25
}

describe("Video Render native looping e2e (#419 V2i)", () => {
    test("with setLooping(true) a real 2s session wraps past the end and keeps playing", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const path = fixturePath()
        if (!magerie.fs?.exists(path)) return skip(missing("fs"))   // fixture missing: skip rather than false-fail

        const desc = JSON.stringify(makeSingleClipDescriptor({ path, guid: "loop-e2e" }, INFO))
        const session = magerie.video.createSession(desc)
        expect(session.length > 0).toBe(true)
        try {
            magerie.video.setLooping(session, true)
            magerie.video.play(session)
            // Watch past the 2.0s end until the loop has fired AND playback has
            // resumed (the rewind's play lands when its seek completes), or the cap.
            const { frames } = await sampleUntil(session, (fs) => sawWrap(fs).wrapped && fs[fs.length - 1].playing)
            expect(frames.length > 5).toBe(true)
            const maxTime = Math.max(...frames.map(f => f.time))
            expect(maxTime > 1.0).toBe(true)   // it actually advanced toward the end

            // After the end it must have WRAPPED (a later sample back near the
            // start) rather than freezing at ~duration, and be playing again.
            const { sawNearEnd, wrapped } = sawWrap(frames)
            expect(sawNearEnd).toBe(true)
            expect(wrapped).toBe(true)                       // looped, did not freeze at the end
            const tail = magerie.video.getStatus(session)
            expect(tail?.playing).toBe(true)                 // still playing after the wrap (honest status)
        } finally {
            magerie.video.destroySession(session)
        }
    })

    test("seekAndPlay replays a session sitting AT the end: it wraps + stays playing, no re-pause (Monitor race, #419 V2j)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        if (!magerie.fs?.exists(fixturePath())) return skip(missing("fs"))
        // The old seek()+play() would re-pause at the end frame (dead button).
        // seekAndPlay is atomic: the rewind lands, THEN play.
        const r = await replayFromEnd("replay-e2e", 0)
        expect(r.repaused).toBe(false)
    })

    test("the same replay behind a 1.2 s JS stall still sees the rewind play (a fixed 900 ms window missed it)", { timeout: 15000 }, async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        if (!magerie.fs?.exists(fixturePath())) return skip(missing("fs"))
        const r = await replayFromEnd("replay-stall-e2e", 1200)
        // Liveness: the stall let the clock run past where the old window
        // looked (time < 1.0 within 900 ms of the call).
        expect(r.landed.time >= 1.0 ? "landed past the old window" : `landed at ${r.landed.time}`).toBe("landed past the old window")
        expect(r.repaused).toBe(false)
    })

    test("a paused looping session seeked to its end stays paused at the loop seam (a Monitor played itself on Windows)", { timeout: 15000 }, async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        if (!magerie.fs?.exists(fixturePath())) return skip(missing("fs"))
        // Liveness inside: settle throws unless the engine ticks a frame onto
        // the texture after the seek.
        const r = (await seekPausedToEnd("paused-end-e2e", 0))!
        expect(heldAtSeam(r.frames)).toEqual({ playing: false, offSeam: false })
    })

    test("the same seek behind a slow open (1.5 s): the frame lands late and the session still holds the seam (#1159)", { timeout: 15000 }, async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        if (!magerie.fs?.exists(fixturePath())) return skip(missing("fs"))
        const r = await seekPausedToEnd("paused-end-slow-e2e", 1500)
        if (!r) return skip(missing("open-stall"))
        // Liveness: the stall held the frame back past the old 900 ms window.
        expect(r.landedMs >= 1400 ? "a frame landed after the stalled open" : `landed at ${r.landedMs} ms`)
            .toBe("a frame landed after the stalled open")
        expect(heldAtSeam(r.frames)).toEqual({ playing: false, offSeam: false })
    })
})
