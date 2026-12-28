// An imported picture is stored once (measured 2026-10-17).
//
// An Image node made from an import starts its bottom layer from the import's
// pixels (definition.ts, the bottom-layer bootstrap). That start never got a
// clean stamp, so the first save encoded the unpainted layer as its own PNG:
// a 2.6 MB photo cost 2.6 MB (the import) + 3.2 MB (the layer, a re-encode of
// the same pixels) + its thumbnail. Now the layer is saved as an alias of the
// import's blob (BlobStore::AliasAsset): one blob, two asset rows.
//
// The flow is the app's own: embedFileToHandle (a drop), the Image executor's
// bootstrap, the save bake (bakePaintedTextures) into a real .mage, reopen,
// restoreCanvasData and the executor's decode. A stroke repoints the layer at
// its paint canvas (the stroke registration), and from then on the layer is
// its own picture again.
//
// The timelapse's first frame was the third copy: the first edit records the
// whole canvas as the recording's Base, a fresh PNG of the import's pixels.
// A new paint session now offers the recorder the pictures it starts out
// showing (offerTimelapseSources), and a whole-canvas capture whose pixels
// decode to exactly one of them is recorded as a segment that IS that
// picture's file; the save stores it as one more name for the import's blob
// (BlobStore::AliasBlob). One pixel off, and it is encoded as before.
// The offer reads nothing at the first paint: each picture
// comes into the segment folder on a worker, at every launch, and counts only
// when its bytes hash to the name the document lists.
//
// A file saved before store-once still holds those copies. The person's next
// save compacts it once (meta.picturesStoredOnce): a layer, or a recording's
// leading whole-canvas frames, that decode to exactly the import's pixels
// become more names for its blob, and the file shrinks. One channel of one
// pixel off keeps its own picture. Built here as an older build wrote it: the
// layer stored as a PNG of its own, the recording made with no picture
// offered, so its first frame is encoded into the manifest.

import { describe, describeIf, test, expect, afterEach, beforeEach, wallSleep } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext } from "../src/pipeline"
import { createMockContext, crc32, timelapseResumesLanded, timelapseManifestLayout } from "./test-helpers"
import { createDocument, openDocumentForEdit, embedFileToHandle } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { bakePaintedTextures, restoreCanvasData, bakeTimelapseRecordings, restoreTimelapseRecordings, bakeDocumentAssets } from "../src/app"
import { _getBakeEncodeCountForTests } from "../src/app/testing"
import {
    createNativeStrokeSession, registerPaintSession, unregisterPaintSession, clearPendingTimelapses,
    armTimelapseRecording, offerTimelapseSources,
} from "../src/canvas"
import type { NativeStrokeSession } from "../src/canvas"
import { getNodeRegistry } from "../src/nodes"
import type { Graph } from "../src/graph-model"
import type { ImageParams } from "../src/node-types"

const W = 256
const H = 192
const NODE_ID = "img-stored-once"

/** Instance state for one node, the shape the bake and the executor share. */
class NodeState {
    readonly map = new Map<string, unknown>()
    get = <T,>(_nodeId: string, key: string): T | undefined => this.map.get(key) as T | undefined
    keys = (_nodeId: string): string[] => Array.from(this.map.keys())
    set = (_nodeId: string, key: string, value: unknown): void => {
        if (value === undefined) this.map.delete(key)
        else this.map.set(key, value)
    }
}

/** An opaque picture with noise in every channel: a white or blank start
 *  misses it, and its PNG is big enough to see on disk. */
function pictureRGBA(): Uint8Array {
    const rgba = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            const n = Math.imul(x + 1, 73856093) ^ Math.imul(y + 1, 19349663)
            rgba[i] = n & 255
            rgba[i + 1] = (n >>> 8) & 255
            rgba[i + 2] = (n >>> 16) & 255
            rgba[i + 3] = 255
        }
    }
    return rgba
}

/** The PNG as another program would write it: the same pixels with a tEXt
 *  chunk after IHDR, so its bytes are not what this app's encoder makes. A
 *  re-encode of its pixels can then never dedupe against it by hash. */
function asAnotherProgramsPng(png: ArrayBuffer): ArrayBuffer {
    const src = new Uint8Array(png)
    const text = Array.from("Software\0another program", ch => ch.charCodeAt(0))
    const chunk = new Uint8Array(12 + text.length)
    const view = new DataView(chunk.buffer)
    view.setUint32(0, text.length)
    chunk.set([0x74, 0x45, 0x58, 0x74], 4)   // "tEXt"
    chunk.set(text, 8)
    view.setUint32(8 + text.length, crc32(chunk.subarray(4, 8 + text.length)))
    const afterIhdr = 8 + 25
    const out = new Uint8Array(src.length + chunk.length)
    out.set(src.subarray(0, afterIhdr), 0)
    out.set(chunk, afterIhdr)
    out.set(src.subarray(afterIhdr), afterIhdr + chunk.length)
    return out.buffer
}

function readback(textureId: string): Uint8Array {
    const tex = magerie.gpu!.readbackTexture(textureId)
    if (!tex) throw new Error(`readback failed for ${textureId}`)
    return tex.data
}

/** The first event of the node's saved TLRC manifest: its kind and the
 *  hash of the segment it lives in. */
function firstEvent(handle: DocumentHandle): { kind: number; segmentHash: string; events: number } | null {
    const buf = handle.readAsset(`timelapse-${NODE_ID}`)
    const layout = buf ? timelapseManifestLayout(buf) : null
    if (!buf || !layout) return null
    const { events, segments } = layout
    if (events === 0) return null
    const v = new DataView(buf)
    const hashAt = (i: number) => String.fromCharCode(...new Uint8Array(buf, layout.segmentsAt + i * 68, 64))
    const o = layout.eventsAt
    const segment = v.getInt32(o + 32, true)
    return { kind: v.getUint8(o), segmentHash: segment >= 0 && segment < segments ? hashAt(segment) : "", events }
}

async function runExecutor(handle: DocumentHandle, params: ImageParams, state: NodeState, gpu: GPUContext): Promise<void> {
    const ctx = createMockContext({
        nodeId: NODE_ID,
        readAsset: (ref: string) => handle.readAsset(ref),
        outputSize: { width: W, height: H },
        getState: <T,>(key: string): T | undefined => state.get<T>(NODE_ID, key),
        setState: <T,>(key: string, value: T): void => state.set(NODE_ID, key, value),
        gpu,
    })
    let settled = false
    void getNodeRegistry().get("image")!.execute(params as never, ctx).then(() => { settled = true })
    const start = Date.now()
    while (!settled && Date.now() - start < 4000) await wallSleep(3)
    expect(settled).toBe(true)
}

/** The app's save: bake the paint textures, then write. Returns the encodes it ran. */
function bakeAndSave(handle: DocumentHandle, graph: Graph, state: NodeState): number {
    handle.updateGraph({ nodes: graph.nodes as never, connections: [], annotations: [] } as never)
    const before = _getBakeEncodeCountForTests()
    bakePaintedTextures(graph, handle, state.get, state.keys, undefined, state.set)
    expect(handle.save().ok).toBe(true)
    return _getBakeEncodeCountForTests() - before
}

function hashOf(handle: DocumentHandle, id: string): string {
    const norm = id.startsWith("assets/") ? id.slice("assets/".length) : id
    return handle.document.assets.find(a => a.id === norm)?.hash ?? ""
}

function fileBytes(path: string): number {
    const read = magerie.fs!.readFileBuffer(path)
    return read.ok ? read.value.byteLength : -1
}

/** The file's size once SQLite has handed every free page back (VACUUM). */
function compactedBytes(handle: DocumentHandle, path: string): number {
    expect(handle.compact()).toBe(true)
    return fileBytes(path)
}

interface Imported {
    handle: DocumentHandle
    ref: string
    params: ImageParams
    layerId: string
    layerAsset: string
    graph: Graph
    state: NodeState
    importBytes: number
}

describeIf(isGPUAvailable(), "An imported picture is stored once", () => {
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
    const docPath = `${magerie.fs?.tempDir}/stored-once-${stamp}.mage`
    const pngPath = `${magerie.fs?.tempDir}/stored-once-${stamp}.png`
    const open: DocumentHandle[] = []
    const textures: string[] = []

    afterEach(() => {
        for (const h of open.splice(0)) h.close()
        for (const t of textures.splice(0)) magerie.gpu?.releaseTexture(t)
        magerie.fs!.delete(docPath)
        magerie.fs!.delete(pngPath)
    })

    /** A drop: the picture written as a PNG file, embedded, then the node's first execute. */
    async function importPicture(gpu: GPUContext): Promise<Imported> {
        const src = gpu.createTextureFromRGBA(pictureRGBA(), W, H)
        textures.push(src)
        expect(magerie.gpu!.exportTexture(src, pngPath, "png", 100)).toBe(true)
        const written = magerie.fs!.readFileBuffer(pngPath)
        expect(written.ok).toBe(true)
        if (!written.ok) throw new Error("png unreadable")
        expect(magerie.fs!.writeFileBuffer(pngPath, asAnotherProgramsPng(written.value)).ok).toBe(true)
        const created = createDocument(docPath, "Stored Once")
        expect(created.ok).toBe(true)
        if (!created.ok) throw new Error("create failed")
        const handle = created.value
        open.push(handle)
        const ref = embedFileToHandle(handle, pngPath)
        expect(!!ref).toBe(true)
        const params = getNodeRegistry().get("image")!.getDefaultParams() as ImageParams
        params.assetRef = ref!
        params.canvasWidth = W
        params.canvasHeight = H
        const layerId = params.layers![0].id
        const graph = {
            nodes: [{ id: NODE_ID, type: "image", x: 0, y: 0, width: 240, height: 180, label: "Picture", params }],
            connections: [], annotations: [],
        } as unknown as Graph
        const state = new NodeState()
        await runExecutor(handle, params, state, gpu)
        // Liveness: the bottom layer started from the import.
        const start = state.get<string>(NODE_ID, `paintCanvasTextureId:${layerId}`)
        expect(typeof start).toBe("string")
        expect(readback(start!)).toEqual(readback(src))
        const importBytes = fileBytes(pngPath)
        return { handle, ref: ref!, params, layerId, layerAsset: `canvas-${NODE_ID}-${layerId}.png`, graph, state, importBytes }
    }

    function reopen(): DocumentHandle {
        const reopened = openDocumentForEdit(docPath, getNodeRegistry())
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) throw new Error("reopen failed")
        open.push(reopened.value)
        return reopened.value
    }

    test("the first save keeps the unpainted layer as the import's blob, encoding nothing", async () => {
        const gpu = createGPUContext()!
        const p = await importPicture(gpu)
        const encodes = bakeAndSave(p.handle, p.graph, p.state)
        // Liveness: the layer is in the file.
        expect(p.handle.hasAsset(p.layerAsset)).toBe(true)
        expect(hashOf(p.handle, p.layerAsset)).toBe(hashOf(p.handle, p.ref))
        expect(encodes).toBe(0)
    })

    test("a reopen shows the import's pixels, and saving again keeps one copy", async () => {
        const gpu = createGPUContext()!
        const p = await importPicture(gpu)
        bakeAndSave(p.handle, p.graph, p.state)
        p.handle.close()
        open.splice(open.indexOf(p.handle), 1)

        const h2 = reopen()
        const s2 = new NodeState()
        restoreCanvasData(h2.document, (nodeId, key, value) => { if (nodeId === NODE_ID) s2.set(nodeId, key, value) })
        await runExecutor(h2, p.params, s2, gpu)
        const shown = s2.get<string>(NODE_ID, `paintCanvasTextureId:${p.layerId}`)
        expect(typeof shown).toBe("string")
        const importTex = gpu.loadImageFromBytes(h2.readAsset(p.ref)!)!
        textures.push(importTex.textureId)
        expect(readback(shown!)).toEqual(readback(importTex.textureId))

        const encodes = bakeAndSave(h2, p.graph, s2)
        expect(h2.hasAsset(p.layerAsset)).toBe(true)
        expect(hashOf(h2, p.layerAsset)).toBe(hashOf(h2, p.ref))
        expect(encodes).toBe(0)
    })

    test("the first stroke makes the layer its own picture, and the import stays", async () => {
        const gpu = createGPUContext()!
        const p = await importPicture(gpu)
        bakeAndSave(p.handle, p.graph, p.state)
        const importHash = hashOf(p.handle, p.ref)

        // A stroke on the layer: the session seeds its layer from the start
        // texture, paints, and the stroke registration repoints the state key.
        const session = createNativeStrokeSession(W, H)!
        const nid = session.addLayer()
        const start = p.state.get<string>(NODE_ID, `paintCanvasTextureId:${p.layerId}`)!
        gpu.blitTexture(session.layerTextureId(nid), start, 0, 0, 0, 0, W, H, 0, 1.0)
        try {
            expect(session.begin(nid, { size: 12, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { r: 1, g: 1, b: 1, a: 1 } } as never)).toBe(true)
            session.dab(32, 24, 6, 1)
            expect(!!session.commit()).toBe(true)
            p.state.set(NODE_ID, `paintCanvasTextureId:${p.layerId}`, session.layerTextureId(nid))

            const encodes = bakeAndSave(p.handle, p.graph, p.state)
            expect(encodes).toBe(1)
            expect(hashOf(p.handle, p.layerAsset).length).toBe(64)
            expect(hashOf(p.handle, p.layerAsset)).not.toBe(importHash)
            expect(hashOf(p.handle, p.ref)).toBe(importHash)
            // The stroke is in the stored layer: its centre is white now.
            const stored = gpu.loadImageFromBytes(p.handle.readAsset(p.layerAsset)!)!
            textures.push(stored.textureId)
            const px = readback(stored.textureId)
            const i = (24 * W + 32) * 4
            expect([px[i], px[i + 1], px[i + 2], px[i + 3]]).toEqual([255, 255, 255, 255])
        } finally {
            session.release()
        }
    })

    test("deleting the node keeps the shared blob while undo can bring it back, then frees it", async () => {
        const gpu = createGPUContext()!
        const p = await importPicture(gpu)
        bakeAndSave(p.handle, p.graph, p.state)
        const withNode = compactedBytes(p.handle, docPath)
        // Liveness: the picture is in the file.
        expect(withNode > p.importBytes).toBe(true)

        // Delete the node: the board is empty, but undo still holds the node.
        p.handle.updateGraph({ nodes: [], connections: [], annotations: [] } as never)
        p.handle.gcOrphanAssets({ retainedGraphs: [{ nodes: p.graph.nodes, connections: [] }] })
        expect(p.handle.save().ok).toBe(true)
        expect(p.handle.hasAsset(p.ref)).toBe(true)
        expect(p.handle.hasAsset(p.layerAsset)).toBe(true)
        expect(p.handle.readAsset(p.layerAsset)?.byteLength).toBe(p.handle.readAsset(p.ref)?.byteLength)

        // Undo the delete: the node is back and both still read.
        p.handle.updateGraph({ nodes: p.graph.nodes as never, connections: [], annotations: [] } as never)
        p.handle.gcOrphanAssets()
        expect(p.handle.save().ok).toBe(true)
        expect(p.handle.hasAsset(p.ref)).toBe(true)
        expect(p.handle.hasAsset(p.layerAsset)).toBe(true)

        // Delete again with nothing left to bring it back: both go, and so do the bytes.
        p.handle.updateGraph({ nodes: [], connections: [], annotations: [] } as never)
        const removed = p.handle.gcOrphanAssets()
        expect(removed.sort()).toEqual([p.layerAsset, p.ref.slice("assets/".length)].sort())
        expect(p.handle.save().ok).toBe(true)
        // Page-granular: a blob's last page is shared with other rows, so allow one page.
        expect(withNode - compactedBytes(p.handle, docPath) > p.importBytes - 4096).toBe(true)
    })

    describe("its timelapse", () => {
        const sessions: NativeStrokeSession[] = []
        let folder = ""
        beforeEach(() => {
            folder = `${magerie.fs!.tempDir}/stored-once-segs-${Date.now()}-${Math.floor(Math.random() * 1e9)}`
            magerie.fs!.mkdir(folder, true)
            magerie.canvas!.setTimelapseSegmentFolder(folder)
        })
        afterEach(() => {
            unregisterPaintSession(NODE_ID)
            for (const x of sessions.splice(0)) x.release()
            clearPendingTimelapses()
            magerie.canvas!.setTimelapseSegmentFolder(null)
        })

        /** The app's session creation (usePainting.ensureNativeSession): arm,
         *  offer the node's pictures, seed the layer from `start`. Then a stroke. */
        function paintOnce(p: Imported, handle: DocumentHandle, start: string): NativeStrokeSession {
            const session = createNativeStrokeSession(W, H)!
            sessions.push(session)
            registerPaintSession(NODE_ID, session)
            armTimelapseRecording(session, {})
            offerTimelapseSources(session, [p.ref.slice("assets/".length), p.layerAsset], handle)
            const nid = session.addLayer()
            magerie.gpu!.blitTexture(session.layerTextureId(nid), start, 0, 0, 0, 0, W, H, 0, 1.0)
            expect(session.begin(nid, { size: 12, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { r: 1, g: 1, b: 1, a: 1 } } as never)).toBe(true)
            session.dab(32, 24, 6, 1)
            expect(!!session.commit()).toBe(true)
            return session
        }

        function saveRecording(handle: DocumentHandle, graph: Graph): void {
            handle.updateGraph({ nodes: graph.nodes as never, connections: [], annotations: [] } as never)
            bakeTimelapseRecordings(graph, handle)
            expect(handle.save().ok).toBe(true)
        }

        test("a first frame that is the import is stored as the import's blob, and replays as it", async () => {
            const gpu = createGPUContext()!
            const p = await importPicture(gpu)
            bakeAndSave(p.handle, p.graph, p.state)
            const importHash = hashOf(p.handle, p.ref)
            const session = paintOnce(p, p.handle, p.state.get<string>(NODE_ID, `paintCanvasTextureId:${p.layerId}`)!)
            saveRecording(p.handle, p.graph)

            // Liveness: a Base and the stroke were recorded and saved.
            const first = firstEvent(p.handle)
            expect(first?.events).toBe(2)
            expect(first?.segmentHash).toBe(importHash)
            expect(hashOf(p.handle, `tlseg-${NODE_ID}-${importHash}`)).toBe(importHash)
            // The recording's first frame is the import's pixels.
            const importTex = gpu.loadImageFromBytes(p.handle.readAsset(p.ref)!)!
            textures.push(importTex.textureId)
            expect(readback(session.renderTimelapseFrame(0))).toEqual(readback(importTex.textureId))
            // No segment of the recording besides the import holds a whole canvas.
            const others = p.handle.document.assets.filter(a => a.type === "timelapseSegment" && a.hash !== importHash)
            for (const a of others) expect(p.handle.readAsset(a.id)!.byteLength < p.importBytes / 2).toBe(true)
        })

        // A document on a network share: every asset read
        // waits READ_DELAY_MS first, on the main thread and a worker alike.
        const READ_DELAY_MS = 200
        // Under one read: the first paint reads nothing from the document.
        const FIRST_PAINT_BUDGET_MS = 150

        function slowStore(handle: DocumentHandle, ref: string): void {
            magerie.blobstore!.setReadDelayForTests(READ_DELAY_MS)
            const t0 = Date.now()
            expect(handle.readAsset(ref) !== null).toBe(true)
            expect(Date.now() - t0).toBeGreaterThanOrEqual(READ_DELAY_MS - 5)
        }

        /** A launch: a segment folder of its own, the document reopened. */
        function launch(): DocumentHandle {
            folder = `${magerie.fs!.tempDir}/stored-once-segs-${Date.now()}-${Math.floor(Math.random() * 1e9)}`
            magerie.fs!.mkdir(folder, true)
            magerie.canvas!.setTimelapseSegmentFolder(folder)
            return reopen()
        }

        test("the first paint reads no picture from the document, at every launch, and the first frame is still the import's blob", async () => {
            const gpu = createGPUContext()!
            const p = await importPicture(gpu)
            bakeAndSave(p.handle, p.graph, p.state)
            const importHash = hashOf(p.handle, p.ref)
            const start = p.state.get<string>(NODE_ID, `paintCanvasTextureId:${p.layerId}`)!
            p.handle.close()
            open.splice(open.indexOf(p.handle), 1)

            // The first launch quits without saving its recording, so the
            // second has none parked either and is offered the pictures again.
            for (const last of [false, true]) {
                const handle = launch()
                slowStore(handle, p.ref)
                const t0 = Date.now()
                magerie.blobstore!.countThreadIoForTests(true)
                const session = paintOnce(p, handle, start)
                expect(Date.now() - t0).toBeLessThan(FIRST_PAINT_BUDGET_MS)
                const io = magerie.blobstore!.countedIoForTests()
                magerie.blobstore!.countThreadIoForTests(false)
                // Not one statement on the main thread, cached or not.
                expect(io).toEqual({ statements: 0, readBytes: 0, largestRead: 0, writeBytes: 0, commits: 0, written: 0 })
                if (!last) {
                    unregisterPaintSession(NODE_ID)
                    handle.close()
                    open.splice(open.indexOf(handle), 1)
                    continue
                }
                magerie.blobstore!.setReadDelayForTests(null)
                saveRecording(handle, p.graph)
                const first = firstEvent(handle)
                expect(first?.events).toBe(2)
                expect(first?.segmentHash).toBe(importHash)
                expect(readback(session.renderTimelapseFrame(0))).toEqual(readback(start))
            }
        })

        test("a picture whose bytes do not hash to the name it was offered under is not taken for it", async () => {
            const gpu = createGPUContext()!
            const p = await importPicture(gpu)
            bakeAndSave(p.handle, p.graph, p.state)
            const start = p.state.get<string>(NODE_ID, `paintCanvasTextureId:${p.layerId}`)!
            // As a save that rewrote the asset under the read leaves it: the
            // list names other bytes than the file now holds. The layer is
            // one more name for the import's blob, so both.
            const importHash = hashOf(p.handle, p.ref)
            const named = p.handle.document.assets.filter(a => a.hash === importHash)
            expect(named.length).toBe(2)
            for (const a of named) a.hash = "0".repeat(64)
            const session = paintOnce(p, p.handle, start)
            for (const a of named) a.hash = importHash
            saveRecording(p.handle, p.graph)

            const first = firstEvent(p.handle)
            // Liveness: the first frame is the import's pixels, recorded.
            expect(first?.events).toBe(2)
            expect(readback(session.renderTimelapseFrame(0))).toEqual(readback(start))
            // Encoded, as for a picture never offered.
            expect(first?.segmentHash).toBe("")
        })

        test("a reopen loads it, and saving again keeps it the import's blob", async () => {
            const gpu = createGPUContext()!
            const p = await importPicture(gpu)
            bakeAndSave(p.handle, p.graph, p.state)
            const importHash = hashOf(p.handle, p.ref)
            const session = paintOnce(p, p.handle, p.state.get<string>(NODE_ID, `paintCanvasTextureId:${p.layerId}`)!)
            saveRecording(p.handle, p.graph)
            const want = readback(session.renderTimelapseFrame(0))
            unregisterPaintSession(NODE_ID)
            p.handle.close()
            open.splice(open.indexOf(p.handle), 1)

            const h2 = reopen()
            restoreTimelapseRecordings(h2.document, h2)
            const again = createNativeStrokeSession(W, H)!
            sessions.push(again)
            registerPaintSession(NODE_ID, again)
            expect(await timelapseResumesLanded([NODE_ID])).toBe(true)
            // Liveness: the recording came back from the file.
            expect(again.timelapseFrameCount()).toBe(2)
            expect(readback(again.renderTimelapseFrame(0))).toEqual(want)
            saveRecording(h2, p.graph)
            expect(firstEvent(h2)?.segmentHash).toBe(importHash)
            expect(hashOf(h2, `tlseg-${NODE_ID}-${importHash}`)).toBe(importHash)
            expect(hashOf(h2, p.ref)).toBe(importHash)
        })

        test("a first frame one pixel off the import is encoded as its own picture", async () => {
            const gpu = createGPUContext()!
            const p = await importPicture(gpu)
            bakeAndSave(p.handle, p.graph, p.state)
            const importHash = hashOf(p.handle, p.ref)
            // The import with one channel of one pixel one step off, far from the stroke.
            const near = pictureRGBA()
            const i = (150 * W + 200) * 4
            near[i] = near[i] === 255 ? 254 : near[i] + 1
            const start = gpu.createTextureFromRGBA(near, W, H)
            textures.push(start)
            const session = paintOnce(p, p.handle, start)
            saveRecording(p.handle, p.graph)

            const first = firstEvent(p.handle)
            expect(first?.events).toBe(2)
            // Encoded, it rides in the manifest's tail like any new event.
            expect(first?.segmentHash).toBe("")
            expect(p.handle.document.assets.some(a => a.type === "timelapseSegment" && a.hash === importHash)).toBe(false)
            expect(readback(session.renderTimelapseFrame(0))).toEqual(readback(start))
        })

        test("deleting the node keeps the import while undo can bring it back, then frees it", async () => {
            const gpu = createGPUContext()!
            const p = await importPicture(gpu)
            bakeAndSave(p.handle, p.graph, p.state)
            const importHash = hashOf(p.handle, p.ref)
            paintOnce(p, p.handle, p.state.get<string>(NODE_ID, `paintCanvasTextureId:${p.layerId}`)!)
            saveRecording(p.handle, p.graph)
            unregisterPaintSession(NODE_ID)
            const tlseg = `tlseg-${NODE_ID}-${importHash}`
            // Liveness: the recording names the import's blob.
            expect(hashOf(p.handle, tlseg)).toBe(importHash)
            const withNode = compactedBytes(p.handle, docPath)

            p.handle.updateGraph({ nodes: [], connections: [], annotations: [] } as never)
            p.handle.gcOrphanAssets({ retainedGraphs: [{ nodes: p.graph.nodes, connections: [] }] })
            expect(p.handle.save().ok).toBe(true)
            for (const id of [p.ref, tlseg]) expect(p.handle.hasAsset(id)).toBe(true)

            p.handle.updateGraph({ nodes: p.graph.nodes as never, connections: [], annotations: [] } as never)
            p.handle.gcOrphanAssets()
            expect(p.handle.save().ok).toBe(true)
            for (const id of [p.ref, tlseg]) expect(p.handle.hasAsset(id)).toBe(true)
            expect(p.handle.readAsset(tlseg)?.byteLength).toBe(p.handle.readAsset(p.ref)?.byteLength)

            p.handle.updateGraph({ nodes: [], connections: [], annotations: [] } as never)
            const removed = p.handle.gcOrphanAssets()
            expect(removed.includes(tlseg)).toBe(true)
            expect(removed.includes(p.ref.slice("assets/".length))).toBe(true)
            expect(p.handle.save().ok).toBe(true)
            expect(p.handle.hasAsset(p.ref)).toBe(false)
            expect(withNode - compactedBytes(p.handle, docPath) > p.importBytes - 4096).toBe(true)
        })
    })

    describe("a file saved before store-once, at its next save", () => {
        const sessions: NativeStrokeSession[] = []
        let folder = ""
        beforeEach(() => {
            folder = `${magerie.fs!.tempDir}/stored-once-older-${Date.now()}-${Math.floor(Math.random() * 1e9)}`
            magerie.fs!.mkdir(folder, true)
            magerie.canvas!.setTimelapseSegmentFolder(folder)
        })
        afterEach(() => {
            unregisterPaintSession(NODE_ID)
            for (const x of sessions.splice(0)) x.release()
            clearPendingTimelapses()
            magerie.canvas!.setTimelapseSegmentFolder(null)
        })

        interface Older {
            p: Imported
            importHash: string
            layerHash: string
            manifestHash: string
            /** The layer's PNG, as the older build stored it. */
            layerBytes: number
            /** The recording's frames before the save, as replay draws them. */
            frames: Uint8Array[]
        }

        /** One stroke, as paintOnce, on a session already registered. A
         *  stroke whose result is the frame before is dropped as a repeat
         *  still, so a second one goes elsewhere. */
        function stroke(session: NativeStrokeSession, start: string, at: [number, number] = [32, 24]): void {
            const nid = session.addLayer()
            magerie.gpu!.blitTexture(session.layerTextureId(nid), start, 0, 0, 0, 0, W, H, 0, 1.0)
            expect(session.begin(nid, { size: 12, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { r: 1, g: 1, b: 1, a: 1 } } as never)).toBe(true)
            session.dab(at[0], at[1], 6, 1)
            expect(!!session.commit()).toBe(true)
        }

        /** The file an older build saved: the import, its layer as a PNG of
         *  `layer`'s pixels, and a recording whose first frame is `base`,
         *  encoded into the manifest. Closed. */
        async function olderDocument(gpu: GPUContext, layer?: Uint8Array, base?: Uint8Array): Promise<Older> {
            const p = await importPicture(gpu)
            const start = p.state.get<string>(NODE_ID, `paintCanvasTextureId:${p.layerId}`)!
            const texture = (rgba: Uint8Array | undefined) => {
                if (!rgba) return start
                const t = gpu.createTextureFromRGBA(rgba, W, H)
                textures.push(t)
                return t
            }
            const png = magerie.gpu!.encodeTextureToPng(texture(layer))!
            expect(p.handle.writeAsset(p.layerAsset, "canvasData", png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer)).toBe(true)
            const session = createNativeStrokeSession(W, H)!
            sessions.push(session)
            registerPaintSession(NODE_ID, session)
            armTimelapseRecording(session, {})
            stroke(session, texture(base))
            p.handle.updateGraph({ nodes: p.graph.nodes as never, connections: [], annotations: [] } as never)
            bakeTimelapseRecordings(p.graph, p.handle)
            expect(p.handle.save().ok).toBe(true)
            const older: Older = {
                p,
                importHash: hashOf(p.handle, p.ref),
                layerHash: hashOf(p.handle, p.layerAsset),
                manifestHash: hashOf(p.handle, `timelapse-${NODE_ID}`),
                layerBytes: png.byteLength,
                frames: [0, 1].map(i => readback(session.renderTimelapseFrame(i))),
            }
            // Liveness: the copies an older build kept, and no stamp.
            expect(older.layerHash.length).toBe(64)
            expect(older.layerHash).not.toBe(older.importHash)
            expect(firstEvent(p.handle)?.events).toBe(2)
            expect(firstEvent(p.handle)?.segmentHash).toBe("")
            expect(p.handle.document.meta.picturesStoredOnce).toBe(undefined)
            unregisterPaintSession(NODE_ID)
            p.handle.close()
            open.splice(open.indexOf(p.handle), 1)
            return older
        }

        /** Reopen as the app does: layers restored for the executor, recordings parked. */
        async function reopenOlder(o: Older, gpu: GPUContext): Promise<{ handle: DocumentHandle; state: NodeState }> {
            const handle = reopen()
            const state = new NodeState()
            restoreCanvasData(handle.document, (nodeId, key, value) => { if (nodeId === NODE_ID) state.set(nodeId, key, value) })
            await runExecutor(handle, o.p.params, state, gpu)
            restoreTimelapseRecordings(handle.document, handle)
            return { handle, state }
        }

        /** The person's save (useDocumentSave's bake). */
        function personSaves(handle: DocumentHandle, graph: Graph, state: NodeState): void {
            handle.updateGraph({ nodes: graph.nodes as never, connections: [], annotations: [] } as never)
            bakeDocumentAssets(graph, handle, {
                getInstanceState: state.get, getInstanceStateKeys: state.keys, setInstanceState: state.set,
            }, { compactOlder: true })
            expect(handle.save().ok).toBe(true)
        }

        function framesOf(session: NativeStrokeSession, n: number): Uint8Array[] {
            return Array.from({ length: n }, (_, i) => readback(session.renderTimelapseFrame(i)))
        }

        test("its unpainted layer and its recording's first frame become the import's blob, and the file shrinks", async () => {
            const gpu = createGPUContext()!
            const o = await olderDocument(gpu)
            const before = fileBytes(docPath)
            const { handle, state } = await reopenOlder(o, gpu)
            personSaves(handle, o.p.graph, state)

            expect(handle.document.meta.picturesStoredOnce).toBe(true)
            expect(hashOf(handle, o.p.layerAsset)).toBe(o.importHash)
            expect(firstEvent(handle)?.events).toBe(2)
            expect(firstEvent(handle)?.segmentHash).toBe(o.importHash)
            expect(hashOf(handle, `tlseg-${NODE_ID}-${o.importHash}`)).toBe(o.importHash)
            // The layer's PNG and the first frame's: each about one picture.
            expect(before - fileBytes(docPath) > 2 * o.layerBytes - 3 * 4096).toBe(true)

            // The next open shows the same picture and replays the same frames.
            handle.close()
            open.splice(open.indexOf(handle), 1)
            const again = await reopenOlder(o, gpu)
            const shown = again.state.get<string>(NODE_ID, `paintCanvasTextureId:${o.p.layerId}`)
            expect(typeof shown).toBe("string")
            expect(readback(shown!)).toEqual(o.frames[0])
            const session = createNativeStrokeSession(W, H)!
            sessions.push(session)
            registerPaintSession(NODE_ID, session)
            expect(await timelapseResumesLanded([NODE_ID])).toBe(true)
            expect(session.timelapseFrameCount()).toBe(2)
            const replay = framesOf(session, 2)
            for (let i = 0; i < 2; i++) expect(replay[i]).toEqual(o.frames[i])
        })

        test("a recording painted on since the reopen becomes the import's blob the same way", async () => {
            const gpu = createGPUContext()!
            const o = await olderDocument(gpu)
            const { handle, state } = await reopenOlder(o, gpu)
            const session = createNativeStrokeSession(W, H)!
            sessions.push(session)
            registerPaintSession(NODE_ID, session)
            armTimelapseRecording(session, {})
            expect(await timelapseResumesLanded([NODE_ID])).toBe(true)
            // Liveness: the recording loaded, and a stroke joins it. The layer
            // this file kept is the import, not the recording's last frame (its
            // stroke), so the stroke comes after the Bridge onto the canvas.
            expect(session.timelapseFrameCount()).toBe(2)
            stroke(session, state.get<string>(NODE_ID, `paintCanvasTextureId:${o.p.layerId}`)!, [96, 72])
            expect(session.timelapseFrameCount()).toBe(4)
            personSaves(handle, o.p.graph, state)

            expect(firstEvent(handle)?.events).toBe(4)
            expect(firstEvent(handle)?.segmentHash).toBe(o.importHash)
            expect(hashOf(handle, `tlseg-${NODE_ID}-${o.importHash}`)).toBe(o.importHash)
            const replay = framesOf(session, 2)
            for (let i = 0; i < 2; i++) expect(replay[i]).toEqual(o.frames[i])
        })

        test("a layer or a first frame one pixel off the import keeps its own picture", async () => {
            const gpu = createGPUContext()!
            // One channel of one pixel one step off, far from the stroke: the
            // layer at one pixel, the first frame at another, so the frame is
            // neither the import nor the layer's file.
            const offAt = (x: number, y: number) => {
                const rgba = pictureRGBA()
                const i = (y * W + x) * 4
                rgba[i] = rgba[i] === 255 ? 254 : rgba[i] + 1
                return rgba
            }
            const o = await olderDocument(gpu, offAt(200, 150), offAt(120, 100))
            const { handle, state } = await reopenOlder(o, gpu)
            personSaves(handle, o.p.graph, state)

            // Liveness: the save ran the check.
            expect(handle.document.meta.picturesStoredOnce).toBe(true)
            expect(hashOf(handle, o.p.layerAsset)).toBe(o.layerHash)
            expect(hashOf(handle, `timelapse-${NODE_ID}`)).toBe(o.manifestHash)
            expect(firstEvent(handle)?.segmentHash).toBe("")
            expect(handle.document.assets.some(a => a.type === "timelapseSegment")).toBe(false)
        })

        test("the check runs once: a later save keeps a copy it would have merged", async () => {
            const gpu = createGPUContext()!
            const o = await olderDocument(gpu)
            const { handle, state } = await reopenOlder(o, gpu)
            personSaves(handle, o.p.graph, state)
            // Liveness: the first save merged the layer.
            expect(hashOf(handle, o.p.layerAsset)).toBe(o.importHash)

            const start = state.get<string>(NODE_ID, `paintCanvasTextureId:${o.p.layerId}`)!
            const png = magerie.gpu!.encodeTextureToPng(start)!
            expect(handle.writeAsset(o.p.layerAsset, "canvasData", png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer)).toBe(true)
            personSaves(handle, o.p.graph, state)
            expect(hashOf(handle, o.p.layerAsset)).not.toBe(o.importHash)
        })

        test("deleting the node keeps the shared blob while undo can bring it back, then frees it", async () => {
            const gpu = createGPUContext()!
            const o = await olderDocument(gpu)
            const { handle, state } = await reopenOlder(o, gpu)
            personSaves(handle, o.p.graph, state)
            const tlseg = `tlseg-${NODE_ID}-${o.importHash}`
            const shared = [o.p.ref, o.p.layerAsset, tlseg]
            // Liveness: three names, one blob.
            for (const id of shared) expect(hashOf(handle, id)).toBe(o.importHash)
            const withNode = compactedBytes(handle, docPath)

            handle.updateGraph({ nodes: [], connections: [], annotations: [] } as never)
            handle.gcOrphanAssets({ retainedGraphs: [{ nodes: o.p.graph.nodes, connections: [] }] })
            expect(handle.save().ok).toBe(true)
            for (const id of shared) expect(handle.hasAsset(id)).toBe(true)

            handle.updateGraph({ nodes: o.p.graph.nodes as never, connections: [], annotations: [] } as never)
            handle.gcOrphanAssets()
            expect(handle.save().ok).toBe(true)
            for (const id of shared) expect(handle.readAsset(id)?.byteLength).toBe(handle.readAsset(o.p.ref)?.byteLength)

            handle.updateGraph({ nodes: [], connections: [], annotations: [] } as never)
            const removed = handle.gcOrphanAssets()
            for (const id of [o.p.ref.slice("assets/".length), o.p.layerAsset, tlseg]) expect(removed.includes(id)).toBe(true)
            expect(handle.save().ok).toBe(true)
            expect(handle.hasAsset(o.p.ref)).toBe(false)
            expect(withNode - compactedBytes(handle, docPath) > o.p.importBytes - 4096).toBe(true)
        })
    })
})
