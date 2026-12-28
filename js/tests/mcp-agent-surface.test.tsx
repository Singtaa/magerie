// MCP agent surface (P2 of the full-board MCP work).
// Pins the discoverability + missing-basics layer:
//   - the catalog (searchNodes) advertises buttons: agentSurface buttons on
//     custom-body nodes (JavaScript run, Image to Video renderButton) plus
//     button-type parameters (Export node's exportButton), and merges
//     agentSurface params (Image to Video durationSec) into `parameters`;
//   - triggerButton validates keys against that same set (typos fail);
//   - renameNode / resizeNode / duplicateNodes / setSelection mutations;
//   - the per-node resource magerie://window/{id}/node/{nodeId}.

import { describe, test, expect } from "./framework"
import { createMCPContext, isValidNodeButton } from "../src/mcp/createContext"
import { createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { NodeGraphAction, GraphCommandBridge } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/graph-model"
import type { MCPAppRefs } from "../src/mcp/types"

function makeRefs(graph: Graph, dispatched: NodeGraphAction[], bridge?: Partial<GraphCommandBridge>): MCPAppRefs {
    return {
        getGraph: () => graph,
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (a) => dispatched.push(a),
        getBridge: () => (bridge as GraphCommandBridge | undefined) ?? null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
}

function jsNode(id: string): GraphNode {
    return {
        id, type: "javascript", x: 0, y: 0, label: "JavaScript",
        inputs: [],
        outputs: [{ id: `${id}-out-out`, name: "out", type: "renderer2d" }],
        params: { code: "x" },
    } as unknown as GraphNode
}

// Catalog: buttons + agentSurface params

describe("MCP catalog — buttons and agentSurface params", () => {
    const ctx = createMCPContext(makeRefs({ nodes: [], connections: [] }, []))

    test("javascript entry lists run + syncManifest buttons", () => {
        const entry = ctx.searchNodes(undefined, undefined, undefined, undefined).find(e => e.type === "javascript")
        const keys = (entry?.buttons ?? []).map(b => b.key)
        expect(keys).toContain("run")
        expect(keys).toContain("syncManifest")
    })

    test("videoRender entry lists renderButton and custom-body params", () => {
        const entry = ctx.searchNodes().find(e => e.type === "videoRender")
        expect((entry?.buttons ?? []).map(b => b.key)).toContain("renderButton")
        expect(entry?.parameters.durationSec?.type).toBe("number")
        expect(entry?.parameters.fps?.default).toBe(30)
    })

    test("export entry folds its button-type parameter into buttons (not parameters)", () => {
        const entry = ctx.searchNodes().find(e => e.type === "export")
        expect((entry?.buttons ?? []).map(b => b.key)).toContain("exportButton")
        expect(entry?.parameters.exportButton).toBe(undefined)
        expect(entry?.parameters.format?.type).toBe("select")
    })

    test("nodes without buttons omit the field", () => {
        const entry = ctx.searchNodes().find(e => e.type === "noise")
        expect(entry?.buttons).toBe(undefined)
    })
})

// triggerButton validation

describe("MCP triggerButton — key validation", () => {
    test("isValidNodeButton accepts agentSurface + button params, rejects unknowns", () => {
        expect(isValidNodeButton("javascript", "run")).toBe(true)
        expect(isValidNodeButton("videoRender", "renderButton")).toBe(true)
        expect(isValidNodeButton("frameBaker", "bakeButton")).toBe(true)
        expect(isValidNodeButton("export", "exportButton")).toBe(true)
        expect(isValidNodeButton("materialPreview", "resetLight")).toBe(true)
        expect(isValidNodeButton("javascript", "explode")).toBe(false)
        expect(isValidNodeButton("noise", "run")).toBe(false)
    })

    test("valid key dispatches; unknown key fails without dispatching", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs({ nodes: [jsNode("js1")], connections: [] }, dispatched))
        expect(ctx.triggerNodeButton("main", "js1", "run")).toBe(true)
        expect(dispatched.length).toBe(1)
        expect(ctx.triggerNodeButton("main", "js1", "explode")).toBe(false)
        expect(dispatched.length).toBe(1)
    })

    test("resetButton is universally accepted (library-managed reset)", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs({ nodes: [jsNode("js1")], connections: [] }, dispatched))
        expect(ctx.triggerNodeButton("main", "js1", "resetButton")).toBe(true)
    })
})

// renameNode / resizeNode

describe("MCP renameNode", () => {
    test("dispatches renameNode with previousLabel", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs({ nodes: [jsNode("js1")], connections: [] }, dispatched))
        expect(ctx.applyGraphVerb("main", { action: "renameNode", nodeId: "js1", label: "My Script" }).success).toBe(true)
        const action = dispatched[0] as { type: string; label: string; previousLabel?: string }
        expect(action.type).toBe("renameNode")
        expect(action.label).toBe("My Script")
        expect(action.previousLabel).toBe("JavaScript")
    })

    test("unknown node fails", () => {
        const ctx = createMCPContext(makeRefs({ nodes: [], connections: [] }, []))
        expect(ctx.applyGraphVerb("main", { action: "renameNode", nodeId: "ghost", label: "x" }).success).toBe(false)
    })

    test("missing/empty label fails without dispatching (untyped-caller guard)", () => {
        // Found by real-client testing: a wrong-keyed rename dispatched
        // label: undefined and silently nuked the node's label.
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs({ nodes: [jsNode("js1")], connections: [] }, dispatched))
        expect(ctx.applyGraphVerb("main", { action: "renameNode", nodeId: "js1", label: undefined as unknown as string }).success).toBe(false)
        expect(ctx.applyGraphVerb("main", { action: "renameNode", nodeId: "js1", label: "" }).success).toBe(false)
        expect(dispatched.length).toBe(0)
    })
})

describe("MCP graph_action — action shape validation", () => {
    function serveShape(refs: MCPAppRefs) {
        const server = createMCPServer(createMCPContext(refs))
        server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
        return server
    }

    test("addNode with a misplaced top-level `code` fails loudly instead of half-succeeding", () => {
        // The motivating live failure: a client put `code` beside `position`
        // instead of inside `params` - the node was created with DEFAULT code
        // and the custom code silently dropped, success: true.
        const dispatched: NodeGraphAction[] = []
        const server = serveShape(makeRefs({ nodes: [], connections: [] }, dispatched))
        const res = server.handleMessage({
            jsonrpc: "2.0", id: 2, method: "tools/call",
            params: {
                name: "graph_action",
                arguments: { actions: [{ action: "addNode", type: "javascript", position: { x: 0, y: 0 }, code: "// custom" }] },
            },
        } as JSONRPCRequest) as JSONRPCResponse
        const sc = (res.result as { structuredContent: { success: boolean; results: Array<{ error?: string }> } }).structuredContent
        expect(sc.success).toBe(false)
        expect(sc.results[0].error?.includes("params")).toBe(true)
        expect(dispatched.length).toBe(0)
    })

    test("well-formed actions still pass; unknown action types are rejected", () => {
        const dispatched: NodeGraphAction[] = []
        const server = serveShape(makeRefs({ nodes: [], connections: [] }, dispatched))
        const res = server.handleMessage({
            jsonrpc: "2.0", id: 3, method: "tools/call",
            params: {
                name: "graph_action",
                arguments: {
                    actions: [
                        { action: "addNode", type: "noise", position: { x: 0, y: 0 } },
                        { action: "explodeNode", nodeId: "x" },
                    ],
                },
            },
        } as JSONRPCRequest) as JSONRPCResponse
        const sc = (res.result as { structuredContent: { results: Array<{ success: boolean; error?: string }> } }).structuredContent
        expect(sc.results[0].success).toBe(true)
        expect(sc.results[1].success).toBe(false)
        expect(sc.results[1].error?.includes("Unknown action type")).toBe(true)
    })
})

describe("MCP mutation input guards (untyped JSON callers)", () => {
    test("resizeNode rejects non-numeric dims", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs({ nodes: [jsNode("js1")], connections: [] }, dispatched))
        expect(ctx.applyGraphVerb("main", { action: "resizeNode", nodeId: "js1", width: undefined as unknown as number, height: 300 }).success).toBe(false)
        expect(ctx.applyGraphVerb("main", { action: "resizeNode", nodeId: "js1", width: NaN, height: 300 }).success).toBe(false)
        expect(dispatched.length).toBe(0)
    })

    test("duplicateNodes rejects a bare string (would iterate per-character)", () => {
        const ctx = createMCPContext(makeRefs({ nodes: [jsNode("js1")], connections: [] }, []))
        expect(ctx.duplicateNodes("main", "js1" as unknown as string[])).toBe(null)
    })

    test("setSelection rejects non-arrays", () => {
        let called = false
        const bridge: Partial<GraphCommandBridge> = { setSelection: () => { called = true } }
        const ctx = createMCPContext(makeRefs({ nodes: [jsNode("js1")], connections: [] }, [], bridge))
        expect(ctx.setSelection("main", "js1" as unknown as string[])).toBe(false)
        expect(called).toBe(false)
    })
})

describe("MCP resizeNode", () => {
    test("userSized node resizes, clamped to its content minimum", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs({ nodes: [jsNode("js1")], connections: [] }, dispatched))
        expect(ctx.applyGraphVerb("main", { action: "resizeNode", nodeId: "js1", width: 500, height: 10 }).success).toBe(true)
        const action = dispatched[0] as { type: string; width: number; height: number; interim: boolean }
        expect(action.type).toBe("resizeNode")
        expect(action.width).toBe(500)
        // 10 is far below the JavaScript node's min height -> clamped up
        expect(action.height).toBeGreaterThan(10)
        expect(action.interim).toBe(false)
    })

    test("non-userSized node refuses", () => {
        const noise = { ...jsNode("n1"), type: "noise" } as GraphNode
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs({ nodes: [noise], connections: [] }, dispatched))
        expect(ctx.applyGraphVerb("main", { action: "resizeNode", nodeId: "n1", width: 500, height: 400 }).success).toBe(false)
        expect(dispatched.length).toBe(0)
    })
})

// duplicateNodes

describe("MCP duplicateNodes", () => {
    function duoGraph(): Graph {
        return {
            nodes: [
                { id: "a", type: "noise", x: 0, y: 0, label: "Noise", inputs: [], outputs: [{ id: "a-out-image", name: "Image", type: "image" }], params: {} },
                { id: "b", type: "blur", x: 300, y: 0, label: "Blur", inputs: [{ id: "b-in-image", name: "Image", type: "image" }], outputs: [{ id: "b-out-image", name: "Image", type: "image" }], params: {} },
            ] as unknown as GraphNode[],
            connections: [{ id: "c1", fromNodeId: "a", fromPortId: "a-out-image", toNodeId: "b", toPortId: "b-in-image" }],
        }
    }

    test("duplicates nodes + intra-set connection with fresh remapped ids and offset", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs(duoGraph(), dispatched))
        const ids = ctx.duplicateNodes("main", ["a", "b"], { x: 100, y: 50 })
        expect(ids?.length).toBe(2)
        expect(ids).not.toContain("a")
        expect(ids).not.toContain("b")

        const added = dispatched.filter(d => d.type === "addNode") as Array<{ node: GraphNode }>
        expect(added.length).toBe(2)
        const dupA = added.find(d => d.node.type === "noise")!.node
        expect(dupA.x).toBe(100)
        expect(dupA.y).toBe(50)

        const conns = dispatched.filter(d => d.type === "addConnection") as Array<{ connection: { fromNodeId: string; toNodeId: string } }>
        expect(conns.length).toBe(1)
        expect(ids).toContain(conns[0].connection.fromNodeId)
        expect(ids).toContain(conns[0].connection.toNodeId)

        // Painted layer content clones through the same action paste uses
        expect(dispatched.some(d => d.type === "clonePaintedTextures")).toBe(true)
    })

    test("duplicating one node of a pair drops the boundary-crossing connection", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs(duoGraph(), dispatched))
        const ids = ctx.duplicateNodes("main", ["b"])
        expect(ids?.length).toBe(1)
        expect(dispatched.filter(d => d.type === "addConnection").length).toBe(0)
    })

    test("no matching nodes -> null", () => {
        const ctx = createMCPContext(makeRefs(duoGraph(), []))
        expect(ctx.duplicateNodes("main", ["ghost"])).toBe(null)
    })
})

// setSelection

describe("MCP setSelection", () => {
    test("routes to the bridge", () => {
        let selected: string[] | null = null
        const bridge: Partial<GraphCommandBridge> = { setSelection: (ids: string[]) => { selected = ids } }
        const ctx = createMCPContext(makeRefs({ nodes: [jsNode("js1")], connections: [] }, [], bridge))
        expect(ctx.setSelection("main", ["js1"])).toBe(true)
        expect(selected).toEqual(["js1"])
    })

    test("fails without a bridge", () => {
        const ctx = createMCPContext(makeRefs({ nodes: [], connections: [] }, []))
        expect(ctx.setSelection("main", ["x"])).toBe(false)
    })
})

// Per-node resource + graph_action routing (through the JSON-RPC server)

describe("MCP per-node resource + new graph_action routing", () => {
    function serve(refs: MCPAppRefs) {
        const server = createMCPServer(createMCPContext(refs))
        server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
        return server
    }

    test("magerie://window/main/node/{id} returns the node snapshot", () => {
        const server = serve(makeRefs({ nodes: [jsNode("js1")], connections: [] }, []))
        const res = server.handleMessage({
            jsonrpc: "2.0", id: 2, method: "resources/read",
            params: { uri: "magerie://window/main/node/js1" },
        } as JSONRPCRequest) as JSONRPCResponse
        const contents = (res.result as { contents: Array<{ text: string }> }).contents
        const node = JSON.parse(contents[0].text) as { id: string; type: string }
        expect(node.id).toBe("js1")
        expect(node.type).toBe("javascript")
    })

    test("unknown node id returns an error payload", () => {
        const server = serve(makeRefs({ nodes: [], connections: [] }, []))
        const res = server.handleMessage({
            jsonrpc: "2.0", id: 2, method: "resources/read",
            params: { uri: "magerie://window/main/node/ghost" },
        } as JSONRPCRequest) as JSONRPCResponse
        const contents = (res.result as { contents: Array<{ text: string }> }).contents
        expect(JSON.parse(contents[0].text).error).toContain("ghost")
    })

    test("graph_action renameNode + setSelection route through the tool", () => {
        const dispatched: NodeGraphAction[] = []
        let selected: string[] | null = null
        const bridge: Partial<GraphCommandBridge> = { setSelection: (ids: string[]) => { selected = ids } }
        const server = serve(makeRefs({ nodes: [jsNode("js1")], connections: [] }, dispatched, bridge))
        const res = server.handleMessage({
            jsonrpc: "2.0", id: 3, method: "tools/call",
            params: {
                name: "graph_action",
                arguments: {
                    actions: [
                        { action: "renameNode", nodeId: "js1", label: "Hero" },
                        { action: "setSelection", nodeIds: ["js1"] },
                    ],
                },
            },
        } as JSONRPCRequest) as JSONRPCResponse
        const sc = (res.result as { structuredContent: { success: boolean } }).structuredContent
        expect(sc.success).toBe(true)
        expect(dispatched.some(d => d.type === "renameNode")).toBe(true)
        expect(selected).toEqual(["js1"])
    })

    test("magerie://docs/script-api serves the generated reference (directives + anim helpers)", () => {
        const server = serve(makeRefs({ nodes: [], connections: [] }, []))
        const res = server.handleMessage({
            jsonrpc: "2.0", id: 9, method: "resources/read",
            params: { uri: "magerie://docs/script-api" },
        } as JSONRPCRequest) as JSONRPCResponse
        const contents = (res.result as { contents: Array<{ text: string; mimeType: string }> }).contents
        expect(contents[0].mimeType).toBe("text/markdown")
        expect(contents[0].text.includes("@input")).toBe(true)
        expect(contents[0].text.includes("magerie.anim")).toBe(true)
        expect(contents[0].text.includes("@duration")).toBe(true)
    })

    test("graph_action duplicateNodes result carries the new ids", () => {
        const dispatched: NodeGraphAction[] = []
        const server = serve(makeRefs({
            nodes: [jsNode("js1")],
            connections: [],
        }, dispatched))
        const res = server.handleMessage({
            jsonrpc: "2.0", id: 4, method: "tools/call",
            params: { name: "graph_action", arguments: { actions: [{ action: "duplicateNodes", nodeIds: ["js1"] }] } },
        } as JSONRPCRequest) as JSONRPCResponse
        const sc = (res.result as { structuredContent: { results: Array<{ ids?: string[] }> } }).structuredContent
        expect(sc.results[0].ids?.length).toBe(1)
        expect(sc.results[0].ids?.[0]).not.toBe("js1")
    })
})
