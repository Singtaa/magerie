// A renamed port keeps its old ids (PortDefinition.formerIds), and every
// path that names a port by id reaches it by them: a saved board and the
// sidecars inside it, a package (the clipboard, a dropped or library one),
// an agent's graph_action wire (and so a script's board.connect, which sends
// one), and read_output / picture. Port review c56d3d51 B1: the wire is what
// a person keeps, so an old board must open with its wires on.
//
// No shipped node renames a port yet (B7, B8 will), so a test node does:
// "in-amount" became "in-strength", "out-image" became "out-result".

import { describe, describeIf, test, expect } from "./framework"
import { documentRoundTripAvailable, roundTripDocument } from "./test-helpers/documentRoundTrip"
import type { RoundTripNode } from "./test-helpers/documentRoundTrip"
import { nodeRegistry, nodePortId } from "../src/nodes"
import type { NodeDefinition } from "../src/nodes"
import { currentPortId } from "../src/graph-model"
import type { Graph, Connection } from "../src/graph-model"
import { createGraphNode, runtimeGraphToSubgraph, documentNodesToGraphNodes, loadSubgraphInternalGraph } from "../src/node-graph"
import type { GraphNode } from "../src/node-graph"
import { importPackage, NODE_PACKAGE_VERSION } from "../src/document"
import type { PackagedNode } from "../src/document"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp/types"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"

const RENAMED = "test:renamedPorts"

function renamedDefinition(): NodeDefinition {
    return {
        type: RENAMED,
        displayName: "Renamed Ports",
        description: "Two ports renamed since a board was saved",
        category: "INPUT",
        ports: {
            inputs: [
                { id: "in-image", name: "Image", type: "image" },
                { id: "in-strength", formerIds: ["in-amount"], name: "Strength", type: "number" },
            ],
            outputs: [{ id: "out-result", formerIds: ["out-image"], name: "Result", type: "image" }],
        },
        parameters: {},
        getDefaultParams: () => ({}),
        execute: async () => [],
    } as unknown as NodeDefinition
}

/** The test type, once per suite (the runner restores the registry). */
function registerRenamed(): void {
    if (!nodeRegistry.has(RENAMED)) nodeRegistry.register(renamedDefinition())
}

/** A Number into the renamed input, an image in, the renamed output out to
 *  a Blur: the wires as a build before the rename saved them, one end bare
 *  and one node-prefixed, as stored wires hold either. */
function oldLevel(): { nodes: GraphNode[]; connections: Connection[] } {
    const nodes = [
        createGraphNode({ type: "number", id: "num", x: 0, y: 0 }),
        createGraphNode({ type: "noise", id: "src", x: 0, y: 300 }),
        createGraphNode({ type: RENAMED, id: "t", x: 300, y: 0 }),
        createGraphNode({ type: "blur", id: "b", x: 600, y: 0 }),
    ]
    const connections: Connection[] = [
        { id: "c-num", fromNodeId: "num", fromPortId: "num-out-value", toNodeId: "t", toPortId: "in-amount" },
        { id: "c-img", fromNodeId: "src", fromPortId: "src-out-image", toNodeId: "t", toPortId: "t-in-image" },
        { id: "c-out", fromNodeId: "t", fromPortId: "t-out-image", toNodeId: "b", toPortId: "b-in-image" },
    ]
    return { nodes, connections }
}

/** Each wire's ends, and whether both name a port the loaded nodes have. */
function ends(nodes: ReadonlyArray<GraphNode>, connections: ReadonlyArray<Connection>): Array<[string, string, boolean]> {
    const has = (nodeId: string, portId: string, outputs: boolean) => {
        const n = nodes.find(x => x.id === nodeId)
        return !!n && (outputs ? n.outputs : n.inputs).some(p => p.id === portId || p.id === `${nodeId}-${portId}`)
    }
    return connections.map(c => [c.fromPortId, c.toPortId, has(c.fromNodeId, c.fromPortId, true) && has(c.toNodeId, c.toPortId, false)])
}

const EXPECTED_ENDS: Array<[string, string, boolean]> = [
    ["num-out-value", "in-strength", true],
    ["src-out-image", "t-in-image", true],
    ["t-out-result", "b-in-image", true],
]

describe("formerIds: the resolver and the registry's rules", () => {
    test("currentPortId: a former id names the port now, in the form it came in", () => {
        const ports = [{ id: "in-strength", formerIds: ["in-amount"] }, { id: "in-image" }]
        expect([
            currentPortId("t", "in-amount", ports),
            currentPortId("t", "t-in-amount", ports),
            currentPortId("t", "in-strength", ports),
            currentPortId("t", "in-image", ports),
            currentPortId("t", "in-nothing", ports),
        ]).toEqual(["in-strength", "t-in-strength", "in-strength", "in-image", "in-nothing"])
    })

    test("nodePortId reads the registry: outputs too, and an unknown type passes through", () => {
        registerRenamed()
        expect([
            nodePortId({ id: "t", type: RENAMED }, "out-image"),
            nodePortId({ id: "t", type: RENAMED }, "t-in-amount"),
            nodePortId({ id: "x", type: "test:noSuchType" }, "in-amount"),
        ]).toEqual(["out-result", "t-in-strength", "in-amount"])
    })

    test("the registry refuses a former id that is a port's id now", () => {
        const def = renamedDefinition()
        def.type = "test:formerIsCurrent" as never
        def.ports.inputs[1] = { ...def.ports.inputs[1], formerIds: ["in-image"] }
        expect(() => nodeRegistry.register(def)).toThrow("former port id \"in-image\" (on \"in-strength\") is a port's id now")
        expect(nodeRegistry.has("test:formerIsCurrent")).toBe(false)
    })

    test("the registry refuses a former id two ports claim", () => {
        const def = renamedDefinition()
        def.type = "test:formerTwice" as never
        def.ports.inputs[0] = { ...def.ports.inputs[0], formerIds: ["in-amount"] }
        expect(() => nodeRegistry.register(def)).toThrow("is claimed by two ports")
        expect(nodeRegistry.has("test:formerTwice")).toBe(false)
    })

    test("the registry refuses growing inputs whose ports do not follow the count", () => {
        const def = renamedDefinition()
        def.type = "test:badGrowing" as never
        def.capabilities = { growingInputs: { param: "count", prefix: "in-item-", max: 2 } }
        def.ports.inputs = [
            { id: "in-item-1", name: "Item 1", type: "image" },
            { id: "in-item-2", name: "Item 2", type: "image", visibleWhen: { param: "count", min: 3 } },
        ]
        expect(() => nodeRegistry.register(def)).toThrow("growingInputs wants input \"in-item-2\" shown from count >= 2")
        expect(nodeRegistry.has("test:badGrowing")).toBe(false)
    })

    // Two families (an Effect's Textures and Frames) each count in their own
    // param; a slider that picks among the inputs shown needs just one.
    const twoFamilies = (type: string) => {
        const def = renamedDefinition()
        def.type = type as never
        def.capabilities = { growingInputs: [{ param: "a", prefix: "in-a-", max: 2 }, { param: "b", prefix: "in-b-", max: 2 }] }
        def.ports.inputs = [
            { id: "in-a-1", name: "A 1", type: "image" },
            { id: "in-a-2", name: "A 2", type: "image", visibleWhen: { param: "a", min: 2 } },
            { id: "in-b-1", name: "B 1", type: "image" },
            { id: "in-b-2", name: "B 2", type: "image", visibleWhen: { param: "b", min: 2 } },
        ]
        return def
    }

    test("the registry takes two growing families, each its own count", () => {
        const def = twoFamilies("test:twoFamilies")
        nodeRegistry.register(def)
        try {
            expect(nodeRegistry.has("test:twoFamilies")).toBe(true)
        } finally {
            nodeRegistry.unregister("test:twoFamilies" as never)
        }
    })

    test("the registry refuses two families in one count, and a maxShownInputs slider over two families", () => {
        const shared = twoFamilies("test:sharedCount")
        shared.capabilities = { growingInputs: [{ param: "a", prefix: "in-a-", max: 2 }, { param: "a", prefix: "in-b-", max: 2 }] }
        expect(() => nodeRegistry.register(shared)).toThrow("growingInputs counts two families in one param")
        expect(nodeRegistry.has("test:sharedCount")).toBe(false)
        const picker = twoFamilies("test:pickerTwo")
        picker.parameters = { ...picker.parameters, pick: { type: "slider", label: "Pick", description: "Which input.", min: 1, max: 4, step: 1, default: 1, maxShownInputs: true } }
        expect(() => nodeRegistry.register(picker)).toThrow("slider \"pick\" picks among the inputs shown (maxShownInputs), which needs exactly one growingInputs family, not 2")
        expect(nodeRegistry.has("test:pickerTwo")).toBe(false)
    })
})

describeIf(documentRoundTripAvailable(), "formerIds: an old board opens with its wires (save, open)", () => {
    test("top-level wires move to the ports' ids now, bare and prefixed", async () => {
        registerRenamed()
        const level = oldLevel()
        const doc = await roundTripDocument(level.nodes as unknown as RoundTripNode[], level.connections as never)
        const nodes = documentNodesToGraphNodes(doc.graph.nodes)
        expect(ends(nodes, doc.graph.connections as unknown as Connection[])).toEqual(EXPECTED_ENDS)
    })

    test("a Subgraph's inside opens with its wires too", async () => {
        registerRenamed()
        const sg = createGraphNode({ type: "subgraph", id: "sg", x: 1000, y: 0 })
        sg.subgraph = runtimeGraphToSubgraph(oldLevel() as Graph)
        const doc = await roundTripDocument([sg] as unknown as RoundTripNode[])
        const opened = documentNodesToGraphNodes(doc.graph.nodes).find(n => n.id === "sg")!
        const inside = loadSubgraphInternalGraph(opened)
        expect(ends(inside.nodes, inside.connections)).toEqual(EXPECTED_ENDS)
    })
})

describe("formerIds: a package (clipboard, drop, library) lands with its wires", () => {
    test("importPackage moves old wire ends to the ports' ids now, on the new node ids", () => {
        registerRenamed()
        const level = oldLevel()
        const nodes: PackagedNode[] = level.nodes.map(n => ({
            id: n.id, type: n.type as never, label: n.label ?? n.id, x: n.x, y: n.y, params: (n.params ?? {}) as Record<string, unknown>, paramsVersion: 1,
        }))
        const result = importPackage({
            version: NODE_PACKAGE_VERSION, kind: "fragment", label: "old", nodeCount: nodes.length,
            nodes, connections: level.connections.map(c => ({ ...c })), assets: [],
        })
        const t = result.idMap.get("t")!
        const tEnds = result.connections.filter(c => c.toNodeId === t || c.fromNodeId === t)
            .map(c => (c.fromNodeId === t ? c.fromPortId : c.toPortId)).sort()
        expect(tEnds).toEqual([`${t}-in-image`, `${t}-out-result`, "in-strength"])
        expect(ends(result.nodes, result.connections).every(e => e[2])).toBe(true)
    })
})

describe("formerIds: an agent or a script names a port by its old id", () => {
    function serverOver(graph: Graph, outputSpy: string[] = []) {
        let root = graph
        const refs: MCPAppRefs = {
            getGraph: () => root,
            getDocumentName: () => "test.mage",
            getFilePath: () => null,
            getIsDirty: () => false,
            dispatchAction: (a) => {
                if (a.type === "addConnection") root = { ...root, connections: [...root.connections, a.connection] }
            },
            getBridge: () => null,
            pipeline: {
                getNodeOutput: (_nodeId: string, portId?: string) => { outputSpy.push(String(portId)); return null },
                execute: () => {},
            },
            undo: () => {},
            redo: () => {},
            getCanUndo: () => false,
            getCanRedo: () => false,
        }
        const server = createMCPServer(createMCPContext(refs))
        server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
        const call = (name: string, args: unknown) => (server.handleMessage({
            jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args },
        } as JSONRPCRequest) as JSONRPCResponse).result as { structuredContent?: { results?: Array<{ success: boolean }> } }
        return { call, graph: () => root }
    }

    test("graph_action addConnection: the wire lands on the ports' ids now", () => {
        registerRenamed()
        _resetRootGraphHandleForTests()
        const level = oldLevel()
        const mcp = serverOver({ nodes: level.nodes, connections: [] })
        const res = mcp.call("graph_action", { actions: [
            { action: "addConnection", fromNode: "num", fromPort: "out-value", toNode: "t", toPort: "in-amount" },
            { action: "addConnection", fromNode: "t", fromPort: "t-out-image", toNode: "b", toPort: "in-image" },
        ] })
        expect(res.structuredContent!.results!.map(r => r.success)).toEqual([true, true])
        expect(mcp.graph().connections.map(c => [c.fromPortId, c.toPortId])).toEqual([
            ["num-out-value", "t-in-strength"],
            ["t-out-result", "b-in-image"],
        ])
        _resetRootGraphHandleForTests()
    })

    test("read_output: an old output id reads the port now", () => {
        registerRenamed()
        const asked: string[] = []
        const mcp = serverOver({ nodes: oldLevel().nodes, connections: [] }, asked)
        mcp.call("read_output", { nodeId: "t", portId: "out-image" })
        expect(asked).toEqual(["out-result"])
    })
})
