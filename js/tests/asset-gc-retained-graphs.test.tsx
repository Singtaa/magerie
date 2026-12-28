// One reachability walk for a save's asset GC (#821 items 5 + 6).
//
// The sweep used to take three keep sets beside the graph: the asset refs of
// the history's graphs (#78), the node ids of evicted layers (#804) and of
// held recordings (#766 P2-8). It now walks the graphs the undo history can
// restore by the same rules as the live graph, so a node found there keeps
// everything a live node keeps: its param refs, its layers (by name), its
// recording and segments, its flipbook frames. Once no history graph holds
// the node, nothing can bring it back and its assets go.

import { describeIf, test, expect, afterEach } from "./framework"
import { createDocument, hasArchive } from "../src/document"
import type { AssetType, DocumentHandle } from "../src/document"
import { hasNativeFS } from "../src/fs"

const SEG = `tlseg-img-1-${"ab".repeat(32)}`

const ASSETS: Array<[string, AssetType]> = [
    ["picture.png", "importedImage"],
    ["canvas-img-1-layer-a.png", "canvasData"],
    ["timelapse-img-1", "timelapse"],
    [SEG, "timelapseSegment"],
    ["flipbook-fb-1-frame-1.png", "canvasData"],
    ["flipbook-fb-1-frame-gone.png", "canvasData"],
    ["canvas-nowhere.png", "canvasData"],
]

/** A graph the history holds: the image node inside a subgraph, as an undo
 *  of its delete would restore it, and a flipbook with one frame. */
function retainedGraph(): unknown {
    return {
        nodes: [
            {
                id: "sub-1", type: "subgraph", params: {},
                subgraph: { nodes: [{ id: "img-1", type: "image", params: { assetRef: "assets/picture.png" } }], connections: [] },
            },
            { id: "fb-1", type: "flipbook", params: { frames: [{ id: "frame-1" }] } },
        ],
        connections: [],
    }
}

describeIf(hasArchive() && hasNativeFS(), "a save's asset GC walks the history's graphs like the live one (#821)", () => {
    const dirs: string[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        for (const h of handles.splice(0)) h.close()
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    function emptyBoardWithAssets(): DocumentHandle {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-gc-retained-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        magerie.fs.mkdir(dir, true)
        const created = createDocument(magerie.fs.join(dir, "doc.mage"), "GC")
        if (!created.ok) throw new Error(created.error.message)
        const doc = created.value
        handles.push(doc)
        ASSETS.forEach(([id, type], i) => {
            expect(doc.writeAsset(id, type, new Uint8Array([i, 1, 2, 3]).buffer as ArrayBuffer)).toBe(true)
        })
        // The live graph: every node deleted.
        doc.updateGraph({ nodes: [], connections: [] })
        return doc
    }

    const held = (doc: DocumentHandle) => doc.document.assets.map(a => a.id).sort()

    test("a node only the history holds keeps its refs, layers, recording and frames", () => {
        const doc = emptyBoardWithAssets()
        // Two snapshots sharing node objects, as successive history entries do.
        const g = retainedGraph()
        const removed = doc.gcOrphanAssets({ retainedGraphs: [g, { ...(g as object) }] })
        expect(removed.sort()).toEqual(["canvas-nowhere.png", "flipbook-fb-1-frame-gone.png"])
        expect(held(doc)).toEqual([
            "canvas-img-1-layer-a.png", "flipbook-fb-1-frame-1.png", "picture.png", SEG, "timelapse-img-1",
        ].sort())
    })

    test("once no history graph holds the node, its assets go", () => {
        const doc = emptyBoardWithAssets()
        // Liveness: the same document keeps them with the history's graph.
        expect(doc.gcOrphanAssets({ retainedGraphs: [retainedGraph()] }).length).toBe(2)
        expect(held(doc).length).toBe(ASSETS.length - 2)
        doc.gcOrphanAssets({ retainedGraphs: [] })
        expect(held(doc)).toEqual([])
    })
})
