// The Image node reads its saved pictures off the main thread (measured
// 2026-10-19).
//
// After an open, an Image node's first execute decodes each saved layer's PNG
// and the import its bottom layer starts from. The decode was already on a
// worker, but the bytes came from the document on the main thread, a whole
// picture per read: the showcase board's six layers blocked 1.2 s on a store
// that takes 200 ms a read (a document on a network share). Now the worker
// reads them too, from where the open document lists them
// (DocumentHandle.locateAsset, gpu.loadImageFromDocumentAsync), and keeps the bytes
// only when they hash to the listed name. A read that fails that falls back
// to the main thread, so the picture still shows.

import { describeIf, test, expect, afterEach, wallSleep } from "./framework"
import { createGPUContext, isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { GPUContext, ExecutableNode } from "../src/pipeline"
import { createMockContext } from "./test-helpers"
import { createDocument, openDocumentForEdit } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { restoreCanvasData } from "../src/app"
import { getNodeRegistry } from "../src/nodes"
import type { ImageParams } from "../src/node-types"

const W = 96
const H = 64
const READ_DELAY_MS = 200

class NodeState {
    readonly map = new Map<string, unknown>()
    get = <T,>(key: string): T | undefined => this.map.get(key) as T | undefined
    set = (key: string, value: unknown): void => {
        if (value === undefined) this.map.delete(key)
        else this.map.set(key, value)
    }
}

function pictureRGBA(seed: number): Uint8Array {
    const px = new Uint8Array(W * H * 4)
    for (let i = 0; i < px.length; i += 4) {
        px[i] = (i * 7 + seed) & 255
        px[i + 1] = (i * 13 + seed * 3) & 255
        px[i + 2] = (i * 29 + seed * 5) & 255
        px[i + 3] = 255
    }
    return px
}

function readback(textureId: string): Uint8Array {
    const tex = magerie.gpu!.readbackTexture(textureId)
    if (!tex) throw new Error(`readback failed for ${textureId}`)
    return tex.data
}

describeIf(isGPUAvailable(), "the Image node reads its saved pictures off the main thread", () => {
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
    const docPath = `${magerie.fs?.tempDir}/image-open-reads-${stamp}.mage`
    const pngPath = `${magerie.fs?.tempDir}/image-open-reads-${stamp}.png`
    const handles: DocumentHandle[] = []
    const textures: string[] = []

    afterEach(() => {
        magerie.blobstore!.setReadDelayForTests(null)
        for (const h of handles.splice(0)) h.close()
        for (const t of textures.splice(0)) magerie.gpu?.releaseTexture(t)
        magerie.fs!.delete(docPath)
        magerie.fs!.delete(pngPath)
    })

    /** A picture's PNG, as a save writes it, and the texture it decodes to. */
    function png(gpu: GPUContext, seed: number): { bytes: ArrayBuffer; pixels: Uint8Array } {
        const src = gpu.createTextureFromRGBA(pictureRGBA(seed), W, H)
        textures.push(src)
        expect(magerie.gpu!.exportTexture(src, pngPath, "png", 100)).toBe(true)
        const read = magerie.fs!.readFileBuffer(pngPath)
        if (!read.ok) throw new Error("png unreadable")
        return { bytes: read.value, pixels: readback(src) }
    }

    /** A saved document: node n1 with a painted layer, node n2 made from an
     *  import. Reopened, its layers staged as the open stages them. */
    function opened(gpu: GPUContext): { handle: DocumentHandle; layer: Uint8Array; imported: Uint8Array; n1: ImageParams; n2: ImageParams; state1: NodeState; state2: NodeState } {
        const made = createDocument(docPath, "Open Reads")
        expect(made.ok).toBe(true)
        if (!made.ok) throw new Error("create failed")
        const n1 = getNodeRegistry().get("image")!.getDefaultParams() as ImageParams
        n1.canvasWidth = W
        n1.canvasHeight = H
        const layer = png(gpu, 1)
        expect(made.value.writeAsset(`canvas-n1-${n1.layers![0].id}.png`, "canvasData", layer.bytes)).toBe(true)
        const n2 = getNodeRegistry().get("image")!.getDefaultParams() as ImageParams
        n2.canvasWidth = W
        n2.canvasHeight = H
        const imported = png(gpu, 2)
        expect(made.value.writeAsset("import-n2.png", "importedImage", imported.bytes)).toBe(true)
        n2.assetRef = "assets/import-n2.png"
        made.value.updateGraph({
            nodes: [
                { id: "n1", type: "image", x: 0, y: 0, width: 240, height: 180, label: "Painted", params: n1 },
                { id: "n2", type: "image", x: 300, y: 0, width: 240, height: 180, label: "Imported", params: n2 },
            ],
            connections: [], annotations: [],
        } as never)
        expect(made.value.save().ok).toBe(true)
        made.value.close()

        const reopened = openDocumentForEdit(docPath, getNodeRegistry())
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) throw new Error("reopen failed")
        const handle = reopened.value
        handles.push(handle)
        const state1 = new NodeState(), state2 = new NodeState()
        restoreCanvasData(handle.document, (nodeId, key, value) => (nodeId === "n1" ? state1 : state2).set(key, value))
        // Liveness: the open staged n1's layer for its first execute.
        expect(state1.get<string>(`canvasDataAssetId:${n1.layers![0].id}`)).toBe(`assets/canvas-n1-${n1.layers![0].id}.png`)
        return { handle, layer: layer.pixels, imported: imported.pixels, n1, n2, state1, state2 }
    }

    /** The node's first execute, with the app's asset wiring. */
    async function firstExecute(handle: DocumentHandle, nodeId: string, params: ImageParams, state: NodeState, gpu: GPUContext,
                                locate = (ref: string) => handle.locateAsset(ref)): Promise<void> {
        const ctx = createMockContext({
            nodeId,
            readAsset: (ref: string) => handle.readAsset(ref),
            locateAsset: locate,
            outputSize: { width: W, height: H },
            getState: <T,>(key: string): T | undefined => state.get<T>(key),
            setState: <T,>(key: string, value: T): void => state.set(key, value),
            gpu,
        })
        let settled = false
        void getNodeRegistry().get("image")!.execute(params as never, ctx).then(() => { settled = true })
        const start = Date.now()
        while (!settled && Date.now() - start < 10000) await wallSleep(3)
        expect(settled).toBe(true)
    }

    test("a saved layer and an import decode with not one statement on the main thread, on a slow store", async () => {
        const gpu = createGPUContext()!
        const o = opened(gpu)
        magerie.blobstore!.setReadDelayForTests(READ_DELAY_MS)
        magerie.blobstore!.countThreadIoForTests(true)
        await firstExecute(o.handle, "n1", o.n1, o.state1, gpu)
        await firstExecute(o.handle, "n2", o.n2, o.state2, gpu)
        const io = magerie.blobstore!.countedIoForTests()
        magerie.blobstore!.countThreadIoForTests(false)
        expect(io).toEqual({ statements: 0, readBytes: 0, largestRead: 0, writeBytes: 0, commits: 0, written: 0 })
        // Each shows its picture.
        const layerTex = o.state1.get<string>(`paintCanvasTextureId:${o.n1.layers![0].id}`)
        expect(typeof layerTex).toBe("string")
        expect(readback(layerTex!)).toEqual(o.layer)
        const bootTex = o.state2.get<string>(`paintCanvasTextureId:${o.n2.layers![0].id}`)
        expect(typeof bootTex).toBe("string")
        expect(readback(bootTex!)).toEqual(o.imported)
    })

    test("through the pipeline engine, wired as usePipeline wires it", async () => {
        const gpu = createGPUContext()!
        const o = opened(gpu)
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            engine.setAssetReader((ref) => o.handle.readAsset(ref))
            engine.setAssetLocator((ref) => o.handle.locateAsset(ref))
            const node = {
                id: "n2", type: "image", x: 0, y: 0, label: "Imported",
                inputs: [{ id: "in-image", name: "Image", type: "image" }],
                outputs: [{ id: "out-image", name: "Image", type: "image" }],
                params: o.n2,
            } as unknown as ExecutableNode
            engine.setGraph([node], [])
            let output: string | undefined
            engine.on("nodeComplete", (result: { nodeId: string; outputs: Array<{ output: { type: string; handle?: { textureId: string } } }> }) => {
                for (const p of result.outputs) if (result.nodeId === "n2" && p.output.handle?.textureId) output = p.output.handle.textureId
            })
            magerie.blobstore!.setReadDelayForTests(READ_DELAY_MS)
            magerie.blobstore!.countThreadIoForTests(true)
            await engine.execute()
            const start = Date.now()
            while (!output && Date.now() - start < 10000) {
                await wallSleep(5)
                await engine.execute()
            }
            const io = magerie.blobstore!.countedIoForTests()
            magerie.blobstore!.countThreadIoForTests(false)
            expect(io).toEqual({ statements: 0, readBytes: 0, largestRead: 0, writeBytes: 0, commits: 0, written: 0 })
            expect(typeof output).toBe("string")
            expect(readback(output!)).toEqual(o.imported)
        } finally {
            engine.dispose()
        }
    })

    test("a picture whose bytes no longer hash to the listed name is read on the main thread, and still shows", async () => {
        const gpu = createGPUContext()!
        const o = opened(gpu)
        magerie.blobstore!.countThreadIoForTests(true)
        // As a save that rewrote the asset after the list was read leaves it.
        await firstExecute(o.handle, "n1", o.n1, o.state1, gpu, (ref) => {
            const at = o.handle.locateAsset(ref)
            return at ? { ...at, hash: "0".repeat(64) } : null
        })
        const io = magerie.blobstore!.countedIoForTests()
        magerie.blobstore!.countThreadIoForTests(false)
        // Liveness: the worker's read was refused, so the main thread read it.
        expect(io.readBytes).toBeGreaterThan(0)
        const layerTex = o.state1.get<string>(`paintCanvasTextureId:${o.n1.layers![0].id}`)
        expect(typeof layerTex).toBe("string")
        expect(readback(layerTex!)).toEqual(o.layer)
    })
})
