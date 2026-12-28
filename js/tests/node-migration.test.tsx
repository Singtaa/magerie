// Per-Node Migration System Tests
// Tests for paramsVersion-based migration and unknown node preservation,
// through migrateDocumentNodes: the per-node pass openDocumentCore
// (js/src/document/io.ts) runs on every load.

import { describe, describeIf, test, expect } from "./framework"
import { migrateDocumentNodes } from "../src/document/mage-format"
import { documentRoundTripAvailable, roundTripDocument } from "./test-helpers"
import type { MagerieDocument } from "../src/document"
import { getNodeRegistry } from "../src/nodes"

const registry = getNodeRegistry()

// Helpers

function makeV1Doc(nodes: MagerieDocument["graph"]["nodes"]): MagerieDocument {
    return {
        schemaVersion: "1.0.0",
        meta: { name: "Test", author: null, createdAt: "2026-01-01T00:00:00Z", modifiedAt: "2026-01-01T00:00:00Z" },
        graph: {
            nodes,
            connections: [],
        },
        assets: [],
    }
}

/** A saved node as the load path sees it: no ports resolved for unknown types. */
function savedNode(id: string, type: string, params: Record<string, unknown>, paramsVersion?: number): MagerieDocument["graph"]["nodes"][number] {
    const node = { id, type: type as any, x: 0, y: 0, label: id, inputs: [], outputs: [], params: params as any }
    return (paramsVersion === undefined ? node : { ...node, paramsVersion }) as MagerieDocument["graph"]["nodes"][number]
}

// Per-Node Migration

describe("Per-Node Migration", () => {
    test("a node saved at its definition's paramsVersion is left alone", () => {
        // blur is registered at paramsVersion 1 (the default), saved at 1.
        const doc = makeV1Doc([savedNode("n1", "blur", { radius: 5 }, 1)])
        const warnings = migrateDocumentNodes(doc, registry)

        expect(warnings.length).toBe(0)
        expect((doc.graph.nodes[0].params as any).radius).toBe(5)
    })

    test("missing paramsVersion defaults to 1", () => {
        const doc = makeV1Doc([savedNode("n1", "blur", { radius: 10 })])
        // No paramsVersion on the saved node: top-level nodes read it as v1.
        expect((doc.graph.nodes[0] as any).paramsVersion).toBe(undefined)

        const warnings = migrateDocumentNodes(doc, registry)
        expect(warnings.length).toBe(0)
        expect((doc.graph.nodes[0].params as any).radius).toBe(10)
    })

})

// Unknown Node Preservation

describe("Unknown Node Preservation", () => {
    test("unknown node type is preserved with _unknownType flag", () => {
        const doc = makeV1Doc([savedNode("x1", "nonExistentPlugin", { customVal: 99 })])
        const warnings = migrateDocumentNodes(doc, registry)

        const node = doc.graph.nodes[0]
        expect(node.type).toBe("nonExistentPlugin")
        expect((node as any)._unknownType).toBe(true)
        expect((node.params as any).customVal).toBe(99)
        expect(node.inputs.length).toBe(0)
        expect(node.outputs.length).toBe(0)
        expect(warnings.length).toBe(1)
        expect(warnings[0]).toContain("Unknown node type")
        expect(warnings[0]).toContain("nonExistentPlugin")
    })

    test("mixed known and unknown nodes in same document", () => {
        const doc = makeV1Doc([
            savedNode("n1", "blur", { radius: 5 }),
            savedNode("n2", "unknownPlugin", { x: 1 }),
            savedNode("n3", "noise", { type: "perlin", scale: 1 }),
        ])
        const warnings = migrateDocumentNodes(doc, registry)

        // Known nodes should NOT have _unknownType
        expect((doc.graph.nodes[0] as any)._unknownType).toBe(undefined)
        expect((doc.graph.nodes[2] as any)._unknownType).toBe(undefined)

        // Unknown node should have _unknownType
        expect((doc.graph.nodes[1] as any)._unknownType).toBe(true)

        // Only one warning for the unknown node
        expect(warnings.length).toBe(1)
        expect(warnings[0]).toContain("unknownPlugin")
    })
})

describe("A board saved with a Video Baker (#1060)", () => {
    // The node is deleted outright, with no converter (no real users yet).
    // An old board still opens: the generic unknown-type path keeps the node
    // and its data, and nothing runs it.
    test("loads with the Video Baker kept as an unknown node, the rest as before", () => {
        const doc = makeV1Doc([
            savedNode("n1", "noise", { type: "perlin", scale: 1 }),
            savedNode("vb1", "videoBaker", { filters: ["f1"], draft: true, assetRef: "assets/abc" }, 1),
        ])
        const warnings = migrateDocumentNodes(doc, registry)

        // Liveness: the known node loads as before.
        expect((doc.graph.nodes[0] as any)._unknownType).toBe(undefined)
        const baker = doc.graph.nodes[1]
        expect(baker.type as string).toBe("videoBaker")
        expect((baker as any)._unknownType).toBe(true)
        expect((baker.params as any).assetRef).toBe("assets/abc")
        expect(warnings.some(w => w.includes("videoBaker"))).toBe(true)
        expect(registry.get("videoBaker")).toBe(undefined)
    })
})

describeIf(documentRoundTripAvailable(), "Unknown Node Preservation across save and reopen", () => {
    test("an unknown node comes back from disk with its type, paramsVersion and params, flagged", async () => {
        const doc = await roundTripDocument([
            { id: "x1", type: "futureNode", label: "Future", params: { a: 1, b: "two" }, paramsVersion: 3 },
            { id: "n1", type: "blur", label: "Blur", params: { radius: 5 } },
        ])
        const unknown = doc.graph.nodes.find(n => n.id === "x1")!
        expect(unknown.type as string).toBe("futureNode")
        expect((unknown as { paramsVersion?: number }).paramsVersion).toBe(3)
        expect((unknown.params as Record<string, unknown>).a).toBe(1)
        expect((unknown.params as Record<string, unknown>).b).toBe("two")
        expect((unknown as { _unknownType?: boolean })._unknownType).toBe(true)
        expect((doc.graph.nodes.find(n => n.id === "n1") as { _unknownType?: boolean })._unknownType).toBe(undefined)
    })
})

// migrateDocumentNodes (for v1 format)

describe("migrateDocumentNodes", () => {
    test("marks unknown node types with _unknownType", () => {
        const doc = makeV1Doc([{
            id: "x1",
            type: "removedNode" as any,
            x: 0, y: 0,
            label: "Removed",
            inputs: [], outputs: [],
            params: { val: 42 } as any,
        }])

        const warnings = migrateDocumentNodes(doc, registry)

        expect((doc.graph.nodes[0] as any)._unknownType).toBe(true)
        expect(warnings.length).toBe(1)
        expect(warnings[0]).toContain("Unknown node type")
    })

    test("known nodes without version mismatch are unchanged", () => {
        const doc = makeV1Doc([{
            id: "b1",
            type: "blur" as any,
            x: 0, y: 0,
            label: "Blur",
            inputs: [], outputs: [],
            params: { radius: 10, quality: "high" } as any,
        }])

        const warnings = migrateDocumentNodes(doc, registry)

        expect(warnings.length).toBe(0)
        expect((doc.graph.nodes[0].params as any).radius).toBe(10)
        expect((doc.graph.nodes[0] as any)._unknownType).toBe(undefined)
    })
})
