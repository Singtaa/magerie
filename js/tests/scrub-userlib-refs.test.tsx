// scrubUserLibRefs — save-time architectural guard.
//
// Saved `.mage` docs must depend only on themselves and MAL. The
// scrubber walks the doc graph (recursing into subgraph sidecars) and
// clears any `userLib:` ref that slipped in. These tests verify the
// guard catches all three carrier fields (assetRef, previewThumbnail,
// instanceOf) and recurses into nested sidecars.

import { describe, test, expect } from "./framework"
import { scrubUserLibRefs } from "../src/document"
import type { DocumentGraph, AnyDocumentNode } from "../src/document"

describe("scrubUserLibRefs", () => {
    test("clears userLib: ref on params.assetRef, params.previewThumbnail, instanceOf", () => {
        const graph: DocumentGraph = {
            nodes: [
                {
                    id: "img", type: "image", x: 0, y: 0, label: "Img",
                    inputs: [], outputs: [],
                    params: { assetRef: "userLib:lib|tex.png" },
                } as unknown as AnyDocumentNode,
                {
                    id: "brush", type: "brush", x: 0, y: 0, label: "Brush",
                    inputs: [], outputs: [],
                    params: { previewThumbnail: "userLib:lib|thumb.png" },
                } as unknown as AnyDocumentNode,
                {
                    id: "sub", type: "subgraph", x: 0, y: 0, label: "Sub",
                    inputs: [], outputs: [],
                    params: {},
                    instanceOf: "userLib:lib|src",
                } as unknown as AnyDocumentNode,
            ],
            connections: [],
        }
        const cleared = scrubUserLibRefs(graph)
        expect(cleared).toBe(3)

        const img = graph.nodes![0] as unknown as { params?: { assetRef?: string } }
        expect(img.params?.assetRef).toBe("")

        const brush = graph.nodes![1] as unknown as { params?: { previewThumbnail?: string } }
        expect(brush.params?.previewThumbnail).toBe("")

        const sub = graph.nodes![2] as unknown as { instanceOf?: string }
        expect(sub.instanceOf).toBeUndefined()
    })

    test("leaves embedded / mal / external refs alone", () => {
        const graph: DocumentGraph = {
            nodes: [
                {
                    id: "a", type: "image", x: 0, y: 0, label: "Embedded",
                    inputs: [], outputs: [],
                    params: { assetRef: "assets/foo.png" },
                } as unknown as AnyDocumentNode,
                {
                    id: "b", type: "image", x: 0, y: 0, label: "MAL",
                    inputs: [], outputs: [],
                    params: { assetRef: "mal:bundled.png" },
                } as unknown as AnyDocumentNode,
                {
                    id: "c", type: "image", x: 0, y: 0, label: "Ext",
                    inputs: [], outputs: [],
                    params: { assetRef: "/Users/foo/bar.png" },
                } as unknown as AnyDocumentNode,
            ],
            connections: [],
        }
        const cleared = scrubUserLibRefs(graph)
        expect(cleared).toBe(0)
        const a = graph.nodes![0] as unknown as { params?: { assetRef?: string } }
        expect(a.params?.assetRef).toBe("assets/foo.png")
    })

    test("recurses into subgraph sidecars (clears nested userLib refs)", () => {
        const inner = {
            id: "inner", type: "image", x: 0, y: 0, label: "Inner",
            inputs: [], outputs: [],
            params: { assetRef: "userLib:lib|deep.png" },
        } as unknown as AnyDocumentNode
        const sub = {
            id: "sub", type: "subgraph", x: 0, y: 0, label: "Sub",
            inputs: [], outputs: [],
            params: {},
            subgraph: { nodes: [inner], connections: [] },
        } as unknown as AnyDocumentNode

        const graph: DocumentGraph = { nodes: [sub], connections: [] }
        const cleared = scrubUserLibRefs(graph)
        expect(cleared).toBe(1)
        const innerAfter = (graph.nodes![0] as unknown as { subgraph?: { nodes?: AnyDocumentNode[] } }).subgraph!.nodes![0]
        expect((innerAfter as unknown as { params?: { assetRef?: string } }).params?.assetRef).toBe("")
    })

    test("returns 0 for an empty / clean graph (no warnings, no work)", () => {
        const graph: DocumentGraph = { nodes: [], connections: [] }
        expect(scrubUserLibRefs(graph)).toBe(0)
    })
})
