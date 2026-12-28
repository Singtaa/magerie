// Flipbook frames take the layer-file path (#922 M7, #512).
//
// A frame's PNG lives in the session's layer folder, as an Image layer's
// does (docs/archive/design/layer-references-design.md): writeLayerFiles reads it back,
// encodes, hashes and writes it off the main thread, an autosave archive
// names it (`canvasDataRef`), recovery turns the name back into the bytes,
// and a person's save imports it natively. So no frame PNG stays in the JS
// heap, and a flipbook's autosave runs no encode on the main thread (#512). Pinned through the calls the app's backup tick
// and save make:
//  - a tick encodes nothing in JS, and names each frame's file, which holds
//    exactly the frame's PNG;
//  - repainting one frame writes one file; the rest keep theirs;
//  - recovery restores every frame byte for byte;
//  - the sweep keeps every live frame's file;
//  - a person's save writes each frame from its file, byte for byte.

import { describeIf, test, expect, afterEach, wallSleep } from "./framework"
import { createDocument, openDocumentForEdit, openRecoveredArchive, hasArchive, type DocumentHandle } from "../src/document"
import { isGPUAvailable } from "../src/pipeline"
import { bakeFlipbookFrames, bakeDocumentAssets, writeLayerFiles, prepareSaveLayerFiles, sweepLayerFiles, createBakeLayerCache, type BakeLayerCache } from "../src/app"
import { _getBakeEncodeCountForTests } from "../src/app/testing"
import { ensureFlipbookSessions, ensureFlipbookFrame, releaseFlipbookEntry } from "../src/canvas"
import type { Graph } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"

const NODE = "fb-layer-files"
const FRAMES = ["frame-lf-1", "frame-lf-2", "frame-lf-3", "frame-lf-4"]
const assetId = (frame: string) => `flipbook-${NODE}-${frame}.png`

const noState = <T,>(_nodeId: string, _key: string): T | undefined => undefined
const noStateKeys = (_nodeId: string): string[] => []

interface World {
    layers: string
    backups: string
    graph: Graph
    cache: BakeLayerCache
}

function paintDab(frame: string, x: number, color: { r: number; g: number; b: number }): void {
    const entry = ensureFlipbookFrame(NODE, frame)!
    const handle = magerie.canvas!.get(entry.session.canvasId)!
    handle.beginStroke(entry.layerId, { size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { ...color, a: 1 } })
    handle.dab(x, 16, 5, 1, 0)
    handle.commitStroke()
}

/** The PNG of a frame as it is now (the encode every path gives). */
function framePngHash(frame: string): string {
    const entry = ensureFlipbookFrame(NODE, frame)!
    const png = magerie.gpu!.encodeTextureToPng(entry.session.layerTextureId(entry.layerId)!)
    if (!png) throw new Error("encodeTextureToPng failed")
    return magerie.crypto!.sha256(png)
}

describeIf(isGPUAvailable() && hasArchive(), "flipbook frames take the layer-file path (#922 M7)", () => {
    const instances: string[] = []
    const opened: DocumentHandle[] = []
    afterEach(() => {
        magerie.canvas!.setLayerFileFolder(null)
        releaseFlipbookEntry(NODE)
        for (const h of opened.splice(0)) {
            h.close()
            if (magerie.fs.exists(h.filePath)) magerie.fs.delete(h.filePath)
        }
        for (const d of instances.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    /** A session instance (backups/ + layers/) and a painted 4-frame Flipbook. */
    function world(tag: string): World {
        const instance = magerie.fs.join(magerie.fs.tempDir, `magerie-fb-files-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        instances.push(instance)
        const backups = magerie.fs.join(instance, "backups")
        const layers = magerie.fs.join(instance, "layers")
        magerie.fs.mkdir(backups, true)
        magerie.canvas!.setLayerFileFolder(layers)
        ensureFlipbookSessions(NODE, 32, 32)
        FRAMES.forEach((frame, i) => paintDab(frame, 6 + i * 6, { r: i / 4, g: 0.5, b: 1 - i / 4 }))
        const graph = {
            nodes: [{
                id: NODE, type: "flipbook", x: 0, y: 0, width: 280, height: 368, label: "FB",
                params: { frames: FRAMES.map(id => ({ id, hold: 1 })) },
            }],
            connections: [],
            annotations: [],
        } as unknown as Graph
        return { layers, backups, graph, cache: createBakeLayerCache() }
    }

    async function landFiles(w: World, options: { dirtyOnly?: boolean } = {}): Promise<void> {
        const start = Date.now()
        while (writeLayerFiles(w.graph, noState, noStateKeys, w.cache, options) > 0) {
            if (Date.now() - start > 5000) throw new Error("frame files never landed")
            await wallSleep(5)
        }
    }

    /** One backup tick as the app runs it. Returns the archive, the files it
     *  names, and the JS encodes the tick did. */
    async function tick(w: World, name: string): Promise<{ archive: string; refs: string[]; encodes: number }> {
        const encodes0 = _getBakeEncodeCountForTests()
        await landFiles(w)
        const archive = magerie.fs.join(w.backups, `${name}.mage`)
        const refs: string[] = []
        const created = createDocument(archive, "FB files")
        if (!created.ok) throw new Error(created.error.message)
        const handle = created.value
        try {
            handle.updateGraph({ nodes: w.graph.nodes as never, connections: [], annotations: [] } as never)
            bakeFlipbookFrames(w.graph, handle, w.cache, { freshDocument: true, layerRefs: refs })
            const saved = handle.save()
            if (!saved.ok) throw new Error(saved.error.message)
        } finally {
            handle.close()
        }
        return { archive, refs, encodes: _getBakeEncodeCountForTests() - encodes0 }
    }

    function archiveAsset(path: string, id: string): { type?: string; text: string | null; bytes: ArrayBuffer | null } {
        const doc = openDocumentForEdit(path, getNodeRegistry())
        if (!doc.ok) throw new Error(doc.error.message)
        try {
            const type = doc.value.document.assets.find(a => a.id === id)?.type
            return { type, text: type === "canvasDataRef" ? doc.value.readAssetText(id) : null, bytes: doc.value.readAsset(id) }
        } finally {
            doc.value.close()
        }
    }

    test("a tick encodes nothing in JS and names each frame's file, which holds the frame's PNG", async () => {
        const w = world("names")
        const { archive, refs, encodes } = await tick(w, "doc-1")
        expect(encodes, "JS encodes").toBe(0)
        expect(refs.length).toBe(FRAMES.length)
        for (const frame of FRAMES) {
            const a = archiveAsset(archive, assetId(frame))
            expect(a.type, frame).toBe("canvasDataRef")
            expect(a.text, frame).toBe(framePngHash(frame))
            const file = magerie.fs.readFileBuffer(magerie.fs.join(w.layers, `${a.text}.png`))
            expect(file.ok, `${frame}'s file`).toBe(true)
            if (file.ok) expect(magerie.crypto!.sha256(file.value)).toBe(a.text ?? "")
        }
    })

    test("repainting one frame writes one file; the rest keep theirs", async () => {
        const w = world("repaint")
        const first = await tick(w, "doc-1")
        const written = magerie.canvas!.layerFilesWritten()
        paintDab(FRAMES[2], 24, { r: 0, g: 1, b: 0 })
        const second = await tick(w, "doc-2")
        expect(second.encodes).toBe(0)
        expect(magerie.canvas!.layerFilesWritten() - written, "files written").toBe(1)
        FRAMES.forEach((frame, i) => {
            const before = archiveAsset(first.archive, assetId(frame)).text
            const after = archiveAsset(second.archive, assetId(frame)).text
            if (i === 2) {
                expect(after).not.toBe(before)
                expect(after).toBe(framePngHash(frame))
            } else {
                expect(after, frame).toBe(before)
            }
        })
    })

    test("recovery restores every frame byte for byte", async () => {
        const w = world("recover")
        const { archive } = await tick(w, "doc-1")
        const recovered = openRecoveredArchive(archive, getNodeRegistry(), null)
        if (!recovered.ok) throw new Error(recovered.error.message)
        opened.push(recovered.value.handle)
        for (const frame of FRAMES) {
            expect(recovered.value.handle.document.assets.find(a => a.id === assetId(frame))?.type, frame).toBe("canvasData")
            const bytes = recovered.value.handle.readAsset(assetId(frame))
            expect(bytes ? magerie.crypto!.sha256(bytes) : "none", frame).toBe(framePngHash(frame))
        }
        expect(recovered.value.handle.document.assets.some(a => a.type === "canvasDataRef")).toBe(false)
    })

    test("the sweep keeps every live frame's file", async () => {
        const w = world("sweep")
        await landFiles(w)
        const stray = magerie.crypto!.sha256(new Uint8Array([7, 8, 9]).buffer)
        magerie.fs.writeFileBuffer(magerie.fs.join(w.layers, `${stray}.png`), new Uint8Array([7, 8, 9]).buffer)
        // Liveness: the sweep runs and deletes what nothing holds.
        expect(sweepLayerFiles(w.cache), "files swept").toBe(1)
        expect(magerie.fs.exists(magerie.fs.join(w.layers, `${stray}.png`))).toBe(false)
        for (const frame of FRAMES) expect(magerie.canvas!.hasLayerFile(framePngHash(frame)), `${frame}'s file`).toBe(true)
    })

    test("a person's save writes each frame from its file, byte for byte", async () => {
        const w = world("save")
        const path = magerie.fs.join(w.backups, "saved.mage")
        const created = createDocument(path, "FB save")
        if (!created.ok) throw new Error(created.error.message)
        const handle = created.value
        await prepareSaveLayerFiles(w.graph, noState, noStateKeys, w.cache)
        const encodes0 = _getBakeEncodeCountForTests()
        try {
            handle.updateGraph({ nodes: w.graph.nodes as never, connections: [], annotations: [] } as never)
            bakeDocumentAssets(w.graph, handle, { getInstanceState: noState, getInstanceStateKeys: noStateKeys, cache: w.cache, options: { fromLayerFiles: true } })
            const saved = handle.save()
            if (!saved.ok) throw new Error(saved.error.message)
        } finally {
            handle.close()
        }
        expect(_getBakeEncodeCountForTests() - encodes0, "JS encodes").toBe(0)
        for (const frame of FRAMES) {
            const a = archiveAsset(path, assetId(frame))
            expect(a.type, frame).toBe("canvasData")
            expect(a.bytes ? magerie.crypto!.sha256(a.bytes) : "none", frame).toBe(framePngHash(frame))
        }
    })
})
