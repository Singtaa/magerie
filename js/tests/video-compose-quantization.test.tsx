// #475 compose-clock quantization e2e - REAL session over tiny.mp4, real wall
// time. The Windows DecodeLoop polls the playback clock every 4ms; before #475
// any |t - lastTime| > 1e-4 delta recomposited a full frame, so playback burned
// ~250 composites/sec against an 8fps composition (~30x redundant full-raster
// CPU work + per-composite live-filter serves). The fix gates recompose on
// output frame indices (frameIdx = floor(t * fps)), with seekEpoch still
// forcing a recompose at unchanged/sub-frame t. getStatus().composeCount
// (engine-side debug counter) makes the rate assertable.
//
// Both engines report it now. Mac grew the counter while chasing a flake in
// the signal e2e (docs/signal-design.md): a pixel test there could not tell
// the composite it asked for from the blank a session opens with, so under a
// loaded run it read black as a real answer. Mac counts frames landed in the
// session texture, which is what the Windows counter means too, so these
// assertions hold on both - and this file stopped skipping half of itself on
// the primary platform.
//
// #746: the seek test waited a fixed 250 ms after each seek and read the count
// once. Under a loaded full run (load ~5.4, another Magerie up) the paused
// seek's composite had not landed by then, and "Expected false to be true"
// came from the first check. It now waits on the count itself (the #671
// pattern): a real-time poll, capped, pumping App::Update each pass. A
// quantization regression that swallows the sub-frame seek still fails, at
// the cap instead of at 250 ms. The playback test keeps its 1.5 s of real
// playback: that is its input, not a deadline.

import { skip, describe, test, expect, flushAll, advanceFrames, wallSleep, repoPath, missing, settle } from "./framework"
import { makeSingleClipDescriptor } from "../src/video"

function fixturePath(): string {
    return repoPath("js/tests/fixtures/video/tiny.mp4")
}

const INFO = { duration: 2, fps: 8, width: 64, height: 36, rotation: 0, hasAudio: false, codec: "avc1" }

const COMPOSE_WAIT_CAP_MS = 10000

/** Wait, in real time, until the session's composeCount exceeds `floor`, or
 *  the cap. Each pass pumps App::Update (advanceFrames): on Windows the count
 *  is the decode thread's, and the Mac counts frames landed in the texture.
 *  Returns the last count read and how long it took, for the assertion text. */
async function composeCountAbove(session: string, floor: number): Promise<{ count: number, waitedMs: number }> {
    const start = Date.now()
    let count = magerie.video.getStatus(session)?.composeCount ?? -1
    while (count <= floor && Date.now() - start < COMPOSE_WAIT_CAP_MS) {
        advanceFrames(1)
        flushAll()
        await wallSleep(16)
        count = magerie.video.getStatus(session)?.composeCount ?? -1
    }
    return { count, waitedMs: Date.now() - start }
}

/** Play until the clock is past 0.5 s and at least 3 frames composed, or
 *  the cap: composes run in the main thread's Tick, so under load they come
 *  later than a fixed 1.5 s window assumed, and no bound is written for them.
 *  A stall long enough to starve them outright runs the 2 s clip out under
 *  any wait, so this is not forced red. */
async function playUntilComposing(session: string, count0: number): Promise<void> {
    const read = () => { const st = magerie.video.getStatus(session); return { time: st?.time ?? 0, composed: (st?.composeCount ?? count0) - count0 } }
    await settle("playback past 0.5 s with 3 composes", () => { const r = read(); return r.time > 0.5 && r.composed >= 3 },
        { budgetMs: COMPOSE_WAIT_CAP_MS, diagnose: () => JSON.stringify(read()) })
}

describe("Video compose-clock quantization (#475)", () => {
    test("playback composites are bounded by composition fps, not the 4ms poll rate", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const path = fixturePath()
        if (!magerie.fs?.exists(path)) return skip(missing("fs"))   // fixture missing: skip rather than false-fail

        const desc = JSON.stringify(makeSingleClipDescriptor({ path, guid: "compose-quant-e2e" }, INFO))
        const session = magerie.video.createSession(desc)
        expect(session.length > 0).toBe(true)
        try {
            // Let the initial (epoch-triggered) compose land before counting.
            await composeCountAbove(session, 0)
            const st0 = magerie.video.getStatus(session)
            expect(st0).not.toBe(null)
            // The debug counter is part of the #475 contract on BOTH engines -
            // fail loudly if it vanishes rather than silently skipping.
            expect(typeof st0!.composeCount).toBe("number")
            const count0 = st0!.composeCount!

            magerie.video.play(session)
            await playUntilComposing(session, count0)
            magerie.video.pause(session)
            await wallSleep(100)    // let any in-flight compose settle

            const st1 = magerie.video.getStatus(session)!
            const played = st1.time            // clock started at 0, no wrap (duration 2.0)
            const composed = st1.composeCount! - count0
            expect(played > 0.5).toBe(true)    // playback actually ran

            // The heart of #475: one compose per output frame crossing, plus
            // small slack (play-start partial frame, pause boundary). The
            // pre-fix behavior (~250/sec => ~375 here) fails this by ~30x.
            expect(composed <= played * INFO.fps + 6).toBe(true)
            // And it did keep recomposing during playback (quantization must
            // not starve the frame stream).
            expect(composed >= 3).toBe(true)
        } finally {
            magerie.video.destroySession(session)
        }
    })

    test("seeks still force a recompose even within one output frame (epoch path, #456/#455 contract)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const path = fixturePath()
        if (!magerie.fs?.exists(path)) return skip(missing("fs"))

        const desc = JSON.stringify(makeSingleClipDescriptor({ path, guid: "compose-quant-seek-e2e" }, INFO))
        const session = magerie.video.createSession(desc)
        try {
            // The initial (epoch-triggered) compose lands first, so it cannot
            // be mistaken for the seek's.
            const initial = await composeCountAbove(session, 0)
            const st0 = magerie.video.getStatus(session)
            expect(typeof st0?.composeCount).toBe("number")
            const count0 = st0!.composeCount!

            // Paused seek: frameIdx changes AND epoch bumps - must recompose.
            magerie.video.seek(session, 0.5)
            const seek1 = await composeCountAbove(session, count0)
            const count1 = seek1.count

            // Sub-frame seek: 0.51 lands in the SAME 8fps output frame as 0.5
            // (frame 4 = [0.5, 0.625)), so quantized detection alone would
            // swallow it - the seekEpoch bump must force the recompose. This is
            // the mechanism the seek-then-poll suites (#455/#456) depend on.
            magerie.video.seek(session, 0.51)
            const seek2 = await composeCountAbove(session, count1)

            // The counts and waits ride along so a failure says how far it got.
            const trace = `counts ${count0} -> ${count1} -> ${seek2.count}; waited ${initial.waitedMs} / ${seek1.waitedMs} / ${seek2.waitedMs} ms (cap ${COMPOSE_WAIT_CAP_MS})`
            expect([
                `initial compose landed: ${initial.count >= 1}`,
                `seek 0.5 recomposed: ${count1 > count0}`,
                `sub-frame seek 0.51 recomposed: ${seek2.count > count1}`,
                trace,
            ]).toEqual([
                "initial compose landed: true",
                "seek 0.5 recomposed: true",
                "sub-frame seek 0.51 recomposed: true",
                trace,
            ])
        } finally {
            magerie.video.destroySession(session)
        }
    })
})
