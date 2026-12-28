// Tests the document-schema migration that renames the "geometry" node
// to "materialPreview" (2.2.0 -> 2.3.0). Locks in the rename so saved
// .mage files with the old type continue to load after the rename
// lands. Pure type rename: same params, same ports, same render.

import { describe, test, expect } from "./framework"
import { migrateDocument, CURRENT_SCHEMA_VERSION } from "../src/document"

describe("geometry -> materialPreview migration (2.2.0 -> 2.3.0)", () => {
    test("a geometry node has its type rewritten to materialPreview", () => {
        const doc = {
            schemaVersion: "2.2.0" as const,
            graph: {
                nodes: [
                    {
                        id: "geom-A",
                        type: "geometry",
                        x: 500,
                        y: 200,
                        params: { lightAngle: 2.3, lightElevation: 0.7 },
                    },
                ],
                connections: [],
            },
        }

        const migrated = migrateDocument(doc) as typeof doc
        expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
        expect(migrated.graph.nodes.length).toBe(1)
        expect(migrated.graph.nodes[0].type).toBe("materialPreview")
        expect(migrated.graph.nodes[0].id).toBe("geom-A")
        // Position + params untouched: it's a pure rename.
        expect(migrated.graph.nodes[0].x).toBe(500)
        expect(migrated.graph.nodes[0].y).toBe(200)
        expect(migrated.graph.nodes[0].params).toEqual({ lightAngle: 2.3, lightElevation: 0.7 })
    })

    test("other node types are untouched", () => {
        const doc = {
            schemaVersion: "2.2.0" as const,
            graph: {
                nodes: [
                    { id: "n1", type: "noise", x: 0, y: 0, params: {} },
                    { id: "n2", type: "geometry", x: 100, y: 0, params: {} },
                    { id: "n3", type: "material", x: 200, y: 0, params: {} },
                ],
                connections: [],
            },
        }

        const migrated = migrateDocument(doc) as typeof doc
        expect(migrated.graph.nodes[0].type).toBe("noise")
        expect(migrated.graph.nodes[1].type).toBe("materialPreview")
        expect(migrated.graph.nodes[2].type).toBe("material")
    })

    test("connections to and from a geometry node survive the rename", () => {
        // The migration only rewrites node.type. Connection endpoints use
        // node IDs (unchanged), so they should still resolve correctly.
        const doc = {
            schemaVersion: "2.2.0" as const,
            graph: {
                nodes: [
                    { id: "mat", type: "material", x: 0, y: 0, params: {} },
                    { id: "geom", type: "geometry", x: 200, y: 0, params: {} },
                ],
                connections: [
                    {
                        id: "c1",
                        fromNodeId: "mat",
                        fromPortId: "mat-out-material",
                        toNodeId: "geom",
                        toPortId: "geom-in-material",
                    },
                ],
            },
        }

        const migrated = migrateDocument(doc) as typeof doc
        expect(migrated.graph.connections.length).toBe(1)
        expect(migrated.graph.connections[0].toNodeId).toBe("geom")
        // Geom node now has the new type but the same id.
        const target = migrated.graph.nodes.find(n => n.id === "geom")
        expect(target!.type).toBe("materialPreview")
    })

    test("geometry nodes inside a subgraph sidecar are renamed too", () => {
        const doc = {
            schemaVersion: "2.2.0" as const,
            graph: {
                nodes: [
                    {
                        id: "sub-A",
                        type: "subgraph",
                        x: 0,
                        y: 0,
                        params: {},
                        subgraph: {
                            nodes: [
                                { id: "inner-geom", type: "geometry", x: 0, y: 0, params: {} },
                            ],
                            connections: [],
                        },
                    },
                ],
                connections: [],
            },
        }

        const migrated = migrateDocument(doc) as typeof doc
        const sub = migrated.graph.nodes[0] as { subgraph: { nodes: Array<{ type: string }> } }
        expect(sub.subgraph.nodes[0].type).toBe("materialPreview")
    })
})
