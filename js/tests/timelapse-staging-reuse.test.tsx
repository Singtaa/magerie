// The async readback's staging pool reuses its buffers (#1141).
//
// Every timelapse capture (and history copy) reads back through a staging
// buffer the renderer pools (src/core/renderer/ReadbackStagingPool.h): past
// 64 MB idle the least recently returned go, and a pooled item up to 4x a
// request's bytes serves it. Windows made a new staging texture on every
// BeginReadback, 1.5-15 ms each on the main thread.
//
// Pinned here:
//  - after a 4096^2 Base, strokes of one size take their staging from the
//    pool;
//  - strokes shrinking one after another are served by bigger pooled items,
//    and the recording is the same bytes as one read back synchronously
//    (no staging at all).

import { describe, test, expect } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"
import { readInlineTimelapse, type TimelapseEvent } from "./test-helpers"

type Handle = NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>

const stats = () => magerie.canvas!.timelapseCaptureStats()

const opts = (size: number, i: number): CanvasStrokeOpts => ({
    size, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal",
    color: { r: (i * 37 % 255) / 255, g: (i * 91 % 255) / 255, b: (i * 53 % 255) / 255, a: 1 },
})

/** Run app frames until no capture is on its way anywhere. */
function settle(): void {
    for (let i = 0; i < 4000; i++) {
        magerie.forceRender()
        if (!stats().pendingWork) return
        const t0 = Date.now()
        while (Date.now() - t0 < 1) { /* let the GPU and the encode workers move */ }
    }
    throw new Error("timelapse captures never landed")
}

/** A three-dab stroke of dab radius `r` at (x, y), about 4r + 120 px wide. */
function stroke(handle: Handle, layer: string, x: number, y: number, r: number, i: number): void {
    handle.beginStroke(layer, opts(r * 2, i))
    handle.dab(x, y, r, 1, 0)
    handle.dab(x + 60, y + r, r, 1, 0)
    handle.dab(x + 120, y + 2 * r, r, 1, 0)
    handle.commitStroke()
}

/** Every event alike but its time stamp: the same recording, byte for byte. */
function expectSameEvents(actual: TimelapseEvent[], expected: TimelapseEvent[]): void {
    expect(actual.length).toBe(expected.length)
    for (let k = 0; k < expected.length; k++) {
        const a = actual[k], b = expected[k]
        const head = (e: TimelapseEvent) => [e.kind, e.encoding, e.x, e.y, e.w, e.h, e.canvasW, e.canvasH, e.bytes.length].join(",")
        if (head(a) !== head(b)) throw new Error(`event ${k}: ${head(a)} vs ${head(b)} (kind,encoding,x,y,w,h,canvasW,canvasH,length)`)
        for (let p = 0; p < b.bytes.length; p++) {
            if (a.bytes[p] !== b.bytes[p]) throw new Error(`event ${k}: payload differs at byte ${p} of ${b.bytes.length}`)
        }
    }
}

describe("timelapse readback staging is pooled (#1141)", () => {
    test("strokes after an idle 4096^2 Base take their staging from the pool", () => {
        const STROKES = 8
        const run = (legacy: boolean) => {
            magerie.canvas!.setReadbackStagingLegacy(legacy)
            settle()
            // Both twins from an empty pool, as a fresh process: earlier
            // files leave items idle, and beside any of them the old policy
            // refuses the Base itself, so the fault would not show.
            magerie.canvas!.drainReadbackStaging()
            const handle = magerie.canvas!.create(4096, 4096)!
            try {
                const layer = handle.addLayer()
                handle.startTimelapseRecording()
                // The first stroke's begin takes the Base; it lands, and its
                // 64 MB staging goes idle, before the stroke's own patch.
                handle.beginStroke(layer, opts(60, 0))
                settle()
                handle.dab(200, 200, 30, 1, 0)
                handle.commitStroke()
                settle()
                magerie.canvas!.resetTimelapseCaptureStats()
                for (let i = 1; i <= STROKES; i++) {
                    stroke(handle, layer, 200 + i * 300, 400 + i * 200, 30, i)
                    settle()
                }
                return stats()
            } finally {
                handle.release()
                magerie.canvas!.setReadbackStagingLegacy(false)
            }
        }
        const old = run(true)
        const now = run(false)
        // Liveness: the strokes were read back through staging, and the old
        // policy shows the fault: the idle Base turned each patch away.
        expect(now.asyncReadbacks).toBeGreaterThanOrEqual(STROKES)
        expect(old.asyncReadbacks).toBeGreaterThanOrEqual(STROKES)
        expect(old.stagingRefused).toBeGreaterThanOrEqual(STROKES)
        expect(old.stagingReused).toBe(0)
        // The claim: one size of stroke, each landed before the next, so
        // past the first every one is served from the pool.
        expect(now.stagingReused).toBeGreaterThanOrEqual(STROKES - 1)
        expect(now.stagingCreated).toBeLessThanOrEqual(1)
    })

    test("a bigger pooled staging serves a smaller patch, the same bytes", () => {
        const record = (async: boolean) => {
            magerie.canvas!.setTimelapseAsyncReadback(async)
            settle()
            magerie.canvas!.resetTimelapseCaptureStats()
            const handle = magerie.canvas!.create(1200, 1200)!
            try {
                const layer = handle.addLayer()
                handle.startTimelapseRecording()
                // Shrinking strokes, each landed before the next: some take
                // an item a bucket or two bigger than they ask for.
                let i = 0
                for (const r of [120, 100, 80, 64, 50, 40, 30, 24, 18, 12]) {
                    stroke(handle, layer, 60 + (i % 3) * 330, 60 + Math.floor(i / 3) * 280, r, i)
                    settle()
                    i++
                }
                const s = stats()
                return { events: readInlineTimelapse(handle.serializeTimelapse()!)!.events, s }
            } finally {
                handle.release()
                magerie.canvas!.setTimelapseAsyncReadback(true)
            }
        }
        const sync = record(false)
        const pooled = record(true)
        // Liveness: the sync twin read synchronously, the pooled one through
        // staging, some of it bigger than asked.
        expect(sync.s.syncReadbacks).toBeGreaterThan(0)
        expect(pooled.s.asyncReadbacks).toBeGreaterThanOrEqual(10)
        expect(pooled.s.stagingReusedLarger).toBeGreaterThan(0)
        // The claim.
        expectSameEvents(pooled.events, sync.events)
    })
})
