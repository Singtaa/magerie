// Brush discovery — stroke-texture resolution regression tests.
//
// resolveBrushShapeTextures(...) — deep walk for pipeline texture prep; no
// membrane filter (see discoverBrushNodes.ts for why). The picker's brush
// list is export-gated elsewhere (the document asset registry); that gating
// is covered by document-asset-registry.test (getAllBrushes).

import { describe, test, expect } from "./framework"
import { resolveBrushShapeTextures } from "../src/brush"
import type { NodeLike } from "../src/brush"
import type { Connection } from "../src/graph-model"
// Registry side-effects for any node-type lookups by consumers
import "../src/nodes"

function rawBrush(id: string, extra: Partial<NodeLike> = {}): NodeLike {
    return { id, type: "brush", params: { size: 20 }, ...extra }
}

function rawContainer(id: string, inner: { nodes: NodeLike[]; connections?: Connection[] }): NodeLike {
    return {
        id,
        type: "subgraph",
        subgraph: {
            nodes: inner.nodes,
            connections: inner.connections ?? [],
        },
    }
}

describe("resolveBrushShapeTextures", () => {
    test("maps top-level brush → upstream texture via in-shape connection", () => {
        const nodes: NodeLike[] = [rawBrush("b1"), { id: "tex", type: "image" }]
        const connections: Connection[] = [{
            id: "c1",
            fromNodeId: "tex",
            fromPortId: "tex-out-image",
            toNodeId: "b1",
            toPortId: "in-shape",
        }]
        const textures = new Map([["tex", "tex-id-123"]])
        const out = new Map<string, string>()
        resolveBrushShapeTextures(nodes, connections, textures, out)
        expect(out.get("node:b1")).toBe("tex-id-123")
    })

    test("accepts prefixed port id variant (`${nodeId}-in-shape`)", () => {
        const nodes: NodeLike[] = [rawBrush("b1"), { id: "tex", type: "image" }]
        const connections: Connection[] = [{
            id: "c1",
            fromNodeId: "tex",
            fromPortId: "tex-out-image",
            toNodeId: "b1",
            toPortId: "b1-in-shape",
        }]
        const textures = new Map([["tex", "tex-id-456"]])
        const out = new Map<string, string>()
        resolveBrushShapeTextures(nodes, connections, textures, out)
        expect(out.get("node:b1")).toBe("tex-id-456")
    })

    test("resolves shape textures for brushes nested inside subgraphs (no membrane filter)", () => {
        const innerConnections: Connection[] = [{
            id: "c-inner",
            fromNodeId: "inner-tex",
            fromPortId: "inner-tex-out-image",
            toNodeId: "inner-brush",
            toPortId: "in-shape",
        }]
        const nodes: NodeLike[] = [
            rawContainer("sg", {
                nodes: [
                    rawBrush("inner-brush"),
                    { id: "inner-tex", type: "image" },
                ],
                connections: innerConnections,
            }),
        ]
        const textures = new Map([["inner-tex", "nested-tex-id"]])
        const out = new Map<string, string>()
        resolveBrushShapeTextures(nodes, [], textures, out)
        expect(out.get("node:inner-brush")).toBe("nested-tex-id")
    })

    test("skips brush when upstream texture is not yet in the pipeline map", () => {
        const nodes: NodeLike[] = [rawBrush("b1")]
        const connections: Connection[] = [{
            id: "c1",
            fromNodeId: "tex",
            fromPortId: "tex-out-image",
            toNodeId: "b1",
            toPortId: "in-shape",
        }]
        const textures = new Map<string, string>()
        const out = new Map<string, string>()
        resolveBrushShapeTextures(nodes, connections, textures, out)
        expect(out.has("node:b1")).toBe(false)
    })

    test("skips brush with no in-shape connection", () => {
        const nodes: NodeLike[] = [rawBrush("b1")]
        const out = new Map<string, string>()
        resolveBrushShapeTextures(nodes, [], new Map(), out)
        expect(out.has("node:b1")).toBe(false)
    })
})
