// Timelapse recording in segments (#766 P1-4, docs/archive/design/timelapse-segments-design.md).
//
// The recorder seals its tail into immutable segment files once the tail
// holds the seal threshold, and drops those bytes from RAM; replay reads them
// back. These pin, at a lowered threshold so a small canvas seals:
//  - RAM stays bounded: resident bytes stay under one threshold plus a patch,
//    while the recorded total keeps growing;
//  - replay through sealed segments is byte-exact against a recording of the
//    same strokes that never sealed, frame by frame and out of order;
//  - a sealed log serializes and loads back byte-exact, and the load seals;
//  - queued GPU crops are counted separately from recorded bytes.

import { describe, test, expect, afterEach } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"

type Handle = NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>

const SEAL = 4 * 1024
const NO_SEAL = 1024 * 1024 * 1024

const strokeOpts = (i: number): CanvasStrokeOpts => ({
    size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal",
    color: { r: (i * 37 % 255) / 255, g: (i * 91 % 255) / 255, b: (i * 53 % 255) / 255, a: 1 },
})

// The same strokes on every canvas: a spread of spots so patches differ.
function paint(handle: Handle, layer: string, n: number): void {
    for (let i = 0; i < n; i++) {
        handle.beginStroke(layer, strokeOpts(i))
        handle.dab(8 + (i * 13) % 48, 8 + (i * 29) % 48, 6, 1, 0)
        handle.commitStroke()
    }
}

function record(sealBytes: number, strokes: number): Handle {
    magerie.canvas!.setTimelapseSegmentBytes(sealBytes)
    const handle = magerie.canvas!.create(64, 64)!
    const layer = handle.addLayer()
    handle.startTimelapseRecording()
    paint(handle, layer, strokes)
    expect(handle.timelapseFrameCount()).toBe(strokes + 1)   // flushes: Base + one per stroke
    handle.finishTimelapseWrites()
    return handle
}

function framePixels(handle: Handle, index: number): Uint8Array {
    const tex = handle.renderTimelapseFrame(index)
    expect(tex.length).toBeGreaterThan(0)
    return new Uint8Array(magerie.gpu!.readbackTexture(tex)!.data)
}

// A fresh, empty segment folder. The folder is content-addressed and shared
// by the process, so these strokes' segments may already be there from an
// earlier file that painted the same bytes (#789): a write then finds its file
// and counts nothing.
function freshFolder(): string {
    const f = magerie.fs.join(magerie.fs.tempDir, `magerie-tl-segments-test-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    magerie.fs.mkdir(f, true)
    magerie.canvas!.setTimelapseSegmentFolder(f)
    return f
}

function segmentFiles(folder: string): string[] {
    const list = magerie.fs.readDir(folder)
    return list.ok ? list.value.filter(e => e.name.endsWith(".tlseg")).map(e => e.path) : []
}

describe("timelapse segments (#766 P1-4)", () => {
    const made: Handle[] = []
    const folders: string[] = []
    afterEach(() => {
        for (const h of made.splice(0)) h.release()
        magerie.canvas!.setTimelapseSegmentBytes(null)
        magerie.canvas!.setTimelapseSegmentFolder(null)
        for (const f of folders.splice(0)) {
            for (const p of segmentFiles(f)) magerie.fs.delete(p)
            magerie.fs.delete(f)
        }
    })

    test("sealed segments leave RAM while the recording keeps growing", () => {
        const folder = freshFolder()
        folders.push(folder)
        const written = magerie.canvas!.timelapseSegments().filesWritten
        const h = record(SEAL, 40)
        made.push(h)
        const s = h.timelapseStorage()
        expect(s.bytes).toBe(h.timelapseByteSize())
        expect(s.bytes).toBeGreaterThan(4 * SEAL)            // many seals' worth recorded
        expect(s.segments).toBeGreaterThan(2)
        expect(s.writtenSegments).toBe(s.segments)           // all on disk
        // RAM holds the tail only: under one threshold (the tail seals once
        // it reaches it, so it ends below).
        expect(s.residentBytes).toBeLessThan(SEAL)
        expect(magerie.canvas!.timelapseSegments().folder).toBe(folder)
        expect(segmentFiles(folder).length).toBeGreaterThan(0)
        expect(magerie.canvas!.timelapseSegments().filesWritten - written).toBe(segmentFiles(folder).length)
    })

    test("replay through sealed segments is byte-exact against an unsealed recording", () => {
        const plain = record(NO_SEAL, 30)
        made.push(plain)
        expect(plain.timelapseStorage().segments).toBe(0)
        const sealed = record(SEAL, 30)
        made.push(sealed)
        expect(sealed.timelapseStorage().segments).toBeGreaterThan(1)
        expect(sealed.timelapseStorage().residentBytes).toBeLessThan(plain.timelapseStorage().residentBytes)

        const frames = plain.timelapseFrameCount()
        expect(sealed.timelapseFrameCount()).toBe(frames)
        // In order (the bake's walk), then backward and random (rebuilds
        // from the Base, through every segment).
        const order: number[] = []
        for (let i = 0; i < frames; i++) order.push(i)
        order.push(frames - 1, 0, 17, 3, 29, 12)
        for (const i of order) {
            expect(framePixels(sealed, i)).toEqual(framePixels(plain, i))
        }
    })

    test("a sealed log serializes and loads back byte-exact, and the load seals", () => {
        const plain = record(NO_SEAL, 24)
        made.push(plain)
        const sealed = record(SEAL, 24)
        made.push(sealed)
        const bytes = sealed.serializeTimelapse()!
        expect(bytes.byteLength).toBeGreaterThan(sealed.timelapseByteSize())

        magerie.canvas!.setTimelapseSegmentBytes(SEAL)
        const loaded = magerie.canvas!.create(64, 64)!
        made.push(loaded)
        expect(loaded.loadTimelapse(bytes)).toBe(true)
        loaded.finishTimelapseWrites()
        const s = loaded.timelapseStorage()
        expect(s.bytes).toBe(sealed.timelapseByteSize())
        expect(s.segments).toBeGreaterThan(1)
        expect(s.residentBytes).toBeLessThan(SEAL)
        expect(loaded.timelapseFrameCount()).toBe(plain.timelapseFrameCount())
        for (let i = 0; i < plain.timelapseFrameCount(); i++) {
            expect(framePixels(loaded, i)).toEqual(framePixels(plain, i))
        }
    })

    test("queued GPU crops are counted apart from recorded bytes", () => {
        // The synchronous readback path, where a crop waits for a frame: the
        // async one (#766) hands a crop whose copy has landed to an encoder
        // at the next capture, so the Base would already have moved on.
        magerie.canvas!.setTimelapseAsyncReadback(false)
        const h = magerie.canvas!.create(64, 64)!
        made.push(h)
        const layer = h.addLayer()
        h.startTimelapseRecording()
        paint(h, layer, 1)
        // The commit only cropped (#488 P2b): no frame ran, so the Base and
        // the stroke wait as GPU crops, not recorded bytes.
        const queued = h.timelapseStorage()
        expect(queued.pendingCropBytes).toBeGreaterThan(64 * 64 * 4 - 1)   // the full-canvas Base
        expect(h.timelapseFrameCount()).toBe(2)                             // flushes
        const landed = h.timelapseStorage()
        expect(landed.pendingCropBytes).toBe(0)
        expect(landed.bytes).toBeGreaterThan(0)
        magerie.canvas!.setTimelapseAsyncReadback(true)
    })
})
