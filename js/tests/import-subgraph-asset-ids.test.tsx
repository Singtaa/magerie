// Importing a .mage as a subgraph must not write over the open document's
// assets (from the #791 sweep).
//
// wrapDocumentAsSubgraph kept every interior node id and copied each source
// asset into the current document under its ORIGINAL id. A painted layer's
// asset is named after its node (`canvas-<nodeId>-<layerId>.png`), so:
//
//   - importing a Save As copy of the open document (same node ids) wrote the
//     copy's layer bytes over the document's own layer asset at once, outside
//     any save: a layer painted and saved since the copy was taken came back
//     with the copy's pixels;
//   - importing the same document twice gave two subgraphs nodes with the
//     same ids, so both named one layer asset and a save of either wrote over
//     the other.
//
// Now every imported node gets a fresh id and each asset named after a node
// moves with it, so the import brings its own assets and touches none of the
// document's.

import { describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { getFS, hasNativeFS } from "../src/fs"
import { hasArchive, createDocument, openDocumentForEdit, generateNodeId, type AnyDocumentNode, type DocumentHandle } from "../src/document"
import { wrapDocumentAsSubgraph, type SubgraphInternalGraph } from "../src/node-graph"
import { getNodeRegistry } from "../src/nodes"
import "../src/nodes"

const LAYER = "layer-1"
const bytes = (...v: number[]) => new Uint8Array(v).buffer
const listOf = (b: ArrayBuffer | null) => (b ? Array.from(new Uint8Array(b)) : null)

describeIf(hasArchive() && hasNativeFS(), "importing a .mage leaves the document's own assets alone", () => {
    let dir: string
    let docPath: string
    let copyPath: string
    let imgId: string
    const layerAsset = () => `canvas-${imgId}-${LAYER}.png`

    beforeEach(async () => {
        const fs = getFS()
        dir = fs.join(fs.tempDir, `import-asset-ids-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        fs.mkdir(dir)
        docPath = fs.join(dir, "board.mage")
        copyPath = fs.join(dir, "board copy.mage")
        imgId = generateNodeId()

        // The board: one painted Image node, saved.
        const created = createDocument(docPath, "Board")
        if (!created.ok) throw new Error(created.error.message)
        const h = created.value
        h.updateGraph({
            nodes: [{
                id: imgId, type: "image", x: 0, y: 0, label: "Painting", inputs: [], outputs: [],
                params: { layers: [{ id: LAYER, name: "Layer 1", visible: true, opacity: 1, blendMode: "normal" }], activeLayerId: LAYER },
            } as unknown as AnyDocumentNode],
            connections: [],
        })
        h.writeAsset(layerAsset(), "canvasData", bytes(1, 1, 1))
        expect(h.save().ok).toBe(true)
        h.close()
        // Save As: a copy, the same node ids.
        const copied = await fs.copy(docPath, copyPath)
        expect(copied.ok).toBe(true)
    })

    afterEach(async () => {
        if (dir) await getFS().deleteRecursive(dir)
    })

    function openBoard(): DocumentHandle {
        const opened = openDocumentForEdit(docPath, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        return opened.value
    }

    /** The interior Image node of an import, and the asset its layer restores from. */
    function importedLayer(result: ReturnType<typeof wrapDocumentAsSubgraph>) {
        if (!result.ok) throw new Error(result.error.message)
        const interior = result.value.node.subgraph as SubgraphInternalGraph
        const img = interior.nodes.find(n => n.type === "image")
        const restore = result.value.canvasStateRestores.find(r => r.nodeId === img?.id && r.key === `canvasDataAssetId:${LAYER}`)
        return { nodeId: img?.id, ref: restore?.value }
    }

    test("a Save As copy imported into its own board leaves the board's painted layer as saved", () => {
        // The board paints on after the copy, and saves.
        const h = openBoard()
        try {
            h.writeAsset(layerAsset(), "canvasData", bytes(2, 2, 2))
            expect(h.save().ok).toBe(true)

            const result = wrapDocumentAsSubgraph(copyPath, h, { registry: getNodeRegistry() })
            const imported = importedLayer(result)
            // Liveness: the import brought the copy's layer in.
            expect({ importedLayerRef: imported.ref !== undefined }).toEqual({ importedLayerRef: true })

            // The board's own layer asset is what the board saved.
            expect({ boardLayer: listOf(h.readAsset(layerAsset())) }).toEqual({ boardLayer: [2, 2, 2] })
            // The imported layer reads the copy's pixels.
            expect({ importedLayer: listOf(h.readAsset(imported.ref!)) }).toEqual({ importedLayer: [1, 1, 1] })
        } finally {
            h.close()
        }
    })

    test("the same document imported twice gives each import its own nodes and layer assets", () => {
        const h = openBoard()
        try {
            const first = importedLayer(wrapDocumentAsSubgraph(copyPath, h, { registry: getNodeRegistry() }))
            const second = importedLayer(wrapDocumentAsSubgraph(copyPath, h, { registry: getNodeRegistry() }))
            expect({ bothImported: !!first.nodeId && !!second.nodeId && !!first.ref && !!second.ref }).toEqual({ bothImported: true })

            // One save bakes every Image node's layer under its node's id: two
            // imports sharing ids would share one asset.
            expect({ distinctNodes: first.nodeId !== second.nodeId, distinctNotBoard: first.nodeId !== imgId && second.nodeId !== imgId })
                .toEqual({ distinctNodes: true, distinctNotBoard: true })
            expect({ distinctAssets: first.ref !== second.ref }).toEqual({ distinctAssets: true })
            expect(listOf(h.readAsset(first.ref!))).toEqual([1, 1, 1])
            expect(listOf(h.readAsset(second.ref!))).toEqual([1, 1, 1])
        } finally {
            h.close()
        }
    })
})
