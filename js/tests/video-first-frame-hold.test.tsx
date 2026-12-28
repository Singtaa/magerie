// A clip played the moment its session opens starts its picture and sound
// together (#1043).
//
// A session's decoder opens on its own thread, and under a build's load that
// took 0.85-1.25 s on Windows, while the clock and the sound ran from the play
// over a texture still black (#1019's misses). Idle, the first frame lands
// before the sound on the Mac (~58 ms against ~160 ms) and on Windows except a
// run's first open (20-40 ms behind). So a session that has never drawn a frame
// holds its play until its first frame, and never longer than 2 s after its
// create: a frame that never comes cannot hold the sound for good.
//
// `_stallSessionOpenForTests(ms)` makes the next session's open wait, as a
// loaded machine makes it slow, so the hold is shown on an idle box.

import { describe, test, expect, skip, advanceFrames, wallSleep, settle, repoPath, missing } from "./framework"
import { makeSingleClipDescriptor } from "../src/video"

const RAMP = { duration: 2, fps: 8, width: 64, height: 48, rotation: 0, hasAudio: true, codec: "avc1" }
/** The engines' longest wait for a first frame, counted from the create. */
const HOLD_MS = 2000

interface Start {
    /** ms from the create to the first composite, and the clock then (s). */
    frameMs: number
    clockAtFrame: number
    /** ms from the create to the clock's first move, and the composites then. */
    moveMs: number
    composedAtMove: number
}

/** Play `sid` (created at `t0`) at once; read until both the first frame and
 *  the clock's first move are in (`untilMove`: the move alone, for a session
 *  that never draws one and a test that reads only the move), or `limitMs`
 *  from the create. */
async function playAtOnce(sid: string, t0: number, limitMs: number, untilMove = false): Promise<Start> {
    magerie.video.play(sid)
    const out: Start = { frameMs: -1, clockAtFrame: -1, moveMs: -1, composedAtMove: -1 }
    while (Date.now() - t0 < limitMs) {
        advanceFrames(1)
        const st = magerie.video.getStatus(sid)
        const at = Date.now() - t0
        const composed = st?.composeCount ?? 0
        if (out.frameMs < 0 && composed > 0) { out.frameMs = at; out.clockAtFrame = st?.time ?? -1 }
        if (out.moveMs < 0 && (st?.time ?? 0) > 1e-3) { out.moveMs = at; out.composedAtMove = composed }
        if (out.moveMs >= 0 && (untilMove || out.frameMs >= 0)) break
        await wallSleep(4)
    }
    return out
}

function rampSession(guid: string): string {
    const path = repoPath("js/tests/fixtures/video/ramp8-audio.mp4")
    return magerie.video.createSession(JSON.stringify(makeSingleClipDescriptor({ path, guid }, RAMP)))
}

function describeStart(s: Start): string {
    return `frame at ${s.frameMs} ms with the clock at ${s.clockAtFrame.toFixed(3)} s; clock moved at ${s.moveMs} ms with ${s.composedAtMove} composites`
}

describe("Video: a play waits for the session's first frame (#1043)", () => {
    test("a play pressed as the session opens starts with its first frame", { timeout: 15000 }, async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        if (!magerie.video._stallSessionOpenForTests(500)) return skip(missing("open-stall"))
        const t0 = Date.now()
        const sid = rampSession("first-frame-hold-500")
        let s: Start
        try {
            s = await playAtOnce(sid, t0, 6000)
        } finally {
            magerie.video._stallSessionOpenForTests(0)
            magerie.video.destroySession(sid)
        }
        // Liveness: the open was held back, so the frame came late.
        expect(s.frameMs >= 450 ? "frame after the stalled open" : `frame at ${s.frameMs} ms`).toBe("frame after the stalled open")
        expect(s.clockAtFrame <= 0.05 && s.composedAtMove >= 1
            ? "the clock stood until the first frame"
            : describeStart(s)).toBe("the clock stood until the first frame")
    })

    test("a first frame that never comes holds the play no longer than 2 s from the create", { timeout: 15000 }, async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        if (!magerie.video._stallSessionOpenForTests(5000)) return skip(missing("open-stall"))
        const t0 = Date.now()
        const sid = rampSession("first-frame-hold-never")
        let s: Start
        try {
            s = await playAtOnce(sid, t0, 4000, true)
        } finally {
            magerie.video._stallSessionOpenForTests(0)
            magerie.video.destroySession(sid)
        }
        // The clock goes without a frame, at the hold's end: a band, since the
        // gate runs this under load.
        const inBand = s.moveMs >= HOLD_MS - 200 && s.moveMs <= HOLD_MS + 1000 && s.composedAtMove === 0
        expect(inBand ? "moved with no frame, 1.8-3 s after the create" : describeStart(s))
            .toBe("moved with no frame, 1.8-3 s after the create")
    })

    test("a clip whose file does not exist still starts, or fails to open", { timeout: 15000 }, async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const path = magerie.fs.join(magerie.fs.tempDir, `no-such-clip-${Date.now()}.mp4`)
        const t0 = Date.now()
        const sid = magerie.video.createSession(JSON.stringify(makeSingleClipDescriptor({ path, guid: "first-frame-hold-missing" }, RAMP)))
        let verdict = "the open failed: nothing waits"
        if (sid) {
            try {
                const s = await playAtOnce(sid, t0, 4000, true)
                verdict = s.moveMs >= 0 && s.moveMs <= HOLD_MS + 1000 ? "the clock started" : describeStart(s)
            } finally {
                magerie.video.destroySession(sid)
            }
        }
        expect(["the clock started", "the open failed: nothing waits"].includes(verdict) ? "started or failed" : verdict)
            .toBe("started or failed")
    })

    test("with no stall, the clock moves once the first frame is up", { timeout: 15000 }, async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const t0 = Date.now()
        const sid = rampSession("first-frame-hold-idle")
        let s: Start
        try {
            s = await playAtOnce(sid, t0, 6000)
        } finally {
            magerie.video.destroySession(sid)
        }
        // Nothing waits past the frame: the clock goes with the sound's own
        // start after it, well inside the hold.
        expect(s.frameMs >= 0 && s.moveMs >= 0 && s.clockAtFrame <= 0.05 && s.moveMs - s.frameMs < 1000
            ? "picture first, then the clock"
            : describeStart(s)).toBe("picture first, then the clock")
    })

    test("a session with sound and no picture never holds", { timeout: 15000 }, async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const path = repoPath("js/tests/fixtures/video/tiny-tone.m4a")
        let duration = -1
        magerie.video.probe(path, i => { duration = i?.duration ?? 0 })
        await settle("the probe of tiny-tone.m4a", () => duration >= 0)
        const audioOnly = { duration, fps: 0, width: 0, height: 0, rotation: 0, hasAudio: true, codec: "aac" }
        const t0 = Date.now()
        const sid = magerie.video.createSession(JSON.stringify(makeSingleClipDescriptor({ path, guid: "first-frame-hold-audio" }, audioOnly)))
        let s: Start
        try {
            s = await playAtOnce(sid, t0, 4000, true)
        } finally {
            magerie.video.destroySession(sid)
        }
        // Liveness: it plays. And well before the hold's end: nothing waited
        // for a frame that a sound-only session never draws.
        expect(s.moveMs >= 0 && s.moveMs < HOLD_MS - 200 ? "started without a hold" : describeStart(s)).toBe("started without a hold")
    })
})
