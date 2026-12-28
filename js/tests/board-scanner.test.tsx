// Board Scanner Tests
//
// Covers scanAssets on a generic Board.
// Both functions must work uniformly on the Main Board, Subgraph interiors,
// and Image filter graphs — they only read structural fields, no UI.

import { describe, test, expect } from "./framework"
import { scanAssets } from "../src/board"
import type { Board } from "../src/graph-model"
import type { GraphNode, Connection } from "../src/graph-model"
import type { AssetSlot } from "../src/document"
import { generateNodeId } from "../src/document"
// Importing ../src/nodes triggers registry population (needed by classifier)
import "../src/nodes"

// Helpers

function mkNode(partial: Partial<GraphNode> & { type: GraphNode["type"]; label?: string }): GraphNode {
    return {
        id: generateNodeId(),
        x: 0,
        y: 0,
        label: partial.label ?? partial.type,
        inputs: [],
        outputs: [],
        params: {},
        ...partial,
    } as GraphNode
}

function mkBoard(nodes: GraphNode[], connections: Connection[] = []): Board {
    return { nodes, connections }
}

/** Build assetSlots that re-export each id with the given asset type. */
function reExportSlots(ids: string[], type: AssetSlot["type"], label = "x"): AssetSlot[] {
    return ids.map(nodeId => ({ nodeId, label, type, reExported: true }))
}

function emptySubgraphParams() {
    return { portSlots: [], assetSlots: [] }
}

// scanAssets — top-level behavior

describe("scanAssets — top level", () => {
    test("empty board returns empty array", () => {
        expect(scanAssets(mkBoard([]))).toEqual([])
    })

    test("non-exported brush/image/subgraph are not surfaced", () => {
        const board = mkBoard([
            mkNode({ type: "brush", label: "My Brush" }),
            mkNode({ type: "image", label: "My Image" }),
            mkNode({ type: "subgraph", label: "My Subgraph", params: emptySubgraphParams() }),
        ])
        expect(scanAssets(board)).toEqual([])
    })

    test("exported brush/image/subgraph are surfaced", () => {
        const brush = mkNode({ type: "brush", label: "Charcoal", exported: true })
        const image = mkNode({ type: "image", label: "Texture", exported: true })
        const sub = mkNode({ type: "subgraph", label: "Effect", exported: true, params: emptySubgraphParams() })
        const assets = scanAssets(mkBoard([brush, image, sub]))
        expect(assets.length).toBe(3)
        expect(assets.map(a => a.type).sort()).toEqual(["brush", "image", "subgraph"])
        expect(assets.find(a => a.type === "brush")?.label).toBe("Charcoal")
    })

    test("exported Number/Color/Text/Boolean are NOT assets (they are ports, not assets)", () => {
        const board = mkBoard([
            mkNode({ type: "number", label: "Radius", exported: true, params: { mode: "scalar", value: 0, x: 0, y: 0, z: 0, w: 0 } }),
            mkNode({ type: "color", label: "Tint", exported: true, params: { color: "#ffffff" } }),
            mkNode({ type: "text", label: "Caption", exported: true, params: { text: "", language: "plaintext" } }),
            mkNode({ type: "boolean", label: "Flag", exported: true, params: { value: false } }),
        ])
        expect(scanAssets(board)).toEqual([])
    })

    test("exported Image is surfaced as an asset (Image is both port and asset)", () => {
        const image = mkNode({ type: "image", label: "Base", exported: true })
        const assets = scanAssets(mkBoard([image]))
        expect(assets.length).toBe(1)
        expect(assets[0].type).toBe("image")
        expect(assets[0].id).toBe(image.id)
    })
})

// scanAssets — re-export semantics (one membrane at a time)

describe("scanAssets — re-exports", () => {
    test("nested exported brush is NOT surfaced to parent without re-export", () => {
        const nestedBrush = {
            id: generateNodeId(),
            type: "brush",
            label: "Nested Brush",
            exported: true,
        }
        const subWithNested = mkNode({
            type: "subgraph",
            label: "Container",
            params: emptySubgraphParams(),
            subgraph: { nodes: [nestedBrush], connections: [], layout: {} },
        })
        // Parent subgraph wrapper has no assetSlots flagged for re-export.
        // Nested brush must stay invisible at the parent's layer.
        expect(scanAssets(mkBoard([subWithNested]))).toEqual([])
    })

    test("nested exported brush IS surfaced when parent subgraph re-exports it", () => {
        const nestedId = generateNodeId()
        const nestedBrush = {
            id: nestedId,
            type: "brush",
            label: "Nested Brush",
            exported: true,
        }
        const subWithReExport = mkNode({
            type: "subgraph",
            label: "Container",
            params: { portSlots: [], assetSlots: reExportSlots([nestedId], "brush", "Nested Brush") },
            subgraph: { nodes: [nestedBrush], connections: [], layout: {} },
        })
        const assets = scanAssets(mkBoard([subWithReExport]))
        expect(assets.length).toBe(1)
        expect(assets[0].id).toBe(nestedId)
        expect(assets[0].type).toBe("brush")
        expect(assets[0].label).toBe("Nested Brush")
        expect(assets[0].reExportedVia).toEqual([subWithReExport.id])
    })

    test("re-export of a non-existent nested node is silently skipped", () => {
        const subWithStaleRef = mkNode({
            type: "subgraph",
            label: "Container",
            params: { portSlots: [], assetSlots: reExportSlots(["does-not-exist"], "brush") },
            subgraph: { nodes: [], connections: [], layout: {} },
        })
        expect(scanAssets(mkBoard([subWithStaleRef]))).toEqual([])
    })

    test("re-export of a nested Value node (number) is skipped — only asset types re-export", () => {
        const nestedNum = {
            id: generateNodeId(),
            type: "number",
            label: "Threshold",
            exported: true,
        }
        const sub = mkNode({
            type: "subgraph",
            label: "Container",
            params: { portSlots: [], assetSlots: reExportSlots([nestedNum.id], "brush") },
            subgraph: { nodes: [nestedNum], connections: [], layout: {} },
        })
        expect(scanAssets(mkBoard([sub]))).toEqual([])
    })

    test("top-level and re-exported assets appear in the same scan", () => {
        const topBrush = mkNode({ type: "brush", label: "Top", exported: true })

        const nestedId = generateNodeId()
        const nestedImage = { id: nestedId, type: "image", label: "Nested Img", exported: true }
        const sub = mkNode({
            type: "subgraph",
            label: "Container",
            params: { portSlots: [], assetSlots: reExportSlots([nestedId], "image") },
            subgraph: { nodes: [nestedImage], connections: [], layout: {} },
        })

        const assets = scanAssets(mkBoard([topBrush, sub]))
        expect(assets.length).toBe(2)
        expect(assets.find(a => a.id === topBrush.id)?.reExportedVia).toBe(undefined)
        expect(assets.find(a => a.id === nestedId)?.reExportedVia).toEqual([sub.id])
    })

    test("multi-layer: outer + inner subgraph must BOTH re-export for grandchild to surface", () => {
        const brushId = generateNodeId()
        const innerSubId = generateNodeId()
        const brush = { id: brushId, type: "brush", label: "Deep", exported: true }
        const innerSub = {
            id: innerSubId,
            type: "subgraph",
            label: "Inner",
            params: { portSlots: [], assetSlots: reExportSlots([brushId], "brush") },
            subgraph: { nodes: [brush], connections: [], layout: {} },
        }
        const outerSub = mkNode({
            type: "subgraph",
            label: "Outer",
            params: { portSlots: [], assetSlots: reExportSlots([brushId], "brush") },
            subgraph: { nodes: [innerSub], connections: [], layout: {} },
        })
        const assets = scanAssets(mkBoard([outerSub]))
        expect(assets.length).toBe(1)
        expect(assets[0].id).toBe(brushId)
        // Path is outermost-to-innermost: outer first, inner second
        expect(assets[0].reExportedVia).toEqual([outerSub.id, innerSubId])
    })

    test("multi-layer: grandchild hidden when inner subgraph does NOT re-export it", () => {
        const brushId = generateNodeId()
        const innerSubId = generateNodeId()
        const brush = { id: brushId, type: "brush", label: "Deep", exported: true }
        // Inner has empty assetSlots — brush stops at inner's layer
        const innerSub = {
            id: innerSubId,
            type: "subgraph",
            label: "Inner",
            params: emptySubgraphParams(),
            subgraph: { nodes: [brush], connections: [], layout: {} },
        }
        // Outer tries to re-export the brush directly — but inner didn't surface it,
        // so outer's request has nothing to grab.
        const outerSub = mkNode({
            type: "subgraph",
            label: "Outer",
            params: { portSlots: [], assetSlots: reExportSlots([brushId], "brush") },
            subgraph: { nodes: [innerSub], connections: [], layout: {} },
        })
        expect(scanAssets(mkBoard([outerSub]))).toEqual([])
    })

    test("multi-layer: grandchild hidden when outer does NOT re-export it (but inner does)", () => {
        const brushId = generateNodeId()
        const innerSubId = generateNodeId()
        const brush = { id: brushId, type: "brush", label: "Deep", exported: true }
        const innerSub = {
            id: innerSubId,
            type: "subgraph",
            label: "Inner",
            params: { portSlots: [], assetSlots: reExportSlots([brushId], "brush") },
            subgraph: { nodes: [brush], connections: [], layout: {} },
        }
        // Outer has empty assetSlots — so inner's exposed brush dies at outer's layer.
        const outerSub = mkNode({
            type: "subgraph",
            label: "Outer",
            params: emptySubgraphParams(),
            subgraph: { nodes: [innerSub], connections: [], layout: {} },
        })
        expect(scanAssets(mkBoard([outerSub]))).toEqual([])
    })
})
