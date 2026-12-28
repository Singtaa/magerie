// Subgraph sidecar integrity across transport (copy/paste) and document
// open (per-node migration). Regression tests for #287 items 6 + 7.
//
// Item 6: packageNode treated the stored sidecar form (SubgraphInternalGraph:
// interior nodes WITHOUT x/y + a `layout` position map) as runtime GraphNodes.
// It read undefined x/y (NaN positions on import) and silently dropped the
// `layout` and `actionBar` sidecars; importNode then rebuilt the sidecar with
// runtime-shaped nodes and NO layout map, so double-clicking a pasted
// subgraph threw TypeError at `stored.layout[id]` (graph-container.ts).
//
// Item 7: migrateDocumentNodes only walked doc.graph.nodes — paramsVersion
// migrations and type aliases never ran on subgraph interiors, and sidecars
// did not persist paramsVersion at all. Note the deliberate policy pinned
// below: interiors WITHOUT a stored paramsVersion are assumed CURRENT, not
// v1 — brush's v1→v2 migration is not idempotent and would corrupt
// current-shaped params if re-run.

import { describe, test, expect } from "./framework"
import { packageFromNodes, importPackage } from "../src/document/nodePackage"
import { migrateDocumentNodes } from "../src/document/mage-format"
import type { MagerieDocument } from "../src/document"
import {
    createGraphNode,
    runtimeGraphToSubgraph,
    subgraphToRuntimeGraph,
} from "../src/node-graph"
import type { SubgraphInternalGraph } from "../src/node-graph"
import { getNodeRegistry } from "../src/nodes"
import "../src/nodes" // ensure node registry is populated

function makeSubgraphNodeWithInterior() {
    const interior = createGraphNode({ type: "noise", x: 120, y: 80, id: "interior-1", label: "Inner Noise" })
    const stored = runtimeGraphToSubgraph({ nodes: [interior], connections: [] })
    const sgNode = createGraphNode({ type: "subgraph", x: 10, y: 20, id: "sg-1", label: "My Sub" })
    sgNode.subgraph = stored
    return { sgNode, stored }
}

function packageSingle(node: ReturnType<typeof createGraphNode>) {
    return packageFromNodes({ nodes: [node], connections: [], selectedNodeIds: [node.id] })
}

describe("subgraph sidecar: transport keeps the stored form intact (#287 item 6)", () => {
    test("packaging a stored-form sidecar reads interior positions from the layout map", () => {
        const { sgNode } = makeSubgraphNodeWithInterior()

        const pkg = packageSingle(sgNode)
        const pkgSub = (pkg.nodes[0] as { subgraph?: { nodes: Array<{ x: number; y: number }> } }).subgraph
        expect(pkgSub !== undefined).toBe(true)
        expect(Number.isFinite(pkgSub!.nodes[0].x)).toBe(true)
        expect(pkgSub!.nodes[0].x).toBe(120)
        expect(pkgSub!.nodes[0].y).toBe(80)
    })

    test("pasted subgraph re-enters with finite interior positions (no TypeError)", () => {
        const { sgNode } = makeSubgraphNodeWithInterior()

        const result = importPackage(packageSingle(sgNode))
        const pasted = result.nodes[0]
        const sidecar = pasted.subgraph as SubgraphInternalGraph

        // The sidecar must be in STORED form: a layout map keyed by the
        // (regenerated) interior ids.
        expect(typeof sidecar.layout).toBe("object")

        // Entering the pasted subgraph is what used to throw.
        const runtime = subgraphToRuntimeGraph(sidecar)
        expect(runtime.nodes).toHaveLength(1)
        expect(Number.isFinite(runtime.nodes[0].x)).toBe(true)
        expect(runtime.nodes[0].x).toBe(120)
        expect(runtime.nodes[0].y).toBe(80)
    })

    test("sidecar actionBar survives package -> import", () => {
        const { sgNode, stored } = makeSubgraphNodeWithInterior()
        stored.actionBar = { slots: [null, null, null] } as SubgraphInternalGraph["actionBar"]

        const result = importPackage(packageSingle(sgNode))
        const sidecar = result.nodes[0].subgraph as SubgraphInternalGraph
        expect(JSON.stringify(sidecar.actionBar)).toBe(JSON.stringify({ slots: [null, null, null] }))
    })

    test("legacy corrupted sidecar (runtime-shaped nodes, no layout map) enters without throwing", () => {
        // Documents saved while the paste bug was live hold sidecars shaped
        // like { nodes: GraphNode[], connections } — positions on the nodes
        // (possibly NaN), no layout map. Entry must tolerate them.
        const interior = createGraphNode({ type: "noise", x: 33, y: 44, id: "x1" })
        const corrupted = { nodes: [interior], connections: [] } as unknown as SubgraphInternalGraph
        const runtime = subgraphToRuntimeGraph(corrupted)
        expect(runtime.nodes).toHaveLength(1)
        // Positions rescued from the runtime-shaped node itself.
        expect(runtime.nodes[0].x).toBe(33)
        expect(runtime.nodes[0].y).toBe(44)

        // NaN positions (the old import bug wrote p.x + offset = NaN) clamp to 0.
        const nanInterior = { ...createGraphNode({ type: "noise", x: 0, y: 0, id: "x2" }), x: NaN, y: NaN }
        const corrupted2 = { nodes: [nanInterior], connections: [] } as unknown as SubgraphInternalGraph
        const runtime2 = subgraphToRuntimeGraph(corrupted2)
        expect(Number.isFinite(runtime2.nodes[0].x)).toBe(true)
        expect(runtime2.nodes[0].x).toBe(0)
    })

    test("interior rotation round-trips through the sidecar layout", () => {
        const interior = createGraphNode({ type: "image", x: 5, y: 6, id: "rot-1" })
        interior.rotation = 0.5
        const stored = runtimeGraphToSubgraph({ nodes: [interior], connections: [] })
        const runtime = subgraphToRuntimeGraph(stored)
        expect(runtime.nodes[0].rotation).toBe(0.5)
    })
})

describe("subgraph sidecar: interior params migrate like top-level nodes (#287 item 7)", () => {
    function docWithSidecarNode(interiorNode: Record<string, unknown>): MagerieDocument {
        return {
            graph: {
                nodes: [{
                    id: "sg-1", type: "subgraph", x: 0, y: 0, label: "S",
                    inputs: [], outputs: [], params: {},
                    subgraph: {
                        nodes: [interiorNode],
                        connections: [],
                        layout: { [interiorNode.id as string]: { x: 0, y: 0 } },
                    },
                }],
                connections: [],
            },
        } as unknown as MagerieDocument
    }

    test("migrateDocumentNodes migrates versioned params inside sidecars (brush v9 -> current)", () => {
        const doc = docWithSidecarNode({
            id: "b1", type: "brush", label: "B",
            params: { taperStart: 0.4, taperEnd: 0.2 },
            paramsVersion: 9,
        })

        const warnings = migrateDocumentNodes(doc, getNodeRegistry())
        const interior = (doc.graph.nodes[0] as unknown as { subgraph: { nodes: Array<Record<string, unknown>> } }).subgraph.nodes[0]
        const params = interior.params as Record<string, unknown>

        // v9 -> v10 renames taperStart -> taperStartLength.
        expect(params.taperStartLength).toBe(0.4)
        expect(interior.paramsVersion).toBe(getNodeRegistry().get("brush")!.paramsVersion ?? 1)
        expect(warnings.length >= 1).toBe(true)
    })

    test("type aliases resolve inside sidecars (imageInput -> image)", () => {
        const doc = docWithSidecarNode({
            id: "i1", type: "imageInput", label: "I", params: {},
        })

        migrateDocumentNodes(doc, getNodeRegistry())
        const interior = (doc.graph.nodes[0] as unknown as { subgraph: { nodes: Array<Record<string, unknown>> } }).subgraph.nodes[0]
        expect(interior.type).toBe("image")
    })

    test("interiors WITHOUT a stored paramsVersion are assumed current (no destructive re-migration)", () => {
        // Pre-fix sidecars never carried paramsVersion. Assuming v1 would
        // re-run brush's non-idempotent v1->v2 step, which unconditionally
        // rewrites sizeMin/Max from a `dynamicSize` field that current
        // params don't have — corrupting user brushes. Missing version
        // must mean "current": leave params exactly as saved.
        const saved = { sizeMin: 0.3, sizeMax: 0.9, taperStartLength: 0.7 }
        const doc = docWithSidecarNode({
            id: "b1", type: "brush", label: "B",
            params: { ...saved },
        })

        migrateDocumentNodes(doc, getNodeRegistry())
        const interior = (doc.graph.nodes[0] as unknown as { subgraph: { nodes: Array<Record<string, unknown>> } }).subgraph.nodes[0]
        expect(JSON.stringify(interior.params)).toBe(JSON.stringify(saved))
    })

    test("migration recurses into nested sidecars (depth 2)", () => {
        const doc = docWithSidecarNode({
            id: "inner-sg", type: "subgraph", label: "Nested", params: {},
            subgraph: {
                nodes: [{
                    id: "b2", type: "brush", label: "Deep",
                    params: { taperStart: 0.6 },
                    paramsVersion: 9,
                }],
                connections: [],
                layout: { b2: { x: 0, y: 0 } },
            },
        })

        migrateDocumentNodes(doc, getNodeRegistry())
        const level1 = (doc.graph.nodes[0] as unknown as { subgraph: { nodes: Array<Record<string, unknown>> } }).subgraph.nodes[0]
        const level2 = (level1.subgraph as { nodes: Array<Record<string, unknown>> }).nodes[0]
        expect((level2.params as Record<string, unknown>).taperStartLength).toBe(0.6)
    })

    test("runtimeGraphToSubgraph stamps interior paramsVersion for future opens", () => {
        const interior = createGraphNode({ type: "brush", x: 0, y: 0, id: "b1" })
        const stored = runtimeGraphToSubgraph({ nodes: [interior], connections: [] })
        const expected = getNodeRegistry().get("brush")!.paramsVersion ?? 1
        expect((stored.nodes[0] as unknown as { paramsVersion?: number }).paramsVersion).toBe(expected)
    })

    test("transport carries the interior's true paramsVersion and migrates on import", () => {
        // Hand-build a stored sidecar whose interior is v9-shaped — as if
        // saved by an older build — then copy/paste the subgraph node.
        const sgNode = createGraphNode({ type: "subgraph", x: 0, y: 0, id: "sg-1", label: "S" })
        sgNode.subgraph = {
            nodes: [{
                id: "b1", type: "brush", label: "Old Brush",
                params: { taperStart: 0.4 },
                paramsVersion: 9,
            }],
            connections: [],
            layout: { b1: { x: 7, y: 9 } },
        } as unknown as SubgraphInternalGraph

        const pkg = packageSingle(sgNode)
        const pkgInterior = (pkg.nodes[0] as unknown as { subgraph: { nodes: Array<{ paramsVersion: number }> } }).subgraph.nodes[0]
        // The package must carry the TRUE saved version, not stamp the
        // registry's current one (which would skip migration on import).
        expect(pkgInterior.paramsVersion).toBe(9)

        const result = importPackage(pkg)
        const sidecar = result.nodes[0].subgraph as SubgraphInternalGraph
        const imported = sidecar.nodes[0] as unknown as { params: Record<string, unknown> }
        expect(imported.params.taperStartLength).toBe(0.4)
    })
})
