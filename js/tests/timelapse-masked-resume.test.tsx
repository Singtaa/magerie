// A masked recording comes back (docs/archive/design/timelapse-segments-design.md, "Masked
// patches"): the manifest names the log's last frame by its hash, and a
// resume drops the new part's Base only when the Base IS that frame.
// The flags say the canvas should show the log's
// last frame; three paths made them lie, and each keeps the Bridge here, so
// the replay ends on the canvas:
//  - a save inside a held capture's hold (a layer filter behind);
//  - a capture lost just before a save;
//  - a canvas one pixel off the log's last frame (as a recording made on
//    the other platform can be).
// Pinned besides:
//  - a resume whose Base is the parked log's last frame drops it, and the
//    strokes after it are masked;
//  - a parked log that names no last frame (saved before the hash) keeps the
//    Bridge once, and the next save's hash lets the next resume drop it;
//  - a loaded log founds its mirror from the canvas, silently when the hashes
//    match and as the Bridge when they do not; so does a Start after Stop;
//  - a log loaded and serialized again untouched names the frame it was
//    loaded with.

import { describe, test, expect, afterEach, flushAll, settle } from "./framework"
import { createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { createDocument, openDocumentForEdit } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { bakeTimelapseRecordings, restoreTimelapseRecordings } from "../src/app"
import {
    createNativeStrokeSession, registerPaintSession, unregisterPaintSession, clearPendingTimelapses,
    isTimelapseResuming, armTimelapseRecording,
} from "../src/canvas"
import type { NativeStrokeSession } from "../src/canvas"
import { PATCH_MASKED, readInlineTimelapse } from "./test-helpers"
import type { CanvasStrokeOpts } from "../src/magerie"

const NODE = "imgM"
const S = 64
const SEAL = 1024
const STROKES = 12
const HASH_AT = 20   // the v4 header's lastFrame: 64 hex chars

function graph(): Graph {
    return { nodes: [createGraphNode({ type: "image", id: NODE, x: 0, y: 0, params: {} as never })], connections: [] } as unknown as Graph
}

const strokeOpts = (i: number): CanvasStrokeOpts => ({
    size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal",
    color: { r: (i * 37 % 255) / 255, g: (i * 91 % 255) / 255, b: (i * 53 % 255) / 255, a: 1 },
})

function stroke(session: NativeStrokeSession, layer: string, seed: number): void {
    session.begin(layer, strokeOpts(seed))
    session.dab(8 + (seed * 13) % 48, 8 + (seed * 29) % 48, 6, 1, 0)
    session.dab(14 + (seed * 13) % 44, 12 + (seed * 29) % 44, 6, 1, 0)
    session.commit()
}

const handleOf = (session: NativeStrokeSession) => magerie.canvas!.get(session.canvasId)!

function readback(tex: string): Uint8Array {
    return new Uint8Array(magerie.gpu!.readbackTexture(tex)!.data)
}

/** Run app frames until no capture is on its way anywhere. */
function landCaptures(): void {
    for (let i = 0; i < 4000; i++) {
        magerie.forceRender()
        if (!magerie.canvas!.timelapseCaptureStats().pendingWork) return
        const t0 = Date.now()
        while (Date.now() - t0 < 1) { /* let the GPU and the encode worker move */ }
    }
    throw new Error("timelapse captures never landed")
}

function frames(session: NativeStrokeSession): Uint8Array[] {
    const out: Uint8Array[] = []
    for (let i = 0; i < session.timelapseFrameCount(); i++) {
        const tex = session.renderTimelapseFrame(i)
        expect(tex.length).toBeGreaterThan(0)
        out.push(readback(tex))
    }
    return out
}

function firstDifference(a: Uint8Array, b: Uint8Array): string {
    if (a.length !== b.length) return `${a.length} bytes against ${b.length}`
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return `pixel ${Math.floor(i / 4) % S},${Math.floor(i / 4 / S)}`
    }
    return ""
}

function expectSameFrames(actual: Uint8Array[], expected: Uint8Array[]): void {
    expect(actual.length).toBe(expected.length)
    for (let f = 0; f < expected.length; f++) {
        const d = firstDifference(actual[f], expected[f])
        if (d) throw new Error(`frame ${f}: first difference at ${d}`)
    }
}

/** The replay ends on what the canvas shows. */
function expectEndsOnCanvas(session: NativeStrokeSession): void {
    const last = readback(session.renderTimelapseFrame(session.timelapseFrameCount() - 1))
    const d = firstDifference(last, readback(handleOf(session).compositeTextureId()))
    if (d) throw new Error(`the replay's last frame is not the canvas: first difference at ${d}`)
}

function encodings(session: NativeStrokeSession): number[] {
    return readInlineTimelapse(session.serializeTimelapse()!)!.events.map(e => e.encoding)
}

/** The lastFrame a manifest names, "" for zeros. */
function namedLastFrame(bytes: Uint8Array): string {
    const s = String.fromCharCode(...bytes.subarray(HASH_AT, HASH_AT + 64))
    return /^[0-9a-f]{64}$/.test(s) ? s : ""
}

/** `layer` of `session` becomes `rgba`, unrecorded: a same-size resize
 *  before the session records. */
function setLayerPixels(session: NativeStrokeSession, layer: string, rgba: Uint8Array): void {
    const gpu = magerie.gpu!
    const src = gpu.createTextureFromRGBA(rgba, S, S)
    const tex = gpu.createBlankTexture(S, S, 0, 0, 0, 0)
    gpu.blitTexture(tex, src, 0, 0, 0, 0, S, S, 0, 1)
    gpu.releaseTexture(src)
    expect(handleOf(session).resizeCanvas(S, S, [layer, tex])).toBe(true)
    gpu.releaseTexture(tex)
}

function solid(r: number, g: number, b: number): Uint8Array {
    const out = new Uint8Array(S * S * 4)
    for (let i = 0; i < out.length; i += 4) out.set([r, g, b, 255], i)
    return out
}

const dir = () => {
    const d = magerie.fs.join(magerie.fs.tempDir, "magerie-tl-masked-resume-test")
    magerie.fs.mkdir(d, true)
    return d
}
const unique = (tag: string) => `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`

/** A fresh, empty segment folder: a new launch's. */
function freshFolder(): void {
    const f = magerie.fs.join(dir(), unique("segs"))
    magerie.fs.mkdir(f, true)
    magerie.canvas!.setTimelapseSegmentFolder(f)
}

interface Board {
    path: string
    /** The session that recorded it: its pixels are the canvas a reopen shows. */
    ref: NativeStrokeSession
    refLayer: string
    /** Frames in the saved recording. */
    saved: number
    /** The manifest's lastFrame, "" for none. */
    named: string
}

describe("timelapse masked resume: the Base goes only when its hash is the log's last frame", () => {
    const sessions: NativeStrokeSession[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        unregisterPaintSession(NODE)
        for (const s of sessions.splice(0)) s.release()
        for (const h of handles.splice(0)) h.close()
        clearPendingTimelapses()
        magerie.canvas!.setTimelapseSegmentBytes(null)
        magerie.canvas!.setTimelapseSegmentFolder(null)
        magerie.canvas!.setTimelapseLastFrameHash(true)
        magerie.canvas!.failTimelapseReadbacks(0)
    })

    function session(): { s: NativeStrokeSession; layer: string } {
        const s = createNativeStrokeSession(S, S)!
        sessions.push(s)
        return { s, layer: s.addLayer() }
    }

    /** Record STROKES strokes, run `before` (it may leave the log short of
     *  the canvas), and save a document holding the recording in segments. */
    function savedBoard(before: (ref: NativeStrokeSession, layer: string) => void = () => {}): Board {
        magerie.canvas!.setTimelapseSegmentBytes(SEAL)
        const { s: ref, layer: refLayer } = session()
        ref.startTimelapseRecording()
        for (let i = 0; i < STROKES; i++) stroke(ref, refLayer, i)
        landCaptures()
        before(ref, refLayer)
        registerPaintSession(NODE, ref)
        const path = magerie.fs.join(dir(), `${unique("board")}.mage`)
        const created = createDocument(path, "masked-resume")
        if (!created.ok) throw new Error(created.error.message)
        return saveInto(created.value, path, ref, refLayer)
    }

    function saveInto(handle: DocumentHandle, path: string, ref: NativeStrokeSession, refLayer: string): Board {
        handle.updateGraph(graphToDocumentGraph(graph()))
        bakeTimelapseRecordings(graph(), handle)
        const saved = handle.save()
        if (!saved.ok) throw new Error(saved.error.message)
        const manifest = new Uint8Array(handle.readAsset(`timelapse-${NODE}`)!)
        const frameCount = magerie.canvas!.peekTimelapseBytes(manifest.buffer.slice(manifest.byteOffset, manifest.byteOffset + manifest.byteLength) as ArrayBuffer)!.frames
        const handleIndex = handles.indexOf(handle)
        if (handleIndex >= 0) handles.splice(handleIndex, 1)
        handle.close()
        unregisterPaintSession(NODE)
        return { path, ref, refLayer, saved: frameCount, named: namedLastFrame(manifest) }
    }

    function reopen(path: string): DocumentHandle {
        freshFolder()
        const opened = openDocumentForEdit(path, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        handles.push(opened.value)
        restoreTimelapseRecordings(opened.value.document, opened.value)
        return opened.value
    }

    /** As usePainting makes a session at the first paint: the canvas shows
     *  `pixels` (the reopened board's), then the session registers and arms;
     *  then one stroke. The recording comes back off the main thread. */
    async function firstPaint(pixels: Uint8Array, seed: number): Promise<{ s: NativeStrokeSession; layer: string }> {
        const { s, layer } = session()
        setLayerPixels(s, layer, pixels)
        registerPaintSession(NODE, s)
        armTimelapseRecording(s, {})
        stroke(s, layer, seed)
        await settle("!isTimelapseResuming(NODE)", () => !isTimelapseResuming(NODE), { budgetMs: 20000 })
        landCaptures()
        return { s, layer }
    }

    const pixelsOf = (b: Board) => readback(handleOf(b.ref).compositeTextureId())

    test("a Base that is the parked log's last frame goes, and the strokes after it are masked", async () => {
        const board = savedBoard()
        expect(board.named.length).toBe(64)
        reopen(board.path)
        const { s, layer } = await firstPaint(pixelsOf(board), 900)
        stroke(board.ref, board.refLayer, 900)
        for (const seed of [901, 902]) {
            stroke(s, layer, seed)
            stroke(board.ref, board.refLayer, seed)
            landCaptures()
        }
        expect(s.timelapseFrameCount()).toBe(board.saved + 3)
        expectSameFrames(frames(s), frames(board.ref))
        expect(encodings(s)[s.timelapseFrameCount() - 1]).toBe(PATCH_MASKED)
    })

    test("a save inside a held capture's hold keeps the Bridge; the hold landed first, the Base goes", async () => {
        const RED = solid(220, 30, 30)
        const BLUE = solid(30, 40, 220)
        const hold = (resolve: boolean) => (ref: NativeStrokeSession, layer: string) => {
            const gpu = magerie.gpu!
            handleOf(ref).setLayerFilterTexture(layer, gpu.createTextureFromRGBA(RED, S, S), true)
            ref.timelapseFrameCount()   // the filter's layer op lands
            const before = ref.timelapseFrameCount()
            stroke(ref, layer, 77)
            // Held: the composite still shows the filter's output from before it.
            expect(ref.timelapseQueuedFrameCount()).toBe(before + 1)
            // The filter's output for the stroke: what the reopened canvas shows.
            if (resolve) handleOf(ref).setLayerFilterTexture(layer, gpu.createTextureFromRGBA(BLUE, S, S), false)
        }

        const inside = savedBoard(hold(false))
        reopen(inside.path)
        const a = await firstPaint(BLUE, 910)
        expectEndsOnCanvas(a.s)
        expect(a.s.timelapseFrameCount()).toBe(inside.saved + 2)   // the Bridge, the stroke

        const landed = savedBoard(hold(true))
        reopen(landed.path)
        const b = await firstPaint(BLUE, 910)
        expect(b.s.timelapseFrameCount()).toBe(landed.saved + 1)
        expectEndsOnCanvas(b.s)
    })

    test("a capture lost just before a save keeps the Bridge", async () => {
        const board = savedBoard((ref, layer) => {
            const failed = magerie.canvas!.timelapseCaptureStats().failedReadbacks
            magerie.canvas!.failTimelapseReadbacks(1)
            stroke(ref, layer, 88)
            landCaptures()
            expect(magerie.canvas!.timelapseCaptureStats().failedReadbacks).toBe(failed + 1)
        })
        reopen(board.path)
        const { s } = await firstPaint(pixelsOf(board), 920)
        expect(s.timelapseFrameCount()).toBe(board.saved + 2)
        expectEndsOnCanvas(s)
    })

    test("a canvas one pixel off the parked log's last frame keeps the Bridge", async () => {
        const board = savedBoard()
        const pixels = pixelsOf(board)
        const at = (20 * S + 41) * 4
        pixels[at] = pixels[at] === 255 ? 254 : pixels[at] + 1
        pixels[at + 3] = 255
        reopen(board.path)
        const { s } = await firstPaint(pixels, 930)
        expect(s.timelapseFrameCount()).toBe(board.saved + 2)
        expectEndsOnCanvas(s)
    })

    test("a parked log that names no last frame keeps the Bridge once; the next save's hash lets the Base go", async () => {
        const board = savedBoard(() => magerie.canvas!.setTimelapseLastFrameHash(false))
        expect(board.named).toBe("")
        magerie.canvas!.setTimelapseLastFrameHash(true)
        const opened = reopen(board.path)
        const first = await firstPaint(pixelsOf(board), 940)
        expect(first.s.timelapseFrameCount()).toBe(board.saved + 2)
        expectEndsOnCanvas(first.s)

        registerPaintSession(NODE, first.s)
        handles.splice(handles.indexOf(opened), 1)
        const again = saveInto(opened, board.path, first.s, first.layer)
        expect(again.named.length).toBe(64)
        reopen(again.path)
        const second = await firstPaint(readback(handleOf(first.s).compositeTextureId()), 941)
        expect(second.s.timelapseFrameCount()).toBe(again.saved + 1)
        expectEndsOnCanvas(second.s)
    })
})

describe("timelapse masked resume: a log with content founds its mirror from the canvas", () => {
    const sessions: NativeStrokeSession[] = []
    afterEach(() => {
        for (const s of sessions.splice(0)) s.release()
        magerie.canvas!.setTimelapseLastFrameHash(true)
    })

    function recorded(): { s: NativeStrokeSession; layer: string; bytes: Uint8Array } {
        const s = createNativeStrokeSession(S, S)!
        sessions.push(s)
        const layer = s.addLayer()
        s.startTimelapseRecording()
        for (let i = 0; i < 6; i++) stroke(s, layer, i)
        landCaptures()
        return { s, layer, bytes: s.serializeTimelapse()! }
    }

    /** A session showing `pixels` that loads `bytes`, records, and paints
     *  `n` strokes, settling after each. */
    function loadAndPaint(pixels: Uint8Array, bytes: Uint8Array, n: number): NativeStrokeSession {
        const s = createNativeStrokeSession(S, S)!
        sessions.push(s)
        const layer = s.addLayer()
        setLayerPixels(s, layer, pixels)
        s.startTimelapseRecording()
        expect(s.loadTimelapse(bytes)).toBe(true)
        for (let i = 0; i < n; i++) {
            stroke(s, layer, 50 + i)
            landCaptures()
        }
        return s
    }

    test("loaded under its last frame: no frame of its own, and masked from there", () => {
        const { s: ref, bytes } = recorded()
        const loaded = readInlineTimelapse(bytes)!.events.length
        const s = loadAndPaint(readback(handleOf(ref).compositeTextureId()), bytes, 3)
        expect(s.timelapseFrameCount()).toBe(loaded + 3)
        expectEndsOnCanvas(s)
        expect(encodings(s)[loaded + 2]).toBe(PATCH_MASKED)
    })

    test("loaded under another canvas, or naming no last frame: the Bridge", () => {
        const { s: ref, bytes } = recorded()
        const loaded = readInlineTimelapse(bytes)!.events.length
        const pixels = readback(handleOf(ref).compositeTextureId())
        pixels[(9 * S + 9) * 4 + 1] ^= 1
        pixels[(9 * S + 9) * 4 + 3] = 255
        const off = loadAndPaint(pixels, bytes, 2)
        expect(off.timelapseFrameCount()).toBe(loaded + 3)
        expectEndsOnCanvas(off)

        magerie.canvas!.setTimelapseLastFrameHash(false)
        const unnamed = ref.serializeTimelapse()!
        magerie.canvas!.setTimelapseLastFrameHash(true)
        expect(namedLastFrame(unnamed)).toBe("")
        const s = loadAndPaint(readback(handleOf(ref).compositeTextureId()), unnamed, 2)
        expect(s.timelapseFrameCount()).toBe(loaded + 3)
        expectEndsOnCanvas(s)
    })

    test("a Start after Stop with nothing between: no Bridge, and masked from there", () => {
        const { s, layer } = recorded()
        const before = s.timelapseFrameCount()
        s.stopTimelapseRecording()
        expect(s.timelapseStorage().mirrorBytes).toBe(0)
        s.startTimelapseRecording()
        for (let i = 0; i < 3; i++) {
            stroke(s, layer, 60 + i)
            landCaptures()
        }
        expect(s.timelapseFrameCount()).toBe(before + 3)
        expectEndsOnCanvas(s)
        expect(encodings(s)[before + 2]).toBe(PATCH_MASKED)
    })

    test("loaded and serialized again untouched, a log names the frame it was loaded with", () => {
        const { bytes } = recorded()
        const named = namedLastFrame(bytes)
        expect(named.length).toBe(64)
        const s = createNativeStrokeSession(S, S)!
        sessions.push(s)
        expect(s.loadTimelapse(bytes)).toBe(true)
        expect(namedLastFrame(s.serializeTimelapse()!)).toBe(named)
    })
})
