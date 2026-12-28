// The native canvas shows layer filters, and the timelapse records them
// (#766, reviewer P2 #3).
//
// A layer filter runs in the pipeline; its output reaches the native canvas
// as a retained per-layer texture (`canvas.setLayerFilterTexture`, pushed by
// node-graph/hooks/layerFilterSync). Here the pushes are made directly, with
// solid textures standing in for filter output, so each pixel tells which
// state a capture saw.

import { describe, test, expect, skip, afterEach, missing } from "./framework"
import { createNativeStrokeSession } from "../src/canvas"
import type { NativeStrokeSession } from "../src/canvas"

const S = 64
type Rgb = [number, number, number]

let session: NativeStrokeSession | null = null
let layer = ""

function releaseSession(): void {
    session?.release()
    session = null
}

function canvas() {
    return magerie.canvas!.get(session!.canvasId)!
}

function solid([r, g, b]: Rgb): string {
    return magerie.gpu!.createBlankTexture(S, S, r, g, b, 1)
}

function pixel(tex: string, x: number, y: number): Rgb {
    const rb = magerie.gpu!.readbackTexture(tex)!
    const i = (y * rb.width + x) * 4
    return [rb.data[i], rb.data[i + 1], rb.data[i + 2]]
}

const RED: Rgb = [1, 0, 0], BLUE: Rgb = [0, 0, 1], YELLOW: Rgb = [1, 1, 0], MAGENTA: Rgb = [1, 0, 1], CYAN: Rgb = [0, 1, 1]
const is = ([r, g, b]: Rgb, [er, eg, eb]: Rgb) =>
    Math.abs(r - er * 255) < 40 && Math.abs(g - eg * 255) < 40 && Math.abs(b - eb * 255) < 40

function start(): boolean {
    if (!magerie.gpu || !magerie.canvas) return false
    session = createNativeStrokeSession(S, S)!
    session.startTimelapseRecording()
    layer = session.addLayer()
    stroke([0, 1, 0], 16, 16)
    return true
}

function stroke([r, g, b]: Rgb, x: number, y: number): void {
    session!.begin(layer, { size: 8, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { r, g, b, a: 1 } })
    session!.dab(x, y, 4, 1, 0)
    session!.commit()
}

/** The last recorded frame (rendering it lands a pending layer op: a boundary). */
function lastFrame(): string {
    return session!.renderTimelapseFrame(session!.timelapseFrameCount() - 1)
}

function frames(bytes: Uint8Array | undefined): number {
    if (!bytes) return 0
    // A manifest over the session's segments: read its index.
    const peek = magerie.canvas!.peekTimelapseBytes(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
    if (peek) return peek.frames
    const probe = createNativeStrokeSession(S, S)!
    probe.loadTimelapse(bytes)
    const n = probe.timelapseFrameCount()
    probe.release()
    return n
}

describe("layer filter output on the native canvas and in the timelapse (#766)", () => {
    afterEach(releaseSession)

    test("filter add, edit (a drag of ticks), remove: one coalesced layer op each; a catch-up records nothing", () => {
        if (!start()) return skip(missing("gpu", "canvas"))
        const n0 = session!.timelapseFrameCount()

        canvas().setLayerFilterTexture(layer, solid(RED), true)
        expect(session!.timelapseFrameCount()).toBe(n0 + 1)
        expect(is(pixel(lastFrame(), 40, 40), RED)).toBe(true)

        for (const c of [BLUE, YELLOW, MAGENTA]) canvas().setLayerFilterTexture(layer, solid(c), true)
        expect(session!.timelapseFrameCount()).toBe(n0 + 2)
        expect(is(pixel(lastFrame(), 40, 40), MAGENTA)).toBe(true)

        // Another layer's paint re-ran the filter: a new texture, same graph.
        canvas().setLayerFilterTexture(layer, solid(CYAN), false)
        expect(session!.timelapseFrameCount()).toBe(n0 + 2)
        expect(is(pixel(canvas().compositeTextureId(), 40, 40), CYAN)).toBe(true)

        canvas().setLayerFilterTexture(layer, "", true)
        expect(session!.timelapseFrameCount()).toBe(n0 + 3)
        const last = lastFrame()
        expect(is(pixel(last, 16, 16), [0, 1, 0])).toBe(true)   // the raw stroke
        expect(is(pixel(last, 40, 40), CYAN)).toBe(false)
    })

    test("a stroke on a filtered layer is recorded with the filter's output for it, at its own time", () => {
        if (!start()) return skip(missing("gpu", "canvas"))
        const before = Date.now()
        canvas().setLayerFilterTexture(layer, solid(RED), true)
        lastFrame()
        const n = session!.timelapseFrameCount()

        stroke([0, 1, 0], 48, 48)
        // Held: the composite still shows the filter's output from before it.
        expect(session!.timelapseQueuedFrameCount()).toBe(n + 1)
        const heldAt = Date.now()
        while (Date.now() - heldAt < 80) { /* the pipeline takes a while */ }

        canvas().setLayerFilterTexture(layer, solid(BLUE), false)
        expect(session!.timelapseFrameCount()).toBe(n + 1)
        const last = lastFrame()
        expect(is(pixel(last, 48, 48), BLUE)).toBe(true)
        expect(is(pixel(last, 4, 60), BLUE)).toBe(true)   // a filter reaches past the stroke
        // Stamped at the stroke, not when the output arrived 80 ms later. The
        // bound is this run's own time from before the filter to the stroke's
        // end, never a fixed one: a loaded box took 87 ms over the two (the
        // Windows full of 21 Dec 2026).
        const times = session!.timelapseEventTimesMs()
        const slack = 5   // two clocks, each rounded to the ms
        expect(times[n] - times[n - 1]).toBeLessThanOrEqual(heldAt - before + slack)
    })

    test("a stroke on a filtered layer followed at once by a save is recorded, twice running", () => {
        if (!start()) return skip(missing("gpu", "canvas"))
        canvas().setLayerFilterTexture(layer, solid(RED), true)
        lastFrame()
        const n = session!.timelapseFrameCount()
        // The filter has not caught up, so the held capture lands from what
        // the canvas shows: the stroke's live filter preview (the override
        // liveFilterStroke keeps until the pipeline delivers). Without it the
        // canvas still shows the old output, byte-identical to the frame
        // before, and the recorder's duplicate-still dedup drops it.
        stroke([0, 1, 0], 48, 48)
        canvas().setLayerDisplayTexture(layer, solid(BLUE))
        expect(frames(session!.serializeTimelapse())).toBe(n + 1)

        stroke([0, 1, 0], 20, 48)
        canvas().setLayerDisplayTexture(layer, solid(YELLOW))
        expect(frames(session!.serializeTimelapse())).toBe(n + 2)
    })

    // A held capture landed by force before the filter's output for its
    // pixels arrived records the canvas as it was: the old output, the same
    // frame as before, which the dedup drops. The output's arrival records
    // the canvas once more, so the timelapse ends on what the person sees.
    // (A tap whose down and up land inside one frame has no live preview.)
    test("a stroke landed by a save before its filter output arrives is recorded when the output arrives", () => {
        if (!start()) return skip(missing("gpu", "canvas"))
        canvas().setLayerFilterTexture(layer, solid(RED), true)
        lastFrame()
        const n = session!.timelapseFrameCount()
        stroke([0, 1, 0], 48, 48)
        expect(session!.timelapseQueuedFrameCount()).toBe(n + 1)   // held
        expect(frames(session!.serializeTimelapse())).toBe(n)      // landed stale, deduped
        canvas().setLayerFilterTexture(layer, solid(BLUE), false)
        expect(session!.timelapseFrameCount()).toBe(n + 1)
        expect(is(pixel(lastFrame(), 48, 48), BLUE)).toBe(true)
    })

    test("a stroke landed by a frame count before its filter output arrives is recorded when the output arrives", () => {
        if (!start()) return skip(missing("gpu", "canvas"))
        canvas().setLayerFilterTexture(layer, solid(RED), true)
        lastFrame()
        const n = session!.timelapseFrameCount()
        stroke([0, 1, 0], 48, 48)
        expect(session!.timelapseQueuedFrameCount()).toBe(n + 1)
        expect(session!.timelapseFrameCount()).toBe(n)
        canvas().setLayerFilterTexture(layer, solid(BLUE), false)
        expect(session!.timelapseFrameCount()).toBe(n + 1)
        expect(is(pixel(lastFrame(), 48, 48), BLUE)).toBe(true)
    })

    test("a stroke landed by the hold's time limit is recorded again when its filter output arrives", () => {
        if (!start()) return skip(missing("gpu", "canvas"))
        canvas().setLayerFilterTexture(layer, solid(RED), true)
        lastFrame()
        const n = session!.timelapseFrameCount()
        stroke([0, 1, 0], 48, 48)
        const heldAt = Date.now()
        while (Date.now() - heldAt < 1600) { /* past CanvasRecorder::kMaxHoldMs (1.5 s) */ }
        magerie.forceRender()   // App::Update ticks the canvases: the limit lands the held stroke
        canvas().setLayerFilterTexture(layer, solid(BLUE), false)
        expect(session!.timelapseFrameCount()).toBe(n + 1)
        expect(is(pixel(lastFrame(), 48, 48), BLUE)).toBe(true)
        // Liveness: the limit landed it (deduped), so frame n is the arrival's
        // capture, stamped then; a capture still held at the arrival keeps
        // the stroke's own stamp.
        const times = session!.timelapseEventTimesMs()
        expect(times[n] - times[n - 1]).toBeGreaterThanOrEqual(1400)
    })

    test("an arrival that changes nothing visible after a forced landing adds no frame", () => {
        if (!start()) return skip(missing("gpu", "canvas"))
        canvas().setLayerFilterTexture(layer, solid(RED), true)
        lastFrame()
        const n = session!.timelapseFrameCount()
        stroke([0, 1, 0], 48, 48)
        expect(session!.timelapseFrameCount()).toBe(n)
        // The filter's output covers the stroke: the same solid red again.
        canvas().setLayerFilterTexture(layer, solid(RED), false)
        expect(session!.timelapseFrameCount()).toBe(n)
        // Liveness: that arrival used up the forced landing's mark, so a
        // later catch-up is an ordinary one and records nothing.
        canvas().setLayerFilterTexture(layer, solid(BLUE), false)
        expect(session!.timelapseFrameCount()).toBe(n)
    })

    test("the canvas keeps the filter output alive after the pipeline drops it, then lets it go", () => {
        if (!start()) return skip(missing("gpu", "canvas"))
        const tex = solid(RED)
        canvas().setLayerFilterTexture(layer, tex, true)
        magerie.gpu!.releaseTexture(tex)   // the pipeline's cache evicts its ref
        expect(magerie.gpu!.hasTexture(tex)).toBe(true)

        stroke([0, 1, 0], 48, 48)
        expect(is(pixel(canvas().compositeTextureId(), 8, 40), RED)).toBe(true)

        canvas().setLayerFilterTexture(layer, "", true)
        expect(magerie.gpu!.hasTexture(tex)).toBe(false)
    })
})
