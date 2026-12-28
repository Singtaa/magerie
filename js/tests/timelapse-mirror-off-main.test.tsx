// The timelapse mirror written off the main thread (#1141).
//
// Every capture's pixels go into the mirror (the recording's last frame, a
// canvas-size CPU copy) in log order, so the next patch can be masked over
// it. That copy ran on the main thread as each capture landed: at 4096^2 a
// whole-canvas capture (a Base, a resize, a layer op) was a 64 MB alloc and
// copy there, and a big stroke's patch two copies of its rect, so a stroke's
// capture showed up in the next stroke's first frame (on Windows: 45-55 ms over
// 2-3 frames). Now each capture's encode worker runs the mirror writes owed up
// to its own, in order, before it encodes; the main thread keeps the
// bookkeeping only.
//
// Pinned here, each case recorded twice from the same operations: writes off
// the main thread, and on it (setTimelapseMirrorOffMain(false), the pre-#1141
// path). The two recordings are the same bytes: every event's kind, encoding,
// rect, canvas size and payload, all but its time stamp; and they replay to
// the same pixels, frame by frame. The off-main run writes the mirror on the
// main thread not once (mainMirrorWrites), and it did write (tile copies,
// masked events).
//  - strokes back to back with no frame between, crossing hash tiles, over
//    a textured ground: many writes owed at once, run by whichever worker
//    reaches them first;
//  - a layer op, undo and redo, and a resize to new dims while writes are
//    still owed for the old ones;
//  - a stop and a restart (the mirror released and founded again).

import { describe, test, expect, readTexture, diffPixels, Pixels } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"
import { PATCH_MASKED, readInlineTimelapse, type TimelapseEvent } from "./test-helpers"

type Handle = NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>

// Not a multiple of the 256 px hash tile, so patches cross tiles and edges.
const SIZE = 600

const opts = (r: number, g: number, b: number): CanvasStrokeOpts => ({
    size: 40, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { r, g, b, a: 1 },
})

const stats = () => magerie.canvas!.timelapseCaptureStats()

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

/** A stroke of three dabs, 80-200 px across, somewhere new each `i`. */
function stroke(handle: Handle, layer: string, i: number): void {
    handle.beginStroke(layer, opts((i * 37 % 255) / 255, (i * 91 % 255) / 255, (i * 53 % 255) / 255))
    const x = 30 + (i * 131) % (SIZE - 220)
    const y = 30 + (i * 197) % (SIZE - 120)
    handle.dab(x, y, 20, 1, 0)
    handle.dab(x + 70 + (i % 3) * 40, y + 30, 20, 1, 0)
    handle.dab(x + 150, y + 60, 20, 1, 0)
    handle.commitStroke()
}

/** The layer becomes seeded noise at w x h (a resize: a whole-canvas event). */
function ground(handle: Handle, layer: string, w = SIZE, h = SIZE): void {
    const bytes = new Uint8Array(w * h * 4)
    let s = 12345
    for (let i = 0; i < bytes.length; i += 4) {
        for (let c = 0; c < 3; c++) {
            s = (s * 1103515245 + 12345) >>> 0
            bytes[i + c] = (s >>> 16) & 255
        }
        bytes[i + 3] = 255
    }
    const gpu = magerie.gpu!
    const src = gpu.createTextureFromRGBA(bytes, w, h)
    const tex = gpu.createBlankTexture(w, h, 0, 0, 0, 0)
    gpu.blitTexture(tex, src, 0, 0, 0, 0, w, h, 0, 1)
    gpu.releaseTexture(src)
    expect(handle.resizeCanvas(w, h, [layer, tex])).toBe(true)
    gpu.releaseTexture(tex)
}

/** Every frame of the recording, replayed and read back (a copy each: the
 *  replay may reuse its texture). */
function framePixels(handle: Handle): Pixels[] {
    const out: Pixels[] = []
    const count = handle.timelapseFrameCount()
    for (let k = 0; k < count; k++) {
        const p = readTexture(handle.renderTimelapseFrame(k))
        out.push(new Pixels(p.width, p.height, p.data.slice(), `frame ${k}`))
    }
    return out
}

interface Recording {
    frames: Pixels[]
    events: TimelapseEvent[]
    mainMirrorWrites: number
    tileCopies: number
}

/** `script` on a fresh canvas, the mirror written off the main thread or on
 *  it, settled and read back. */
function record(offMain: boolean, script: (h: Handle, layer: string) => void): Recording {
    magerie.canvas!.setTimelapseMirrorOffMain(offMain)
    settle()
    magerie.canvas!.resetTimelapseCaptureStats()
    const handle = magerie.canvas!.create(SIZE, SIZE)!
    try {
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        script(handle, layer)
        settle()
        const s = stats()
        const frames = framePixels(handle)
        const log = readInlineTimelapse(handle.serializeTimelapse()!)!
        return { frames, events: log.events, mainMirrorWrites: s.mainMirrorWrites, tileCopies: s.tileCopies }
    } finally {
        handle.release()
        magerie.canvas!.setTimelapseMirrorOffMain(true)
    }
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

/** Every frame alike, exactly (tolerance 0). */
function expectSameFrames(actual: Pixels[], expected: Pixels[]): void {
    expect(actual.length).toBe(expected.length)
    for (let k = 0; k < expected.length; k++) {
        const d = diffPixels(actual[k], expected[k], 0)
        if (d.count) throw new Error(`frame ${k}: ${d.count} pixels differ (max delta ${d.maxDelta}) in ${JSON.stringify(d.bounds)}`)
    }
}

/** Record `script` with the mirror written on the main thread and off it:
 *  the same bytes, the same frames, and no main-thread write off it. */
function expectTwins(script: (h: Handle, layer: string) => void, minMasked: number): { on: Recording; off: Recording } {
    const onMain = record(false, script)
    const offMain = record(true, script)
    // Liveness: the twin wrote on the main thread, the masked patches are
    // there (the mirror was read), and tiles were copied for the workers.
    expect(onMain.mainMirrorWrites).toBeGreaterThan(0)
    expect(offMain.events.filter(e => e.encoding === PATCH_MASKED).length).toBeGreaterThanOrEqual(minMasked)
    expect(offMain.tileCopies).toBeGreaterThan(0)
    // The claim.
    expect(offMain.mainMirrorWrites).toBe(0)
    expectSameEvents(offMain.events, onMain.events)
    expectSameFrames(offMain.frames, onMain.frames)
    return { on: offMain, off: onMain }
}

describe("timelapse mirror off the main thread: the same recording (#1141)", () => {
    test("strokes back to back over a textured ground, crossing tiles", () => {
        const { on } = expectTwins((h, layer) => {
            ground(h, layer)
            // No frame between: the ground's whole-canvas write and the
            // strokes' writes are all owed at once.
            for (let i = 0; i < 10; i++) stroke(h, layer, i)
            magerie.forceRender()
            for (let i = 10; i < 16; i++) stroke(h, layer, i)
            settle()
            for (let i = 16; i < 20; i++) {
                stroke(h, layer, i)
                magerie.forceRender()
            }
        }, 15)
        expect(on.frames.length).toBe(22)   // the Base, the ground, 20 strokes
    })

    test("a layer op, undo and redo, and a resize while writes are owed", () => {
        expectTwins((h, layer) => {
            ground(h, layer)
            for (let i = 0; i < 4; i++) stroke(h, layer, i)
            const props = h.getLayerProps(layer)!
            h.setLayerProps(layer, { ...props, opacity: 0.6 })
            stroke(h, layer, 4)          // lands the layer op, then masks over it
            expect(h.undo()).toBe(true)
            expect(h.undo()).toBe(true)
            expect(h.redo()).toBe(true)
            // New dims with the writes above possibly still owed.
            ground(h, layer, SIZE + 40, SIZE - 24)
            for (let i = 5; i < 9; i++) stroke(h, layer, i)
        }, 6)
    })

    test("a stop and a restart found the mirror again", () => {
        expectTwins((h, layer) => {
            ground(h, layer)
            for (let i = 0; i < 3; i++) stroke(h, layer, i)
            h.stopTimelapseRecording()
            stroke(h, layer, 3)          // missing from the log: it goes stale
            h.startTimelapseRecording()
            for (let i = 4; i < 8; i++) stroke(h, layer, i)
        }, 4)
    })
})
