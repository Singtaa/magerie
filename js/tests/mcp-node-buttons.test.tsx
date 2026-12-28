// Agent plan item 8: buttons the app already handles, opened to agents.
// The Frame's Render Video (vectorFrame renderButton) had an app handler
// (app/useGraphPipelineSync.ts nodeButtonPress) but no agentSurface, so the
// triggerButton gate refused it. Pins:
//   - the catalog advertises it, with its completion contract;
//   - the gate accepts a button's whole key only;
//   - awaitCompletion resolves on the param the handler writes when done.

import React, { useEffect, useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, scratchFolder, removeScratchFolder } from "./framework"
import { createMCPContext, isValidNodeButton } from "../src/mcp/createContext"
import { createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import { findAgentButton, getNodeRegistry } from "../src/nodes"
import { useLottieExport } from "../src/app"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/graph-model"
import type { MCPAppRefs } from "../src/mcp/types"

function makeRefs(graph: Graph, dispatched: NodeGraphAction[], onPress?: (nodeId: string, key: string) => void): MCPAppRefs {
    return {
        getGraph: () => graph,
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (a: NodeGraphAction) => {
            dispatched.push(a)
            if (a.type === "nodeButtonPress") onPress?.(a.nodeId, a.buttonKey)
        },
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
}

function frameNode(id: string): GraphNode {
    return {
        id, type: "vectorFrame", x: 0, y: 0, label: "Frame",
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        params: { width: 400, height: 300, lastBakeAt: 0 },
    } as unknown as GraphNode
}

describe("Agent plan 8: Frame Render Video is open to agents", () => {
    test("the catalog lists renderButton with a lastBakeAt completion contract", () => {
        const ctx = createMCPContext(makeRefs({ nodes: [], connections: [] }, []))
        const entry = ctx.searchNodes().find(e => e.type === "vectorFrame")
        const render = (entry?.buttons ?? []).find(b => b.key === "renderButton") as { completion?: { kind: string; paramKey?: string } } | undefined
        expect(render !== undefined).toBe(true)
        expect(render?.completion?.kind).toBe("param-change")
        expect(render?.completion?.paramKey).toBe("lastBakeAt")
    })

    test("the gate accepts renderButton and dispatches it", () => {
        expect(isValidNodeButton("vectorFrame", "renderButton")).toBe(true)
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs({ nodes: [frameNode("f1")], connections: [] }, dispatched))
        expect(ctx.triggerNodeButton("main", "f1", "renderButton")).toBe(true)
        const press = dispatched.find(a => a.type === "nodeButtonPress") as { nodeType: string; buttonKey: string } | undefined
        expect(press?.nodeType).toBe("vectorFrame")
        expect(press?.buttonKey).toBe("renderButton")
    })

    test("awaitCompletion resolves when the bake writes lastBakeAt", async () => {
        const graph: Graph = { nodes: [frameNode("f1")], connections: [] }
        const ctx = createMCPContext(makeRefs(graph, [], (nodeId, key) => {
            if (key !== "renderButton") return
            setTimeout(() => {
                const node = graph.nodes.find(n => n.id === nodeId)!
                node.params = { ...node.params, assetRef: "assets/frame", lastBakeAt: 4242 }
            }, 80)
        }))
        const r = await ctx.triggerNodeButtonAndWait("main", "f1", "renderButton", 5000)
        expect(r.triggered).toBe(true)
        expect(r.completed).toBe(true)
        expect(r.param?.key).toBe("lastBakeAt")
        expect(r.param?.value).toBe(4242)
    })
})

// 8b: Export Lottie with a path an agent can pass (no save dialog)

interface ParamWrite { nodeId?: string; paramKey?: string; value?: unknown }
interface LottieApi { press: (nodeId: string, args?: Record<string, unknown>) => void; writes: ParamWrite[] }

function LottieHarness({ graph, onReady }: { graph: Graph; onReady: (api: LottieApi) => void }) {
    const graphRef = useRef<Graph>(graph)
    const writes = useRef<ParamWrite[]>([])
    const dispatchGraphActionRef = useRef((a: ParamWrite) => { writes.current.push(a) })
    const { handleLottieExportFromNode } = useLottieExport({ graphRef, dispatchGraphActionRef: dispatchGraphActionRef as never })
    useEffect(() => {
        onReady({ press: handleLottieExportFromNode, writes: writes.current })
    }, [])
    return null
}

/** A Frame with one red triangle member. `stored` plants extra params, the
 *  way a document someone else made could. */
function framedGraph(stored: Record<string, unknown> = {}): Graph {
    const frame = frameNode("f1")
    frame.params = { ...frame.params, ...stored }
    return {
        nodes: [frame],
        connections: [],
        annotations: {
            paths: [{
                id: "p1",
                anchors: [
                    { x: 20, y: 20, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
                    { x: 120, y: 20, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
                    { x: 120, y: 120, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
                ],
                closed: true,
                style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
                frameId: "f1",
            }],
        },
    } as unknown as Graph
}

function mountLottie(graph: Graph): LottieApi {
    let api: LottieApi | null = null
    mountTestHarness(<LottieHarness graph={graph} onReady={a => { api = a }} />)
    flushAll()
    return api!
}

/** Replace the native save dialog for one test; returns how often it opened. */
function stubSaveDialog(): { opened: () => number; restore: () => void } {
    const dialog = magerie.dialog as unknown as { showSaveDialog: (...a: unknown[]) => void }
    const original = dialog.showSaveDialog
    let count = 0
    dialog.showSaveDialog = () => { count++ }
    return { opened: () => count, restore: () => { dialog.showSaveDialog = original } }
}

function lastResult(api: LottieApi): { path?: string; error?: string; at?: number } | undefined {
    const hits = api.writes.filter(w => w.paramKey === "lottieExportResult")
    return hits.length > 0 ? hits[hits.length - 1].value as { path?: string; error?: string; at?: number } : undefined
}

/** A scratch folder outside every denied root on every platform (on Windows
 *  %TEMP% sits under the denied AppData). */
function withScratchDir(body: (dir: string) => void) {
    const dir = scratchFolder("magerie-8b-test")
    magerie.fs.mkdir(dir, true)
    try { body(dir) } finally { removeScratchFolder(dir) }
}

describe("Agent plan 8b: Export Lottie takes its path on the press", () => {
    test("the catalog lists exportLottieButton (awaitable on lottieExportResult) and no stored path param", () => {
        const ctx = createMCPContext(makeRefs({ nodes: [], connections: [] }, []))
        const entry = ctx.searchNodes().find(e => e.type === "vectorFrame")
        const lottie = (entry?.buttons ?? []).find(b => b.key === "exportLottieButton") as { description: string; completion?: { kind: string; paramKey?: string } } | undefined
        expect(lottie?.completion?.kind).toBe("param-change")
        expect(lottie?.completion?.paramKey).toBe("lottieExportResult")
        expect(lottie?.description.includes("args")).toBe(true)
        expect(entry?.parameters.lottieExportPath).toBe(undefined)
        expect(isValidNodeButton("vectorFrame", "exportLottieButton")).toBe(true)
    })

    test("the MCP layer carries args on the press; a non-object args fails the shape check", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs({ nodes: [frameNode("f1")], connections: [] }, dispatched))
        expect(ctx.triggerNodeButton("main", "f1", "exportLottieButton", { path: "/Users/me/a.json" })).toBe(true)
        const press = dispatched.find(a => a.type === "nodeButtonPress") as { args?: { path?: string } } | undefined
        expect(press?.args?.path).toBe("/Users/me/a.json")

        const server = createMCPServer(createMCPContext(makeRefs({ nodes: [frameNode("f1")], connections: [] }, [])))
        server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
        const res = server.handleMessage({
            jsonrpc: "2.0", id: 2, method: "tools/call",
            params: { name: "graph_action", arguments: { actions: [{ action: "triggerButton", nodeId: "f1", buttonKey: "exportLottieButton", args: "/Users/me/a.json" }] } },
        } as JSONRPCRequest) as JSONRPCResponse
        const sc = (res.result as { structuredContent: { results: Array<{ success: boolean; error?: string }> } }).structuredContent
        expect(sc.results[0].success).toBe(false)
        expect(sc.results[0].error?.includes("args")).toBe(true)
    })

    test("an agent press with args.path writes the JSON there and reports it, no dialog", () => {
        const dialog = stubSaveDialog()
        try {
            withScratchDir(dir => {
                const out = magerie.fs.join(dir, "anim.json")
                const api = mountLottie(framedGraph())
                api.press("f1", { path: out })
                flushAll()
                expect(dialog.opened()).toBe(0)
                const read = magerie.fs.readFile(out)
                const anim = JSON.parse(read.ok ? read.value : "{}") as { layers?: unknown[] }
                expect((anim.layers ?? []).length > 0).toBe(true)
                const result = lastResult(api)
                expect(result?.path).toBe(out)
                expect(result?.error).toBe(undefined)
                expect(typeof result?.at).toBe("number")
                // Only the result is written: nothing path-like lands on the node.
                expect(api.writes.every(w => w.paramKey === "lottieExportResult")).toBe(true)
            })
        } finally {
            dialog.restore()
        }
    })

    test("refusals are reported and write nothing: no path, relative, wrong extension, a non-Lottie file", () => {
        const dialog = stubSaveDialog()
        try {
            withScratchDir(dir => {
                const config = magerie.fs.join(dir, "settings.json")
                magerie.fs.writeFile(config, JSON.stringify({ keep: "me" }))
                const cases: Array<Record<string, unknown>> = [
                    {},
                    { path: 42 },
                    { path: "relative/out.json" },
                    { path: magerie.fs.join(dir, "not-json.png") },
                    { path: config },
                ]
                for (const args of cases) {
                    const api = mountLottie(framedGraph())
                    api.press("f1", args)
                    flushAll()
                    const result = lastResult(api)
                    expect(typeof result?.error).toBe("string")
                    expect(result?.path).toBe(undefined)
                }
                expect(magerie.fs.exists(magerie.fs.join(dir, "not-json.png"))).toBe(false)
                const kept = magerie.fs.readFile(config)
                expect(kept.ok ? kept.value : "").toBe(JSON.stringify({ keep: "me" }))
            })
            expect(dialog.opened()).toBe(0)
        } finally {
            dialog.restore()
        }
    })

    test("a throw during an agent export is reported, not left half-done", () => {
        const fs = magerie.fs as unknown as { writeFile: (...a: unknown[]) => unknown }
        const original = fs.writeFile
        fs.writeFile = () => { throw new Error("disk on fire") }
        try {
            withScratchDir(dir => {
                const api = mountLottie(framedGraph())
                api.press("f1", { path: magerie.fs.join(dir, "anim.json") })
                flushAll()
                expect(lastResult(api)?.error).toBe("disk on fire")
            })
        } finally {
            fs.writeFile = original
        }
    })

    test("a person's press always gets the save dialog, even when the document carries a planted path", () => {
        const dialog = stubSaveDialog()
        try {
            withScratchDir(dir => {
                const planted = magerie.fs.join(dir, "planted.json")
                const api = mountLottie(framedGraph({ lottieExportPath: planted, lottieExportArgs: { path: planted } }))
                api.press("f1")
                flushAll()
                expect(dialog.opened()).toBe(1)
                expect(api.writes.length).toBe(0)
                expect(magerie.fs.exists(planted)).toBe(false)
            })
        } finally {
            dialog.restore()
        }
    })
})


describe("the agent button gate matches a button's whole key", () => {
    test("never a longer key, a prefix or a lookalike", () => {
        const def = getNodeRegistry().get("vectorFrame")!
        // Liveness: the whole key matches.
        expect(findAgentButton(def, "renderButton")?.key).toBe("renderButton")
        expect(findAgentButton(def, "renderButton:extra")).toBe(undefined)
        expect(findAgentButton(def, "render")).toBe(undefined)
        expect(isValidNodeButton("videoRender", "renderButton:x")).toBe(false)
    })

    test("the Timeline's Freeze is gone (#1060 P2d)", () => {
        // Liveness: the gate accepts a declared button.
        expect(isValidNodeButton("vectorFrame", "renderButton")).toBe(true)
        expect(isValidNodeButton("videoTimeline", "freezeClip:c1")).toBe(false)
    })
})
