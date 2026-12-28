// buildDocumentAssetRegistry — unit tests for the in-document LibraryRegistry.
//
// Pure: builds from a plain Board {nodes, connections} + a (here null)
// DocumentHandle, so we assert structural behavior without the app shell.
// list() must be export-gated (via scanAssets), getNode must resolve any
// node in the tree (including nested, non-exported ones) for clone/shape
// lookups, and blob reads must no-op safely when there's no handle.

import { describe, test, expect } from "./framework"
import { buildDocumentAssetRegistry } from "../src/library"
import type { GraphNode, Connection } from "../src/graph-model"
import type { Board } from "../src/graph-model"

function node(p: { id: string; type: string; label?: string; exported?: boolean }): GraphNode {
    return {
        id: p.id,
        type: p.type,
        x: 0,
        y: 0,
        label: p.label ?? p.id,
        inputs: [],
        outputs: [],
        params: {},
        ...(p.exported ? { exported: true } : {}),
    } as GraphNode
}

describe("buildDocumentAssetRegistry", () => {
    test("list() surfaces only exported asset-type nodes (export-gated)", () => {
        const board: Board = {
            nodes: [
                node({ id: "b1", type: "brush", label: "Charcoal", exported: true }),
                node({ id: "i1", type: "image", label: "Hidden", exported: false }),
                node({ id: "i2", type: "image", label: "Shown", exported: true }),
                // exported, but not an asset type -> excluded
                node({ id: "f1", type: "blur", label: "Blur", exported: true }),
            ],
            connections: [],
        }
        const reg = buildDocumentAssetRegistry(board, null)
        const ids = reg.list().map(m => m.id).sort()
        expect(ids.join(",")).toBe("b1,i2")
    })

    test("getNode resolves any tree node, exported or not, including nested", () => {
        const interior = node({ id: "inner", type: "image", label: "Inner", exported: true })
        const sg = node({ id: "sg", type: "subgraph", label: "SG", exported: false })
        ;(sg as GraphNode & { subgraph?: { nodes: GraphNode[]; connections: Connection[] } }).subgraph = {
            nodes: [interior],
            connections: [],
        }
        const board: Board = {
            nodes: [
                node({ id: "i1", type: "image", label: "Hidden", exported: false }),
                sg,
            ],
            connections: [],
        }
        const reg = buildDocumentAssetRegistry(board, null)
        expect(reg.getNode("i1")?.id).toBe("i1")       // non-exported, top-level
        expect(reg.getNode("inner")?.id).toBe("inner") // nested inside the subgraph
        expect(reg.has("sg")).toBe(true)
        expect(reg.getNode("nope")).toBe(null)
    })

    test("getAllBrushes returns only exported brushes", () => {
        const board: Board = {
            nodes: [
                node({ id: "b1", type: "brush", exported: true }),
                node({ id: "b2", type: "brush", exported: false }),
                node({ id: "i1", type: "image", exported: true }),
            ],
            connections: [],
        }
        const reg = buildDocumentAssetRegistry(board, null)
        const brushes = reg.getAllBrushes()
        expect(brushes.length).toBe(1)
        expect(brushes[0].id).toBe("b1")
    })

    test("getAllBrushes respects the subgraph re-export membrane (picker behavior)", () => {
        // A brush exported INSIDE a subgraph that doesn't re-export it must
        // not surface at this layer — this is the brush picker's Phase 3
        // gating, shared with the Library tab.
        const innerBrush = node({ id: "inner-b", type: "brush", exported: true })
        const sg = node({ id: "sg", type: "subgraph" })
        ;(sg as GraphNode & { subgraph?: { nodes: GraphNode[]; connections: Connection[] } }).subgraph = {
            nodes: [innerBrush],
            connections: [],
        }
        const board: Board = {
            nodes: [node({ id: "top-b", type: "brush", exported: true }), sg],
            connections: [],
        }
        const ids = buildDocumentAssetRegistry(board, null).getAllBrushes().map(b => b.id)
        expect(ids.includes("top-b")).toBe(true)    // top-level exported brush surfaces
        expect(ids.includes("inner-b")).toBe(false) // nested, not re-exported -> gated
    })

    test("blob reads no-op without a doc handle; sourcePath falls back", () => {
        const reg = buildDocumentAssetRegistry({ nodes: [], connections: [] }, null)
        expect(reg.readBlob("x")).toBe(null)
        expect(reg.extractBlobToTemp("x")).toBe(null)
        expect(reg.getBrushShapePath("x")).toBe(null)
        expect(reg.sourcePath).toBe("(document)")
    })
})
