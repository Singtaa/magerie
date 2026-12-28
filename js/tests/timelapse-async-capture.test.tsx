// Timelapse capture off the frame path (#766).
//
// After every stroke commit the recorder reads the stroke's bbox back from
// the GPU. That read used to be synchronous on the main thread, so the frame
// after each commit waited for every queued GPU job, the commit included
// (21-37 ms at 4096^2 on Windows). Now the crop queues its copy at once
// (IRenderer::BeginReadback), the per-frame drain polls it without waiting,
// and the worker encodes straight from the staging memory.
//
// Pinned here:
//  - commits record with ZERO synchronous readbacks, and the log lands;
//  - the async log is pixel-identical, frame by frame, to the synchronous
//    one for the same strokes, with readbacks overlapping (commits back to
//    back with no frame between, a stroke started straight after a commit);
//  - a readback the GPU fails is not dropped silently: the next event
//    bridges and the replay still ends on the canvas;
//  - the app is told to keep ticking while a capture is on its way
//    (pendingWork, the display link's wants-frames term);
//  - a flush boundary and a teardown with readbacks in flight finish (the
//    flush waits for them, the teardown drops them) instead of hanging;
//  - P1-5: the Timelapse node, which renders after every paint commit, reads
//    the recording without flushing it. Its flushing frame count read the
//    commit's patch back and encoded it on that frame (50-75 ms average at
//    4096^2, up to 370 ms), with or without the async readback;
//  - a burst (an agent drawing many strokes with no frame between) never
//    encodes on the main thread and stays under the capture-memory ceiling:
//    past it a capture is shed, never waited for: a later capture (or an
//    idle frame) covers its region, and the replay still ends on the canvas
//    (#921). Before, one encode at a time drained once per frame
//    let 700 MB queue at 4096^2 and the 64-capture cap then encoded inline
//    at commit (up to 300 ms).

import React from "react"
import { skip, describe, test, expect, mountWithProviders, flushAll, getText, deepEqual, missing } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"
import { VideoTimelapseNode } from "../src/node-graph/video/VideoTimelapseNode"
import { videoTimelapseNode } from "../src/nodes"
import type { GraphNode } from "../src/node-graph/types"
import { createNativeStrokeSession, registerPaintSession, unregisterPaintSession } from "../src/canvas"

type Handle = NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>

const SIZE = 256

const opts = (r: number, g: number, b: number): CanvasStrokeOpts => ({
    size: 14, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { r, g, b, a: 1 },
})

const stats = () => magerie.canvas!.timelapseCaptureStats()

/** Run app frames until no capture is on its way anywhere. */
function settle(): void {
    for (let i = 0; i < 4000; i++) {
        magerie.forceRender()
        if (!stats().pendingWork) return
        const t0 = Date.now()
        while (Date.now() - t0 < 1) { /* let the GPU and the encode worker move */ }
    }
    throw new Error("timelapse captures never landed")
}

function stroke(handle: Handle, layer: string, i: number): void {
    handle.beginStroke(layer, opts((i * 37 % 255) / 255, (i * 91 % 255) / 255, (i * 53 % 255) / 255))
    const x = 20 + (i * 29) % (SIZE - 40)
    const y = 20 + (i * 47) % (SIZE - 40)
    handle.dab(x, y, 8, 1, 0)
    handle.dab(x + 15, y + 9, 8, 1, 0)
    handle.commitStroke()
}

function framePixels(handle: Handle): Uint8Array[] {
    const out: Uint8Array[] = []
    const count = handle.timelapseFrameCount()
    for (let k = 0; k < count; k++) {
        const tex = handle.renderTimelapseFrame(k)
        if (typeof tex !== "string") throw new Error(`frame ${k} did not render`)
        const rb = magerie.gpu!.readbackTexture(tex)
        if (!rb) throw new Error(`frame ${k} readback failed`)
        out.push(rb.data.slice())
    }
    return out
}

/** The same strokes, recorded with the async readback on or off. */
function record(async: boolean): Uint8Array[] {
    magerie.canvas!.setTimelapseAsyncReadback(async)
    const handle = magerie.canvas!.create(SIZE, SIZE)!
    try {
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        // Six commits back to back, no frame between: several readbacks in
        // flight at once, and each stroke starts straight after a commit.
        for (let i = 0; i < 6; i++) stroke(handle, layer, i)
        magerie.forceRender()
        // More while the first batch may still be on the GPU.
        for (let i = 6; i < 10; i++) stroke(handle, layer, i)
        settle()
        for (let i = 10; i < 13; i++) {
            stroke(handle, layer, i)
            magerie.forceRender()
        }
        settle()
        return framePixels(handle)
    } finally {
        handle.release()
        magerie.canvas!.setTimelapseAsyncReadback(true)
    }
}

describe("timelapse capture off the frame path (#766)", () => {
    test("stroke commits record with no synchronous readback, and the log lands", () => {
        if (!magerie.canvas || !magerie.gpu) return skip(missing("canvas", "gpu"))
        const handle = magerie.canvas.create(SIZE, SIZE)!
        try {
            const layer = handle.addLayer()
            handle.startTimelapseRecording()
            settle()
            magerie.canvas.resetTimelapseCaptureStats()
            for (let i = 0; i < 5; i++) {
                stroke(handle, layer, i)
                settle()
            }
            const s = stats()
            // Liveness: the Base and the five strokes were read back.
            expect(s.asyncReadbacks).toBeGreaterThanOrEqual(6)
            expect(s.syncReadbacks).toBe(0)
            expect(s.failedReadbacks).toBe(0)
            expect(handle.timelapseFrameCount()).toBe(6)
        } finally {
            handle.release()
        }
    })

    test("the async log is pixel-identical to the synchronous one, readbacks overlapping", () => {
        if (!magerie.canvas || !magerie.gpu) return skip(missing("canvas", "gpu"))
        magerie.canvas.resetTimelapseCaptureStats()
        const viaSync = record(false)
        const syncStats = stats()
        magerie.canvas.resetTimelapseCaptureStats()
        const viaAsync = record(true)
        const asyncStats = stats()
        // Liveness: each run took the path it claims.
        expect(syncStats.asyncReadbacks).toBe(0)
        expect(syncStats.syncReadbacks).toBeGreaterThanOrEqual(14)
        expect(asyncStats.syncReadbacks).toBe(0)
        expect(asyncStats.asyncReadbacks).toBeGreaterThanOrEqual(14)

        expect(viaAsync.length).toBe(viaSync.length)
        const differ: number[] = []
        for (let k = 0; k < viaSync.length; k++) if (!deepEqual(viaSync[k], viaAsync[k])) differ.push(k)
        expect(differ).toEqual([])
    })

    test("a failed readback bridges at the next event; the replay still ends on the canvas", () => {
        if (!magerie.canvas || !magerie.gpu) return skip(missing("canvas", "gpu"))
        const handle = magerie.canvas.create(SIZE, SIZE)!
        try {
            const layer = handle.addLayer()
            handle.startTimelapseRecording()
            stroke(handle, layer, 0)
            settle()
            magerie.canvas.resetTimelapseCaptureStats()
            magerie.canvas.failTimelapseReadbacks(1)
            stroke(handle, layer, 1)   // its patch is lost
            settle()
            stroke(handle, layer, 2)   // promoted to a full-canvas Bridge
            settle()
            expect(stats().failedReadbacks).toBe(1)

            const frames = handle.timelapseFrameCount()
            const last = magerie.gpu.readbackTexture(handle.renderTimelapseFrame(frames - 1) as string)!
            const live = magerie.gpu.readbackTexture(handle.compositeTextureId())!
            expect(last.data).toEqual(live.data)
        } finally {
            magerie.canvas.failTimelapseReadbacks(0)
            handle.release()
        }
    })

    test("the app is asked to keep ticking while a capture is on its way", () => {
        if (!magerie.canvas || !magerie.gpu) return skip(missing("canvas", "gpu"))
        const handle = magerie.canvas.create(SIZE, SIZE)!
        try {
            const layer = handle.addLayer()
            handle.startTimelapseRecording()
            settle()
            expect(stats().pendingWork).toBe(false)
            stroke(handle, layer, 0)
            expect(stats().pendingWork).toBe(true)
            settle()
            expect(stats().pendingWork).toBe(false)
        } finally {
            handle.release()
        }
    })

    test("a flush with readbacks in flight waits for them; a teardown drops them", () => {
        if (!magerie.canvas || !magerie.gpu) return skip(missing("canvas", "gpu"))
        const handle = magerie.canvas.create(SIZE, SIZE)!
        try {
            const layer = handle.addLayer()
            handle.startTimelapseRecording()
            for (let i = 0; i < 4; i++) stroke(handle, layer, i)
            // No frame ran, so the last capture is still on its way (a
            // capture lands at a later one at the earliest; earlier ones may
            // have, #1288).
            expect(stats().pendingWork).toBe(true)
            expect(handle.timelapseFrameCount()).toBe(5)
            for (let i = 4; i < 8; i++) stroke(handle, layer, i)
            expect(stats().pendingWork).toBe(true)
        } finally {
            handle.release()
        }
        // The released canvas took its in-flight captures with it.
        expect(stats().pendingWork).toBe(false)
        settle()
    })

    test("the Timelapse node renders after commits without flushing the recording (P1-5)", () => {
        if (!magerie.canvas || !magerie.gpu) return skip(missing("canvas", "gpu"))
        const params = { ...(videoTimelapseNode.getDefaultParams?.() as unknown as Record<string, unknown>), pacing: "asDrawn" }
        const node = {
            id: "tlP15", type: "videoTimelapse", x: 40, y: 40,
            width: videoTimelapseNode.width, height: videoTimelapseNode.height, label: "Timelapse",
            inputs: [{ id: "tlP15-in-image", name: "Image", type: "image" }],
            outputs: [{ id: "tlP15-out-video", name: "Video", type: "video" }],
            params,
        } as unknown as GraphNode
        // The board re-renders the node after every paint commit; `bump`
        // stands in for that.
        let bump = () => {}
        function Host() {
            const [, setN] = React.useState(0)
            bump = () => setN(n => n + 1)
            return <VideoTimelapseNode node={node} getScale={() => 1} isSelected={false} upstreamImageId="imgP15"
                chrome={{ onSelect: () => {}, onMove: () => {} }} onButtonPress={() => {}} onParamChange={() => {}} />
        }
        mountWithProviders(<Host />)
        flushAll()

        const session = createNativeStrokeSession(SIZE, SIZE)!
        const handle = magerie.canvas.get(session.canvasId)!
        registerPaintSession("imgP15", session)
        try {
            const layer = session.addLayer()
            session.startTimelapseRecording()
            settle()
            magerie.canvas.resetTimelapseCaptureStats()
            // Three commits, no frame between: the last is still on its way
            // (earlier ones may have landed at the next commit, #1288).
            for (let i = 0; i < 3; i++) {
                const t0 = Date.now()
                while (Date.now() - t0 < 3) { /* distinct stamps: As-drawn needs timing */ }
                stroke(handle, layer, i)
            }
            expect(stats().pendingWork).toBe(true)

            bump()
            flushAll()
            // Liveness: the node read the recording, counting what is on its
            // way (Base + 3 = 4 states, 3 steps), with As-drawn timing.
            expect(getText("timelapse-coverage-tlP15")).toBe("Covers the whole session (3 steps)")
            // ...and nothing was read back or waited for to do it.
            const s = stats()
            expect(s.waitedReadbacks).toBe(0)
            expect(s.syncReadbacks).toBe(0)
            settle()
            expect(handle.timelapseFrameCount()).toBe(4)
        } finally {
            unregisterPaintSession("imgP15")
            session.release()
        }
    })

    test("a burst at the memory ceiling sheds captures, never waits; later captures cover them and the replay ends on the canvas (#921)", () => {
        if (!magerie.canvas || !magerie.gpu) return skip(missing("canvas", "gpu"))
        const burst = (ceiling: number | null, strokes: number) => {
            magerie.canvas!.setTimelapseCaptureCeiling(ceiling)
            const handle = magerie.canvas!.create(SIZE, SIZE)!
            try {
                const layer = handle.addLayer()
                handle.startTimelapseRecording()
                // The Base (a whole-canvas patch, larger than the tight
                // ceiling, which may go alone) lands at the first stroke.
                stroke(handle, layer, 0)
                settle()
                magerie.canvas!.resetTimelapseCaptureStats()
                const before = handle.timelapseFrameCount()
                // Commits back to back: no frame, no drain between them.
                for (let i = 1; i <= strokes; i++) stroke(handle, layer, i)
                const s = stats()
                settle()
                const frames = framePixels(handle)
                const live = magerie.gpu!.readbackTexture(handle.compositeTextureId())!.data
                return { s, frames, before, live, recorded: frames.length - before }
            } finally {
                handle.release()
                magerie.canvas!.setTimelapseCaptureCeiling(null)
            }
        }
        const lastIsLive = (r: ReturnType<typeof burst>) => deepEqual(r.frames[r.frames.length - 1], r.live)
        const roomy = burst(null, 40)
        // Below one patch: a capture goes only with nothing in flight.
        const tight = burst(1, 40)
        // One stroke's capture on its way (its crop and readback staging),
        // measured here, before any encode starts.
        const one = burst(null, 1).s.peakCaptureBytes
        // Room for one capture on its way beside the next (#1114). A burst
        // runs no frames, so each commit meets the previous stroke's capture
        // still in flight, and past that one the burst sheds, whatever the
        // GPU timing. Half the roomy burst's peak was not that: one encode's
        // mirror-tile copy (the whole 256^2 tile) set the peak, and under
        // shader validation the readbacks keep up, so a burst at half of it
        // never got there.
        const MID = 2 * one
        const mid = burst(MID, 40)
        // An agent drawing a few hundred strokes at once.
        const agent = burst(MID, 300)
        console.log(`[ceiling-shed] one capture ${one} bytes, mid ceiling ${MID}, roomy peak ${roomy.s.peakCaptureBytes}`)
        for (const [name, r, n] of [["tight", tight, 40], ["mid", mid, 40], ["agent", agent, 300]] as const) {
            console.log(`[ceiling-shed] ${name}: ${n} strokes in a burst -> ${r.recorded} frames, ${r.s.ceilingSheds} sheds, ${r.s.ceilingWaits} waits`)
        }
        // Liveness: the tight and mid bursts met the ceiling, the roomy one never.
        expect(one).toBeGreaterThan(0)
        expect(tight.s.ceilingSheds).toBeGreaterThan(0)
        expect(mid.s.ceilingSheds).toBeGreaterThan(0)
        expect(agent.s.ceilingSheds).toBeGreaterThan(0)
        expect(roomy.s.ceilingSheds).toBe(0)
        expect(roomy.recorded).toBe(40)
        for (const r of [tight, mid, agent]) {
            // No capture waited on the stroke path, none encoded inline.
            expect(r.s.ceilingWaits).toBe(0)
            expect(r.s.inlineEncodes).toBe(0)
            expect(r.s.failedReadbacks).toBe(0)
            // The replay ends on the canvas, exactly.
            expect(lastIsLive(r)).toBe(true)
        }
        // The memory held: one capture in flight past the ceiling, at most
        // the shed union's (the whole canvas: crop, staging, a tile copy).
        expect(tight.s.peakCaptureBytes).toBeLessThanOrEqual(SIZE * SIZE * 4 * 3)
        // A shed coalesces strokes into one frame; it never loses the run.
        expect(tight.recorded).toBeLessThan(40)
        expect(tight.recorded).toBeGreaterThan(1)
        expect(deepEqual(tight.frames[tight.frames.length - 1], roomy.frames[roomy.frames.length - 1])).toBe(true)
        // Frames before the first shed are the roomy log's.
        expect(tight.frames.slice(0, tight.before + 1).every((f, k) => deepEqual(f, roomy.frames[k]))).toBe(true)
    })
})

describe("brush-motion ticks leave the commit room (#766 reviewer P2 #4)", () => {
    test("ticks that fill the capture ceiling no longer make the stroke's commit wait", () => {
        if (!magerie.canvas || !magerie.gpu) return skip(missing("canvas", "gpu"))
        const S = 512
        const full = S * S * 4 * 2   // a full-canvas patch: crop + its staging
        // Synchronous reads: a front over the mid-stroke area gate (256^2)
        // waits for pen-up, so nothing drains during the stroke.
        magerie.canvas.setTimelapseAsyncReadback(false)
        magerie.canvas.setTimelapseCaptureCeiling(full * 3)
        const handle = magerie.canvas.create(S, S)!
        try {
            const layer = handle.addLayer()
            handle.startTimelapseRecording()
            handle.setTimelapseDabCapture(true)
            handle.beginStroke(layer, opts(1, 0, 0))
            handle.dab(40, 40, 8, 1, 0)
            handle.commitStroke()
            settle()
            const before = handle.timelapseFrameCount()
            magerie.canvas.resetTimelapseCaptureStats()

            // Each frame's dabs span the canvas, so every tick queues a
            // full-canvas patch, paced at the tick rate.
            handle.beginStroke(layer, opts(0, 0, 1))
            for (let k = 0; k < 8; k++) {
                handle.dab(10, 10 + k, 8, 1, 0)
                handle.dab(S - 10, S - 10 - k, 8, 1, 0)
                magerie.forceRender()
                const t0 = Date.now()
                while (Date.now() - t0 < 40) { /* past the tick interval */ }
            }
            handle.commitStroke()
            const s = stats()
            settle()
            // Liveness: brush motion was recorded (ticks between the commits).
            expect(handle.timelapseFrameCount()).toBeGreaterThan(before + 1)
            expect(s.ceilingWaits).toBe(0)
            expect(s.peakCaptureBytes).toBeLessThanOrEqual(full * 3)
        } finally {
            handle.release()
            magerie.canvas.setTimelapseCaptureCeiling(null)
            magerie.canvas.setTimelapseAsyncReadback(true)
        }
    })
})
