// Wrap-as-Subgraph Tests
//
// Covers wrapDocumentAsSubgraph and its pure sibling buildSubgraphNodeFromGraph.
// The pure tests run anywhere; the integration tests require a real blobstore
// (describeIf(hasArchive() && hasNativeFS(), ...)).

import { describe, describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { getFS, hasNativeFS } from "../src/fs"
import {
    hasArchive,
    createDocument,
    openDocument,
    openDocumentForEdit,
    generateNodeId,
    generateConnectionId,
    type DocumentGraph,
    type AnyDocumentNode,
} from "../src/document"
import {
    buildSubgraphNodeFromGraph,
    wrapDocumentAsSubgraph,
    type SubgraphInternalGraph,
} from "../src/node-graph"
import { getNodeRegistry } from "../src/nodes"
// Trigger node registration (registry is needed for params defaults / port info)
import "../src/nodes"

// Pure tests — buildSubgraphNodeFromGraph (no filesystem)

describe("buildSubgraphNodeFromGraph", () => {
    test("wraps an empty DocumentGraph into a subgraph node", () => {
        const graph: DocumentGraph = { nodes: [], connections: [] }
        const node = buildSubgraphNodeFromGraph(graph, { x: 10, y: 20, label: "Empty" })
        expect(node.type).toBe("subgraph")
        expect(node.label).toBe("Empty")
        // Note: createGraphNode may offset or adjust the position; just confirm the
        // node exists and is sized for a subgraph.
        expect(node.subgraph).toBeDefined()
        const internal = node.subgraph as SubgraphInternalGraph
        expect(internal.nodes.length).toBe(0)
        expect(internal.connections.length).toBe(0)
    })

    test("preserves node UUIDs from the source graph", () => {
        const numberId = generateNodeId()
        const mathId = generateNodeId()
        const graph: DocumentGraph = {
            nodes: [
                { id: numberId, type: "number", x: 0, y: 0, label: "N", inputs: [], outputs: [],
                    params: { mode: "scalar", value: 0, x: 0, y: 0, z: 0, w: 0 } } as AnyDocumentNode,
                { id: mathId, type: "math", x: 100, y: 0, label: "M", inputs: [], outputs: [],
                    params: { operation: "add", a: 0, b: 0 } } as AnyDocumentNode,
            ],
            connections: [],
        }
        const wrapper = buildSubgraphNodeFromGraph(graph, { x: 0, y: 0, label: "W" })
        const internal = wrapper.subgraph as SubgraphInternalGraph
        const ids = internal.nodes.map(n => n.id).sort()
        expect(ids).toEqual([numberId, mathId].sort())
    })

    test("exported primitive inside becomes an I/O port on the wrapper", () => {
        const numberId = generateNodeId()
        const sinkId = generateNodeId()
        const graph: DocumentGraph = {
            nodes: [
                {
                    id: numberId, type: "number", x: 0, y: 0,
                    label: "Radius", inputs: [], outputs: [],
                    params: { mode: "scalar", value: 0, x: 0, y: 0, z: 0, w: 0 },
                    exported: true,
                } as AnyDocumentNode,
                {
                    id: sinkId, type: "math", x: 200, y: 0,
                    label: "Math", inputs: [], outputs: [],
                    params: { operation: "add", a: 0, b: 0 },
                } as AnyDocumentNode,
            ],
            connections: [
                // Number's output feeds Math → primitive with only output connected → INPUT port on wrapper
                { id: generateConnectionId(), fromNodeId: numberId, fromPortId: "out-value", toNodeId: sinkId, toPortId: "in-param-a" },
            ],
        }
        const wrapper = buildSubgraphNodeFromGraph(graph, { x: 0, y: 0, label: "W" })
        const params = wrapper.params as { portSlots?: Array<{ nodeId: string; direction: string; label: string }> }
        expect(params.portSlots?.length).toBe(1)
        expect(params.portSlots?.[0].direction).toBe("input")
        expect(params.portSlots?.[0].label).toBe("Radius")
    })

    test("default assetSlots is empty array", () => {
        const wrapper = buildSubgraphNodeFromGraph(
            { nodes: [], connections: [] },
            { x: 0, y: 0, label: "X" },
        )
        const params = wrapper.params as { assetSlots?: unknown[] }
        expect(params.assetSlots).toEqual([])
    })
})

// Integration tests — wrapDocumentAsSubgraph (real filesystem)

describeIf(hasArchive() && hasNativeFS(), "wrapDocumentAsSubgraph — file I/O", () => {
    let testDir: string
    let sourcePath: string
    let targetPath: string

    beforeEach(() => {
        const fs = getFS()
        const timestamp = Date.now()
        const random = Math.floor(Math.random() * 10000)
        testDir = fs.join(fs.tempDir, `magerie-wrap-test-${timestamp}-${random}`)
        fs.mkdir(testDir)
        sourcePath = fs.join(testDir, "source.mage")
        targetPath = fs.join(testDir, "target.mage")
    })

    afterEach(async () => {
        const fs = getFS()
        if (testDir) {
            await fs.deleteRecursive(testDir)
        }
    })

    test("wraps an empty source document as an empty subgraph", () => {
        const create = createDocument(sourcePath, "Empty Doc")
        expect(create.ok).toBe(true)
        if (create.ok) create.value.close()

        const result = wrapDocumentAsSubgraph(sourcePath, null, { registry: getNodeRegistry() })
        expect(result.ok).toBe(true)
        if (result.ok) {
            expect(result.value.node.type).toBe("subgraph")
            expect(result.value.node.label).toBe("Empty Doc")
            expect(result.value.assetCount).toBe(0)
            const internal = result.value.node.subgraph as SubgraphInternalGraph
            expect(internal.nodes.length).toBe(0)
        }
    })

    test("wraps a source with graph content, preserving nodes and connections", () => {
        // Build a source doc with two nodes and one connection
        const createRes = createDocument(sourcePath, "Content Doc")
        expect(createRes.ok).toBe(true)
        if (!createRes.ok) return
        const sourceHandle = createRes.value

        const numId = generateNodeId()
        const mathId = generateNodeId()
        sourceHandle.updateGraph({
            nodes: [
                { id: numId, type: "number", x: 0, y: 0, label: "N", inputs: [], outputs: [],
                    params: { mode: "scalar", value: 42, x: 0, y: 0, z: 0, w: 0 } } as AnyDocumentNode,
                { id: mathId, type: "math", x: 200, y: 0, label: "M", inputs: [], outputs: [],
                    params: { operation: "add", a: 0, b: 0 } } as AnyDocumentNode,
            ],
            connections: [
                { id: generateConnectionId(), fromNodeId: numId, fromPortId: "out-value",
                    toNodeId: mathId, toPortId: "in-param-a" },
            ],
        })
        sourceHandle.save()
        sourceHandle.close()

        const result = wrapDocumentAsSubgraph(sourcePath, null, { registry: getNodeRegistry() })
        expect(result.ok).toBe(true)
        if (result.ok) {
            const internal = result.value.node.subgraph as SubgraphInternalGraph
            expect(internal.nodes.length).toBe(2)
            expect(internal.connections.length).toBe(1)
            // Fresh ids (an import of a copy of this board must not reuse
            // its node ids: layer assets are named after them), and the
            // connection follows them.
            const num = internal.nodes.find(n => n.type === "number")!
            const math = internal.nodes.find(n => n.type === "math")!
            expect([num.id, math.id].some(id => id === numId || id === mathId)).toBe(false)
            expect({ from: internal.connections[0].fromNodeId, to: internal.connections[0].toNodeId })
                .toEqual({ from: num.id, to: math.id })
        }
    })

    test("transfers asset blobs from source to target handle", () => {
        const createRes = createDocument(sourcePath, "Asset Source")
        expect(createRes.ok).toBe(true)
        if (!createRes.ok) return
        const source = createRes.value

        const assetData = new Uint8Array([1, 2, 3, 4, 5]).buffer
        source.writeAsset("test-asset-xyz.bin", "importedImage", assetData, "/some/original/path.bin")
        source.save()
        source.close()

        // Create target to receive blobs
        const targetRes = createDocument(targetPath, "Target")
        expect(targetRes.ok).toBe(true)
        if (!targetRes.ok) return
        const target = targetRes.value

        const result = wrapDocumentAsSubgraph(sourcePath, target, { registry: getNodeRegistry() })
        expect(result.ok).toBe(true)
        if (result.ok) {
            expect(result.value.assetCount).toBe(1)
            // Target now has the blob
            expect(target.hasAsset("test-asset-xyz.bin")).toBe(true)
            const copied = target.readAsset("test-asset-xyz.bin")
            expect(copied).toBeDefined()
            if (copied) {
                const view = new Uint8Array(copied)
                expect(Array.from(view)).toEqual([1, 2, 3, 4, 5])
            }
        }
        target.close()
    })

    test("warns (but succeeds) when currentHandle is null and source has assets", () => {
        const createRes = createDocument(sourcePath, "Asset Source")
        expect(createRes.ok).toBe(true)
        if (!createRes.ok) return
        const source = createRes.value
        source.writeAsset("blob1.bin", "importedImage", new Uint8Array([9]).buffer)
        source.save()
        source.close()

        const result = wrapDocumentAsSubgraph(sourcePath, null, { registry: getNodeRegistry() })
        expect(result.ok).toBe(true)
        if (result.ok) {
            expect(result.value.assetCount).toBe(0)
            expect(result.value.warnings.length).toBeGreaterThan(0)
        }
    })

    test("surfaces canvas-data state restores when source has painted canvases", () => {
        // A source doc with two canvasData assets — one legacy single-layer,
        // one per-layer — plus an unrelated importedImage asset that should
        // NOT show up in canvasStateRestores.
        const createRes = createDocument(sourcePath, "Painted Source")
        expect(createRes.ok).toBe(true)
        if (!createRes.ok) return
        const source = createRes.value

        const innerSingleLayerNodeId = "node-single-aaa"
        const innerLayeredNodeId = "node-layered-bbb"
        const innerLayerId = "layer-zzz"
        const png = new Uint8Array([1, 2, 3]).buffer
        source.writeAsset(`canvas-${innerSingleLayerNodeId}.png`, "canvasData", png)
        source.writeAsset(`canvas-${innerLayeredNodeId}-${innerLayerId}.png`, "canvasData", png)
        source.writeAsset("import-noise.png", "importedImage", png)
        source.save()
        source.close()

        const targetRes = createDocument(targetPath, "Target")
        expect(targetRes.ok).toBe(true)
        if (!targetRes.ok) return
        const target = targetRes.value

        const result = wrapDocumentAsSubgraph(sourcePath, target, { registry: getNodeRegistry() })
        expect(result.ok).toBe(true)
        if (result.ok) {
            // All three asset blobs transplanted to target
            expect(result.value.assetCount).toBe(3)

            // Only the two canvasData assets surface as state restores —
            // the importedImage one is filtered out.
            const restores = result.value.canvasStateRestores
            expect(restores.length).toBe(2)

            const single = restores.find(r => r.nodeId === innerSingleLayerNodeId)
            expect(single).toBeDefined()
            expect(single?.key).toBe("canvasDataAssetId")
            expect(single?.value).toBe(`assets/canvas-${innerSingleLayerNodeId}.png`)

            const layered = restores.find(r => r.nodeId === innerLayeredNodeId)
            expect(layered).toBeDefined()
            expect(layered?.key).toBe(`canvasDataAssetId:${innerLayerId}`)
            expect(layered?.value).toBe(`assets/canvas-${innerLayeredNodeId}-${innerLayerId}.png`)
        }
        target.close()
    })

    test("canvas-data state restores are empty when currentHandle is null", () => {
        const createRes = createDocument(sourcePath, "Painted Orphan")
        expect(createRes.ok).toBe(true)
        if (!createRes.ok) return
        const source = createRes.value
        source.writeAsset("canvas-node-orphan.png", "canvasData", new Uint8Array([7]).buffer)
        source.save()
        source.close()

        // Without a target handle, blobs aren't transplanted, so populating
        // restore tuples would point at IDs that don't exist in any blobstore.
        const result = wrapDocumentAsSubgraph(sourcePath, null, { registry: getNodeRegistry() })
        expect(result.ok).toBe(true)
        if (result.ok) {
            expect(result.value.assetCount).toBe(0)
            expect(result.value.canvasStateRestores.length).toBe(0)
        }
    })

    test("returns error for non-existent source path", () => {
        const fs = getFS()
        const fakePath = fs.join(testDir, "missing.mage")
        const result = wrapDocumentAsSubgraph(fakePath, null, { registry: getNodeRegistry() })
        expect(result.ok).toBe(false)
    })

    test("does not mutate the original source document", () => {
        const createRes = createDocument(sourcePath, "Immutable Source")
        expect(createRes.ok).toBe(true)
        if (!createRes.ok) return
        const source = createRes.value
        const numId = generateNodeId()
        source.updateGraph({
            nodes: [
                { id: numId, type: "number", x: 0, y: 0, label: "N", inputs: [], outputs: [],
                    params: { mode: "scalar", value: 7, x: 0, y: 0, z: 0, w: 0 } } as AnyDocumentNode,
            ],
            connections: [],
        })
        source.save()
        source.close()

        const wrap = wrapDocumentAsSubgraph(sourcePath, null, { registry: getNodeRegistry() })
        expect(wrap.ok).toBe(true)

        // Re-open and verify content is unchanged
        const reopen = openDocument(sourcePath, getNodeRegistry())
        expect(reopen.ok).toBe(true)
        if (reopen.ok) {
            expect(reopen.value.document.meta.name).toBe("Immutable Source")
            expect(reopen.value.document.graph.nodes.length).toBe(1)
            expect(reopen.value.document.graph.nodes[0].id).toBe(numId)
        }
    })
})
