// Masked timelapse capture (docs/archive/design/timelapse-segments-design.md, "Masked
// patches"): each sub-canvas patch is encoded as the pixels that differ from
// the recording's last frame (the mirror, a CPU copy every capture's pixels
// go into as it materializes, in log order), plus a mask.
//
// Pinned here, each case recorded twice from the same operations: masked,
// and whole (setTimelapseMaskedPatches(false), the twin). The two replay
// byte for byte, frame by frame, and the masked log holds masked events.
// Most cases start on a textured ground, where masking saves bytes and a
// pixel the mask wrongly keeps or drops shows in the frame.
//  - strokes, overlapping, opaque over a transparent layer;
//  - partial alpha, and erasing back to transparent;
//  - undo and redo;
//  - a layer op and a resize, each founding the mirror again (a resize at
//    new dims);
//  - a stop, a stroke while stopped, and the restart's Bridge;
//  - brush motion (DabDeltas within a stroke);
//  - a lost capture (its patch never reaches the mirror) and the Bridge after;
//  - a burst with no frame between commits, at a capture-memory ceiling;
//  - the repeat still: a patch that changes nothing at the last bbox drops
//    from both logs alike;
//  - on an empty layer and on a flat ground as well.
// And the mirror: a canvas-size buffer while recording (the new size after
// a resize), freed on stop and on purge.

import { describe, test, expect } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"
import { PATCH_MASKED, readInlineTimelapse } from "./test-helpers"

type Handle = NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>

const SIZE = 96

const opts = (r: number, g: number, b: number, extra: Partial<CanvasStrokeOpts> = {}): CanvasStrokeOpts => ({
    size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { r, g, b, a: 1 }, ...extra,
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

function stroke(handle: Handle, layer: string, i: number, extra: Partial<CanvasStrokeOpts> = {}): void {
    handle.beginStroke(layer, opts((i * 37 % 255) / 255, (i * 91 % 255) / 255, (i * 53 % 255) / 255, extra))
    const x = 14 + (i * 29) % (SIZE - 28)
    const y = 14 + (i * 47) % (SIZE - 28)
    handle.dab(x, y, 6, 1, 0)
    handle.dab(x + 9, y + 5, 6, 1, 0)
    handle.commitStroke()
}

/** The layer becomes seeded noise (alpha 255, or `alpha` premultiplied),
 *  so kept pixels hold texture: a resize, to w x h (the same size unless
 *  given), so a whole-canvas event. */
function ground(handle: Handle, layer: string, alpha = 255, w = SIZE, h = SIZE): void {
    const bytes = new Uint8Array(w * h * 4)
    let s = 12345
    for (let i = 0; i < bytes.length; i += 4) {
        for (let c = 0; c < 3; c++) {
            s = (s * 1103515245 + 12345) >>> 0
            bytes[i + c] = Math.round(((s >>> 16) & 255) * alpha / 255)
        }
        bytes[i + 3] = alpha
    }
    const gpu = magerie.gpu!
    const src = gpu.createTextureFromRGBA(bytes, w, h)
    const tex = gpu.createBlankTexture(w, h, 0, 0, 0, 0)
    gpu.blitTexture(tex, src, 0, 0, 0, 0, w, h, 0, 1)
    gpu.releaseTexture(src)
    expect(handle.resizeCanvas(w, h, [layer, tex])).toBe(true)
    gpu.releaseTexture(tex)
}

/** A flat opaque ground: one dab whose flat core covers the whole canvas. */
function flatGround(handle: Handle, layer: string): void {
    handle.beginStroke(layer, opts(0.85, 0.8, 0.7, { size: 800 }))
    handle.dab(SIZE / 2, SIZE / 2, SIZE * 4, 1, 0)
    handle.commitStroke()
}

function framePixels(handle: Handle): Uint8Array[] {
    const out: Uint8Array[] = []
    const count = handle.timelapseFrameCount()
    for (let k = 0; k < count; k++) {
        const tex = handle.renderTimelapseFrame(k)
        if (!tex) throw new Error(`frame ${k} did not render`)
        out.push(magerie.gpu!.readbackTexture(tex)!.data.slice())
    }
    return out
}

interface Recording {
    frames: Uint8Array[]
    encodings: number[]
    kinds: number[]
    bytes: number
}

/** `script` on a fresh canvas, masked or whole, settled and read back. */
function record(masked: boolean, script: (h: Handle, layer: string) => void): Recording {
    magerie.canvas!.setTimelapseMaskedPatches(masked)
    const handle = magerie.canvas!.create(SIZE, SIZE)!
    try {
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        script(handle, layer)
        settle()
        const frames = framePixels(handle)
        const log = readInlineTimelapse(handle.serializeTimelapse()!)!
        return { frames, encodings: log.events.map(e => e.encoding), kinds: log.events.map(e => e.kind), bytes: handle.timelapseByteSize() }
    } finally {
        handle.release()
        magerie.canvas!.setTimelapseMaskedPatches(true)
    }
}

function expectSameFrames(actual: Uint8Array[], expected: Uint8Array[]): void {
    expect(actual.length).toBe(expected.length)
    for (let k = 0; k < expected.length; k++) {
        const a = actual[k]
        const b = expected[k]
        for (let p = 0; p < b.length; p++) {
            if (a[p] !== b[p]) throw new Error(`frame ${k}: first difference at pixel ${Math.floor(p / 4) % SIZE},${Math.floor(p / 4 / SIZE)}`)
        }
    }
}

/** Record `script` masked and whole; the two replay alike, frame by frame. */
function expectTwins(script: (h: Handle, layer: string) => void, minMasked = 1): { on: Recording; off: Recording } {
    const off = record(false, script)
    const on = record(true, script)
    expect(off.encodings.includes(PATCH_MASKED)).toBe(false)
    expect(on.encodings.filter(e => e === PATCH_MASKED).length).toBeGreaterThanOrEqual(minMasked)
    expectSameFrames(on.frames, off.frames)
    return { on, off }
}

describe("timelapse masked capture: masked and whole twins replay alike", () => {
    test("strokes", () => {
        const { on, off } = expectTwins((h, layer) => {
            ground(h, layer)
            for (let i = 0; i < 12; i++) stroke(h, layer, i)
        }, 10)
        expect(on.frames.length).toBe(14)
        expect(on.bytes).toBeLessThan(off.bytes)
    })

    test("partial alpha, and erasing back to transparent", () => {
        expectTwins((h, layer) => {
            ground(h, layer, 128)
            for (let i = 0; i < 6; i++) stroke(h, layer, i, { opacity: 0.45 })
            for (let i = 0; i < 6; i++) stroke(h, layer, i + 1, { blendMode: "erase", opacity: i % 2 ? 1 : 0.5 })
        }, 10)
    })

    test("undo and redo", () => {
        expectTwins((h, layer) => {
            ground(h, layer)
            for (let i = 0; i < 4; i++) stroke(h, layer, i)
            expect(h.undo()).toBe(true)
            expect(h.undo()).toBe(true)
            expect(h.redo()).toBe(true)
            stroke(h, layer, 9)
        }, 5)
    })

    test("a layer op and a resize found the mirror again", () => {
        const { on } = expectTwins((h, layer) => {
            ground(h, layer)
            stroke(h, layer, 0)
            const props = h.getLayerProps(layer)!
            h.setLayerProps(layer, { ...props, opacity: 0.6 })
            stroke(h, layer, 1)       // materializes the layer op, then masks over it
            ground(h, layer, 255, SIZE + 16, SIZE - 8)
            stroke(h, layer, 2)
            stroke(h, layer, 3)
        }, 3)
        // After the resize the patches are masked again, at the new dims.
        expect(on.encodings[on.encodings.length - 1]).toBe(PATCH_MASKED)
    })

    test("a stop, a stroke while stopped, and the restart's Bridge", () => {
        const { on } = expectTwins((h, layer) => {
            ground(h, layer)
            stroke(h, layer, 0)
            stroke(h, layer, 1)
            h.stopTimelapseRecording()
            stroke(h, layer, 2)        // missing from the log: it goes stale
            h.startTimelapseRecording()
            stroke(h, layer, 3)        // the Bridge, then masked again
            stroke(h, layer, 4)
        }, 2)
        expect(on.encodings[on.encodings.length - 1]).toBe(PATCH_MASKED)
    })

    test("brush motion", () => {
        const { on } = expectTwins((h, layer) => {
            ground(h, layer)
            h.setTimelapseDabCapture(true)
            for (let s = 0; s < 3; s++) {
                h.beginStroke(layer, opts(0.9, 0.2 * s, 0.1))
                for (let d = 0; d < 3; d++) {
                    // Two dabs apart per tick: the delta's bbox keeps ground.
                    h.dab(10 + d * 28, 20 + s * 24, 4, 1, 0)
                    h.dab(28 + d * 28, 22 + s * 24, 4, 1, 0)
                    const t0 = Date.now()
                    while (Date.now() - t0 < 40) { /* clear the dab tick's pacing interval */ }
                    magerie.forceRender()
                }
                h.commitStroke()
            }
        }, 6)
        const DAB_DELTA = 7
        expect(on.kinds.some((k, i) => k === DAB_DELTA && on.encodings[i] === PATCH_MASKED)).toBe(true)
    })

    test("a lost capture, and the Bridge after it", () => {
        const { on } = expectTwins((h, layer) => {
            ground(h, layer)
            stroke(h, layer, 0)
            settle()
            magerie.canvas!.failTimelapseReadbacks(1)
            stroke(h, layer, 1)        // its readback fails: the log lacks it
            settle()
            stroke(h, layer, 2)        // the Bridge
            stroke(h, layer, 3)
            stroke(h, layer, 4)
        }, 2)
        expect(on.encodings[on.encodings.length - 1]).toBe(PATCH_MASKED)
    })

    test("a burst with no frame between commits, at a capture-memory ceiling", () => {
        // At the ceiling strokes coalesce into a later capture (#921), and
        // where depends on the encoders' timing, so the twins need not keep
        // the same frames. Each ends on the same canvas; the masked one masks.
        magerie.canvas!.setTimelapseCaptureCeiling(SIZE * SIZE * 4 * 3)
        try {
            const script = (h: Handle, layer: string) => {
                ground(h, layer)
                for (let i = 0; i < 30; i++) stroke(h, layer, i)
            }
            const off = record(false, script)
            const on = record(true, script)
            expect(off.encodings.includes(PATCH_MASKED)).toBe(false)
            expect(on.encodings.filter(e => e === PATCH_MASKED).length).toBeGreaterThan(0)
            expectSameFrames(on.frames.slice(-1), off.frames.slice(-1))
        } finally {
            magerie.canvas!.setTimelapseCaptureCeiling(null)
        }
    })

    test("the repeat still drops from both logs alike", () => {
        const { on, off } = expectTwins((h, layer) => {
            ground(h, layer)
            // Twice the same strokes at opacity 0: the same bbox, no pixel
            // changed. The first is a frame; the second, the repeat, is not.
            stroke(h, layer, 0, { opacity: 0 })
            stroke(h, layer, 0, { opacity: 0 })
            stroke(h, layer, 1)
        }, 1)
        expect(off.frames.length).toBe(4)   // Base, ground, the first still, stroke 1
        expect(on.frames.length).toBe(4)
    })

    test("on an empty layer and on a flat ground", () => {
        expectTwins((h, layer) => {
            stroke(h, layer, 0)
            stroke(h, layer, 1)
        }, 2)
        const flat = expectTwins((h, layer) => {
            flatGround(h, layer)
            // The repeat still on the flat ground.
            stroke(h, layer, 0, { opacity: 0 })
            stroke(h, layer, 0, { opacity: 0 })
            for (let i = 0; i < 6; i++) stroke(h, layer, i)
        }, 7)
        expect(flat.on.frames.length).toBe(9)   // Base, ground, the first still, 6 strokes
    })
})

describe("timelapse masked capture: the mirror", () => {
    test("a canvas-size buffer while recording, at the new size after a resize, freed on stop and on purge", () => {
        const handle = magerie.canvas!.create(SIZE, SIZE)!
        try {
            const layer = handle.addLayer()
            expect(handle.timelapseStorage().mirrorBytes).toBe(0)
            handle.startTimelapseRecording()
            stroke(handle, layer, 0)
            settle()
            expect(handle.timelapseStorage().mirrorBytes).toBe(SIZE * SIZE * 4)
            ground(handle, layer, 255, SIZE / 2, SIZE / 2)
            settle()
            expect(handle.timelapseStorage().mirrorBytes).toBe(SIZE * SIZE)
            handle.stopTimelapseRecording()
            expect(handle.timelapseStorage().mirrorBytes).toBe(0)
            handle.startTimelapseRecording()
            handle.purgeTimelapse()
            stroke(handle, layer, 1)   // a fresh Base founds it
            settle()
            expect(handle.timelapseStorage().mirrorBytes).toBe(SIZE * SIZE)
            handle.purgeTimelapse()
            expect(handle.timelapseStorage().mirrorBytes).toBe(0)
        } finally {
            handle.release()
        }
    })
})
