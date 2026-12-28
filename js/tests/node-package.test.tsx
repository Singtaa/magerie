// Tests for the NodePackage serialization format
//
// Verifies the round-trip: runtime nodes → package → JSON → package → runtime nodes
// Reuses the test framework's beforeEach/describe/test/expect pattern.

import { describe, test, expect } from "./framework"
import { packageFromNodes, importPackage, NODE_PACKAGE_VERSION } from "../src/document/nodePackage"
import type { GraphNode, Connection } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"
import "../src/nodes" // ensure node registry is populated

function makeNoiseNode(id: string, x: number, y: number, label = "Noise"): GraphNode {
    return {
        id,
        type: "noise",
        x,
        y,
        label,
        inputs: [],
        outputs: [{ id: `${id}-out`, name: "Output", type: "image" }],
        params: { scale: 4, octaves: 3 },
    }
}

function makeBlurNode(id: string, x: number, y: number): GraphNode {
    return {
        id,
        type: "blur",
        x,
        y,
        label: "Blur",
        inputs: [{ id: `${id}-in`, name: "Input", type: "image" }],
        outputs: [{ id: `${id}-out`, name: "Output", type: "image" }],
        params: { radius: 5 },
    }
}

function makeTextNode(id: string, x: number, y: number, text: string): GraphNode {
    return {
        id,
        type: "text",
        x,
        y,
        label: "Text",
        inputs: [{ id: `${id}-in-text`, name: "Text", type: "text" }],
        outputs: [{ id: `${id}-out-text`, name: "Text", type: "text" }],
        params: { text, language: "plain" },
    }
}

describe("NodePackage Text node content survives copy/paste", () => {
    test("text param round-trips through packageFromNodes → importPackage", () => {
        const node = makeTextNode("t1", 0, 0, "hello world")
        const pkg = packageFromNodes({
            nodes: [node],
            connections: [],
            selectedNodeIds: ["t1"],
        })
        expect(pkg.nodes[0].params.text).toBe("hello world")
        expect(pkg.nodes[0].params.language).toBe("plain")

        const result = importPackage(pkg)
        expect(result.nodes).toHaveLength(1)
        expect(result.nodes[0].type).toBe("text")
        expect((result.nodes[0].params as { text?: string }).text).toBe("hello world")
        expect((result.nodes[0].params as { language?: string }).language).toBe("plain")
    })
})

describe("NodePackage inline summary (for chat bot)", () => {
    test("Text node summary inlines its prose content", () => {
        const node = makeTextNode("t1", 0, 0, "describe a forest scene at dusk")
        const pkg = packageFromNodes({ nodes: [node], connections: [], selectedNodeIds: ["t1"] })
        const summary = pkg.nodes[0].summary
        expect(typeof summary).toBe("string")
        expect(summary).toContain("describe a forest scene at dusk")
    })

    test("Color node summary surfaces the hex value", () => {
        // ColorNodeParams uses key `color` (not `value`) — see io/color/definition.ts.
        // Easy to mistype, hence the explicit pin.
        const node: GraphNode = {
            id: "c1",
            type: "color",
            x: 0,
            y: 0,
            label: "Color",
            inputs: [],
            outputs: [{ id: "c1-out", name: "Color", type: "color" }],
            params: { color: "#ff0000" },
        }
        const pkg = packageFromNodes({ nodes: [node], connections: [], selectedNodeIds: ["c1"] })
        const summary = pkg.nodes[0].summary
        expect(typeof summary).toBe("string")
        expect(summary).toContain("#ff0000")
    })

    test("Internal `_*` params are filtered from summaries", () => {
        // Convention: keys with leading underscore are runtime state, not
        // user-facing content. Otherwise they'd surface in the bot's view of
        // every pill ("_status=idle, _error=, ...").
        const node: GraphNode = {
            id: "n1",
            type: "text",
            x: 0,
            y: 0,
            label: "Text",
            inputs: [],
            outputs: [{ id: "n1-out", name: "Text", type: "text" }],
            params: { language: "python", _status: "idle", _error: "" },
        }
        const pkg = packageFromNodes({ nodes: [node], connections: [], selectedNodeIds: ["n1"] })
        const summary = pkg.nodes[0].summary ?? ""
        expect(summary).toContain("language=")
        expect(summary).not.toContain("_status")
        expect(summary).not.toContain("_error")
    })

    test("Filter node summary covers params it doesn't override (Blur)", () => {
        // Generic fallback should still produce a useful summary for nodes
        // without a custom getInlineSummary — every type should be covered.
        const node = makeBlurNode("b1", 0, 0)
        const pkg = packageFromNodes({ nodes: [node], connections: [], selectedNodeIds: ["b1"] })
        const summary = pkg.nodes[0].summary
        expect(typeof summary).toBe("string")
        expect(summary).toContain("radius")
        expect(summary).toContain("5")
    })

    test("Long text fields are truncated with a marker (no unbounded prompts)", () => {
        const long = "a".repeat(10_000)
        const node = makeTextNode("t-long", 0, 0, long)
        const pkg = packageFromNodes({ nodes: [node], connections: [], selectedNodeIds: ["t-long"] })
        const summary = pkg.nodes[0].summary ?? ""
        expect(summary.length).toBeLessThan(long.length)
        expect(summary).toContain("(truncated)")
    })

    test("Text-bearing field newlines are escaped to keep summary on one line", () => {
        // Multi-line text would otherwise break the per-line dialog format
        // when the bot rewrites tokens.
        const multiline = "line one\nline two\nline three"
        const node = makeTextNode("t-ml", 0, 0, multiline)
        const pkg = packageFromNodes({ nodes: [node], connections: [], selectedNodeIds: ["t-ml"] })
        const summary = pkg.nodes[0].summary ?? ""
        expect(summary).not.toContain("\n")
        expect(summary).toContain("\\n")
        expect(summary).toContain("line one")
        expect(summary).toContain("line three")
    })

    test("getInlineSummary throwing falls back to generic dump (no breakage)", () => {
        // Defensive: a buggy override on a NodeDefinition must not break Cmd+C
        // or chat-send. Monkey-patch noise's definition with a thrower, run the
        // package path, restore, assert the package was built with the generic
        // dump and packageFromNodes didn't throw.
        const def = getNodeRegistry().get("noise") as { getInlineSummary?: (...args: unknown[]) => string } | undefined
        expect(def).not.toBe(undefined)
        const original = def!.getInlineSummary
        def!.getInlineSummary = () => { throw new Error("intentional test failure") }
        try {
            const pkg = packageFromNodes({
                nodes: [makeNoiseNode("n-throw", 0, 0)],
                connections: [],
                selectedNodeIds: ["n-throw"],
            })
            const summary = pkg.nodes[0].summary
            // Generic dump used: contains the params key=value form.
            expect(typeof summary).toBe("string")
            expect(summary).toContain("scale=4")
            expect(summary).toContain("octaves=3")
        } finally {
            if (original === undefined) delete def!.getInlineSummary
            else def!.getInlineSummary = original
        }
    })

    test("Subgraph node summary surfaces the nested-graph size (custom override)", () => {
        // The Subgraph node's interesting state lives on the GraphNode
        // sidecar `subgraph`, not in `params` — the generic fallback would
        // miss it entirely, so the definition's getInlineSummary override
        // pulls the nested-node count out explicitly.
        const node: GraphNode = {
            id: "s1",
            type: "subgraph",
            x: 0,
            y: 0,
            label: "MySubgraph",
            inputs: [],
            outputs: [],
            params: { portSlots: [], assetSlots: [] },
            subgraph: {
                nodes: [
                    makeNoiseNode("inner-a", 0, 0),
                    makeBlurNode("inner-b", 200, 0),
                ],
                connections: [],
            } as unknown as GraphNode["subgraph"],
        }
        const pkg = packageFromNodes({ nodes: [node], connections: [], selectedNodeIds: ["s1"] })
        const summary = pkg.nodes[0].summary ?? ""
        expect(summary).toContain("2 nested nodes")
    })

    test("Asset markers in params render as <asset:hash> placeholders", () => {
        // Image nodes with asset markers would otherwise serialize as
        // unwieldy {$asset: "..."} blobs in a generic dump.
        const node: GraphNode = {
            id: "i1",
            type: "image",
            x: 0,
            y: 0,
            label: "Image",
            inputs: [],
            outputs: [{ id: "i1-out", name: "Output", type: "image" }],
            params: {
                assetRef: { $asset: "0123456789abcdef0123456789abcdef" },
                canvasWidth: 1024,
                canvasHeight: 1024,
            },
        }
        const pkg = packageFromNodes({ nodes: [node], connections: [], selectedNodeIds: ["i1"] })
        const summary = pkg.nodes[0].summary ?? ""
        expect(summary).toContain("<asset:0123456789ab>")
        expect(summary).toContain("canvasWidth")
        expect(summary).toContain("1024")
    })
})

describe("NodePackage round-trip", () => {
    test("packages a single node with no connections", () => {
        const nodes = [makeNoiseNode("n1", 100, 200)]
        const pkg = packageFromNodes({
            nodes,
            connections: [],
            selectedNodeIds: ["n1"],
        })

        expect(pkg.version).toBe(NODE_PACKAGE_VERSION)
        expect(pkg.kind).toBe("fragment")
        expect(pkg.nodeCount).toBe(1)
        expect(pkg.nodes).toHaveLength(1)
        expect(pkg.connections).toHaveLength(0)
        expect(pkg.nodes[0].type).toBe("noise")
        expect(pkg.nodes[0].x).toBe(100)
        expect(pkg.nodes[0].y).toBe(200)
        expect(pkg.label).toBe("Noise")
    })

    test("derives label as 'N nodes' for multiple selection", () => {
        const nodes = [
            makeNoiseNode("n1", 0, 0),
            makeBlurNode("n2", 200, 0),
        ]
        const pkg = packageFromNodes({
            nodes,
            connections: [],
            selectedNodeIds: ["n1", "n2"],
        })
        expect(pkg.label).toBe("2 nodes")
        expect(pkg.nodeCount).toBe(2)
    })

    test("includes only internal connections", () => {
        const nodes = [
            makeNoiseNode("n1", 0, 0),
            makeBlurNode("n2", 200, 0),
            makeNoiseNode("n3", 400, 0, "Outsider"),
        ]
        const connections: Connection[] = [
            // Internal: n1 → n2 (both selected)
            { id: "c1", fromNodeId: "n1", fromPortId: "n1-out", toNodeId: "n2", toPortId: "n2-in" },
            // External: n3 → n2 (n3 not selected) — should be dropped
            { id: "c2", fromNodeId: "n3", fromPortId: "n3-out", toNodeId: "n2", toPortId: "n2-in" },
        ]

        const pkg = packageFromNodes({
            nodes,
            connections,
            selectedNodeIds: ["n1", "n2"],
        })

        expect(pkg.connections).toHaveLength(1)
        expect(pkg.connections[0].fromNodeId).toBe("n1")
        expect(pkg.connections[0].toNodeId).toBe("n2")
    })

    test("survives JSON round-trip", () => {
        const nodes = [
            makeNoiseNode("n1", 100, 100),
            makeBlurNode("n2", 300, 100),
        ]
        const connections: Connection[] = [
            { id: "c1", fromNodeId: "n1", fromPortId: "n1-out", toNodeId: "n2", toPortId: "n2-in" },
        ]

        const pkg = packageFromNodes({
            nodes,
            connections,
            selectedNodeIds: ["n1", "n2"],
        })

        // Round-trip through JSON
        const json = JSON.stringify(pkg)
        const parsed = JSON.parse(json)

        expect(parsed.version).toBe(NODE_PACKAGE_VERSION)
        expect(parsed.nodes).toHaveLength(2)
        expect(parsed.connections).toHaveLength(1)
    })

    test("importPackage regenerates IDs and rebuilds ports from definition", () => {
        const original = [makeBlurNode("blur-original", 100, 200)]
        const pkg = packageFromNodes({
            nodes: original,
            connections: [],
            selectedNodeIds: ["blur-original"],
        })

        const result = importPackage(pkg)

        expect(result.nodes).toHaveLength(1)
        // ID should be different (regenerated)
        expect(result.nodes[0].id).not.toBe("blur-original")
        // Type and params preserved
        expect(result.nodes[0].type).toBe("blur")
        expect(result.nodes[0].params?.radius).toBe(5)
        // Position preserved (no offset)
        expect(result.nodes[0].x).toBe(100)
        expect(result.nodes[0].y).toBe(200)
        // Ports rebuilt from definition (so they have content)
        expect(result.nodes[0].inputs.length).toBeGreaterThan(0)
        expect(result.nodes[0].outputs.length).toBeGreaterThan(0)
        // Port IDs follow new node ID
        expect(result.nodes[0].inputs[0].id.startsWith(result.nodes[0].id + "-")).toBe(true)
        // idMap maps old → new
        expect(result.idMap.get("blur-original")).toBe(result.nodes[0].id)
    })

    test("importPackage remaps connection node and port IDs", () => {
        const nodes = [
            makeNoiseNode("n1", 0, 0),
            makeBlurNode("n2", 200, 0),
        ]
        const connections: Connection[] = [
            { id: "c1", fromNodeId: "n1", fromPortId: "n1-out", toNodeId: "n2", toPortId: "n2-in" },
        ]

        const pkg = packageFromNodes({
            nodes,
            connections,
            selectedNodeIds: ["n1", "n2"],
        })
        const result = importPackage(pkg)

        const newN1Id = result.idMap.get("n1")!
        const newN2Id = result.idMap.get("n2")!
        expect(result.connections).toHaveLength(1)
        expect(result.connections[0].fromNodeId).toBe(newN1Id)
        expect(result.connections[0].toNodeId).toBe(newN2Id)
        // Port IDs remapped to use new node IDs
        expect(result.connections[0].fromPortId.startsWith(newN1Id + "-")).toBe(true)
        expect(result.connections[0].toPortId.startsWith(newN2Id + "-")).toBe(true)
    })

    test("importPackage applies dropPosition offset", () => {
        const nodes = [
            makeNoiseNode("n1", 100, 100),
            makeBlurNode("n2", 300, 200),
        ]

        const pkg = packageFromNodes({
            nodes,
            connections: [],
            selectedNodeIds: ["n1", "n2"],
        })
        const result = importPackage(pkg, { dropPosition: { x: 0, y: 0 } })

        // Selection top-left was (100, 100). With dropPosition (0, 0), offset = (-100, -100).
        expect(result.nodes[0].x).toBe(0)
        expect(result.nodes[0].y).toBe(0)
        expect(result.nodes[1].x).toBe(200)
        expect(result.nodes[1].y).toBe(100)
    })

    test("retains instanceOf only when source is in package", () => {
        const nodes: GraphNode[] = [
            { ...makeNoiseNode("source", 0, 0) },
            { ...makeNoiseNode("instance", 200, 0), instanceOf: "source" },
            { ...makeNoiseNode("orphan", 400, 0), instanceOf: "external-node-not-in-pkg" },
        ]

        // Package source + instance — instanceOf should survive (remapped on import)
        const pkg1 = packageFromNodes({
            nodes,
            connections: [],
            selectedNodeIds: ["source", "instance"],
        })
        const sourceNode = pkg1.nodes.find(n => n.id === "source")!
        const instanceNode = pkg1.nodes.find(n => n.id === "instance")!
        expect(instanceNode.instanceOf).toBe("source")
        expect(sourceNode.instanceOf).toBeUndefined()

        // Package only the orphan — instanceOf points outside the package, should be dropped
        const pkg2 = packageFromNodes({
            nodes,
            connections: [],
            selectedNodeIds: ["orphan"],
        })
        expect(pkg2.nodes[0].instanceOf).toBeUndefined()
    })

    test("retains managedBy only when manager is in package", () => {
        const nodes: GraphNode[] = [
            { ...makeNoiseNode("manager", 0, 0) },
            { ...makeBlurNode("managed", 200, 0), managedBy: "manager" },
        ]

        const pkg1 = packageFromNodes({
            nodes,
            connections: [],
            selectedNodeIds: ["manager", "managed"],
        })
        const managedNode = pkg1.nodes.find(n => n.id === "managed")!
        expect(managedNode.managedBy).toBe("manager")

        const pkg2 = packageFromNodes({
            nodes,
            connections: [],
            selectedNodeIds: ["managed"],
        })
        expect(pkg2.nodes[0].managedBy).toBeUndefined()
    })

    test("regenerates layer IDs on import", () => {
        const nodeWithLayers: GraphNode = {
            id: "img1",
            type: "image",
            x: 0,
            y: 0,
            label: "Image",
            inputs: [],
            outputs: [],
            params: {
                layers: [
                    { id: "layer-orig-1", name: "Background", visible: true },
                    { id: "layer-orig-2", name: "Foreground", visible: true },
                ],
                activeLayerId: "layer-orig-2",
            },
        }

        const pkg = packageFromNodes({
            nodes: [nodeWithLayers],
            connections: [],
            selectedNodeIds: ["img1"],
        })
        const result = importPackage(pkg)

        const newParams = result.nodes[0].params as { layers: Array<{ id: string }>, activeLayerId: string }
        // Layer IDs are regenerated
        expect(newParams.layers[0].id).not.toBe("layer-orig-1")
        expect(newParams.layers[1].id).not.toBe("layer-orig-2")
        // activeLayerId points to the new ID
        expect(newParams.activeLayerId).toBe(newParams.layers[1].id)
        // layerIdMaps tracks the mapping
        const map = result.layerIdMaps.get("img1")!
        expect(map.get("layer-orig-1")).toBe(newParams.layers[0].id)
        expect(map.get("layer-orig-2")).toBe(newParams.layers[1].id)
    })

    test("rejects unsupported version", () => {
        const pkg = packageFromNodes({
            nodes: [makeNoiseNode("n1", 0, 0)],
            connections: [],
            selectedNodeIds: ["n1"],
        })
        const tampered = { ...pkg, version: 999 }
        let threw = false
        try {
            importPackage(tampered)
        } catch {
            threw = true
        }
        expect(threw).toBe(true)
    })

    test("rejects packages exceeding MAX_FRAGMENT_NODES", () => {
        const tooMany: GraphNode[] = []
        const ids: string[] = []
        for (let i = 0; i < 101; i++) {
            tooMany.push(makeNoiseNode(`n${i}`, i * 10, 0))
            ids.push(`n${i}`)
        }
        let threw = false
        try {
            packageFromNodes({ nodes: tooMany, connections: [], selectedNodeIds: ids })
        } catch {
            threw = true
        }
        expect(threw).toBe(true)
    })
})
