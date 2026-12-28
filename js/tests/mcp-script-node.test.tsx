// MCP script-node loop (P1 of the full-board MCP work).
// Pins the agent-facing edit-run-inspect loop on code-source nodes:
//   - a `code` write via setNodeParams / addNode auto-dispatches the same
//     syncManifest button press the in-app editor pings (CodeNode.tsx), so
//     directive ports rebuild and compile errors land in params._error;
//   - the graph_action tool surfaces that post-sync state as `codeSync`;
//   - read_output renders renderer2d recipes offscreen (via the extracted
//     renderRenderableToTexture primitive) and summarizes video descriptors;
//   - portId-less read_output resolves the node's FIRST output port (script
//     nodes have no "out-image").
// The GPU half runs the REAL JavaScript executor + createMCPPipelineRefs
// wiring end-to-end: real render, real JPEG thumbnail, texture balance.

import { describe, describeIf, test, expect, readTexture } from "./framework"
import { createMockContext, runJavaScriptNode } from "./test-helpers"
import { createMCPContext, isCodeSourceNode } from "../src/mcp/createContext"
import { createMCPServer, createMCPPipelineRefs } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, OutputSnapshot } from "../src/mcp"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/graph-model"
import { createGPUContext, isGPUAvailable, getGPUTextureCount } from "../src/pipeline"
import type { ExecutionContext, NativePipelineEngine, Renderable } from "../src/pipeline"
import { renderRenderableToTexture, clearJavaScriptArm } from "../src/nodes"
import type { MCPAppRefs } from "../src/mcp/types"

// Helpers

/** Narrow getNodeOutput's union: every path here is synchronous (only video
 *  frame captures return a Promise - covered in mcp-transport-control). */
function syncOut(out: OutputSnapshot | null | Promise<OutputSnapshot | null>): OutputSnapshot | null {
    return out instanceof Promise ? null : out
}

function jsNode(id: string, params: Record<string, unknown> = {}): GraphNode {
    return {
        id,
        type: "javascript",
        x: 0,
        y: 0,
        label: "JavaScript",
        inputs: [],
        outputs: [{ id: `${id}-out-out`, name: "out", type: "renderer2d" }],
        params,
    } as unknown as GraphNode
}

interface RefOverrides {
    output?: unknown
    onGetOutput?: (nodeId: string, portId?: string) => void
    renderRecipe?: MCPAppRefs["pipeline"]["renderRecipe"]
    releaseTexture?: (textureId: string) => void
    encodeThumbnail?: MCPAppRefs["pipeline"]["encodeThumbnail"]
    dispatchAction?: (a: NodeGraphAction) => void
}

function makeRefs(graph: Graph, dispatched: NodeGraphAction[], opts: RefOverrides = {}): MCPAppRefs {
    return {
        getGraph: () => graph,
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: opts.dispatchAction ?? ((a) => dispatched.push(a)),
        getBridge: () => null,
        pipeline: {
            getNodeOutput: (nodeId, portId) => {
                opts.onGetOutput?.(nodeId, portId)
                return opts.output ?? null
            },
            execute: () => {},
            renderRecipe: opts.renderRecipe,
            releaseTexture: opts.releaseTexture,
            encodeThumbnail: opts.encodeThumbnail,
        },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
}

// Code-write auto-sync (dispatch stream)

describe("MCP script node — code write auto-sync", () => {
    test("isCodeSourceNode covers javascript/plot/sl only", () => {
        expect(isCodeSourceNode("javascript")).toBe(true)
        expect(isCodeSourceNode("plot")).toBe(true)
        expect(isCodeSourceNode("sl")).toBe(true)
        expect(isCodeSourceNode("glsl")).toBe(false)
        expect(isCodeSourceNode("noise")).toBe(false)
    })

    test("setNodeParams with code on a javascript node dispatches syncManifest after the param change", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs({ nodes: [jsNode("js1")], connections: [] }, dispatched))
        ctx.applyGraphVerb("main", { action: "setParams", nodeId: "js1", params: { code: "// @output renderer2d out\n" } })
        expect(dispatched.map(a => a.type)).toEqual(["paramChange", "nodeButtonPress"])
        const press = dispatched[1] as { nodeType: string; buttonKey: string; nodeId: string }
        expect(press.buttonKey).toBe("syncManifest")
        expect(press.nodeType).toBe("javascript")
        expect(press.nodeId).toBe("js1")
    })

    test("non-code params on a javascript node do not sync", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs({ nodes: [jsNode("js1")], connections: [] }, dispatched))
        ctx.applyGraphVerb("main", { action: "setParams", nodeId: "js1", params: { label: "x" } })
        expect(dispatched.map(a => a.type)).toEqual(["paramChange"])
    })

    test("code param on a non-code node does not sync", () => {
        const dispatched: NodeGraphAction[] = []
        const noise = { ...jsNode("n1"), type: "noise" } as GraphNode
        const ctx = createMCPContext(makeRefs({ nodes: [noise], connections: [] }, dispatched))
        ctx.applyGraphVerb("main", { action: "setParams", nodeId: "n1", params: { code: "whatever" } })
        expect(dispatched.map(a => a.type)).toEqual(["paramChange"])
    })

    test("addNode javascript builds directive output ports at creation (factory path)", () => {
        // Regression: the old hand-rolled construction copied def.ports
        // verbatim, so directive-driven nodes were born with NO outputs.
        const graph: Graph = { nodes: [], connections: [] }
        const dispatched: NodeGraphAction[] = []
        const refs = makeRefs(graph, dispatched, {
            dispatchAction: (a) => {
                dispatched.push(a)
                if (a.type === "addNode") graph.nodes.push((a as unknown as { node: GraphNode }).node)
            },
        })
        const ctx = createMCPContext(refs)
        const id = ctx.applyGraphVerb("main", { action: "addNode", type: "javascript", position: { x: 0, y: 0 } }).id ?? null
        expect(id).not.toBe(null)
        const snap = ctx.getNodeSnapshot("main", id!)
        expect(snap?.outputs.map(p => p.id)).toEqual([`${id}-out-out`])
        expect(snap?.outputs[0].type).toBe("renderer2d")
    })

    test("addNode javascript with code param syncs; without code it does not", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs({ nodes: [], connections: [] }, dispatched))

        const withCode = ctx.applyGraphVerb("main", { action: "addNode", type: "javascript", position: { x: 0, y: 0 }, params: { code: "// @output renderer2d out\n" } }).id ?? null
        expect(withCode).not.toBe(null)
        expect(dispatched.map(a => a.type)).toEqual(["addNode", "nodeButtonPress"])
        expect((dispatched[1] as { buttonKey: string }).buttonKey).toBe("syncManifest")

        dispatched.length = 0
        const withoutCode = ctx.applyGraphVerb("main", { action: "addNode", type: "javascript", position: { x: 0, y: 0 } }).id ?? null
        expect(withoutCode).not.toBe(null)
        expect(dispatched.map(a => a.type)).toEqual(["addNode"])
    })
})

// graph_action codeSync surfacing (through the JSON-RPC server)

/** Refs whose dispatchAction emulates the app's sync handler: paramChange
 *  applies to the graph; a syncManifest press stamps _error + rebuilt ports
 *  (what useGraphPipelineSync -> syncCodeNodeManifest does, minus parsing). */
function makeSyncingRefs(graph: Graph, syncError: string): MCPAppRefs {
    return makeRefs(graph, [], {
        dispatchAction: (a) => {
            if (a.type === "paramChange") {
                const node = graph.nodes.find(n => n.id === a.nodeId)
                if (node) node.params = { ...node.params, [a.paramKey]: a.value }
            }
            if (a.type === "nodeButtonPress" && (a as { buttonKey?: string }).buttonKey === "syncManifest") {
                const node = graph.nodes.find(n => n.id === (a as { nodeId: string }).nodeId)
                if (node) {
                    node.params = { ...node.params, _error: syncError }
                    node.outputs = [{ id: `${node.id}-out-out`, name: "out", type: "renderer2d" }]
                }
            }
        },
    })
}

function callTool(refs: MCPAppRefs, name: string, args: Record<string, unknown>): Record<string, unknown> {
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const res = server.handleMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args },
    } as JSONRPCRequest) as JSONRPCResponse
    return res.result as Record<string, unknown>
}

describe("MCP graph_action — codeSync in results", () => {
    test("setParams with failing code reports codeSync.error and the rebuilt ports", () => {
        const graph: Graph = { nodes: [jsNode("js1", { code: "old" })], connections: [] }
        const result = callTool(makeSyncingRefs(graph, "Line 2: Unknown directive"), "graph_action", {
            actions: [{ action: "setParams", nodeId: "js1", params: { code: "bad code" } }],
        })
        const rows = (result.structuredContent as { results: Array<Record<string, unknown>> }).results
        const codeSync = rows[0].codeSync as { error: string | null; outputs: Array<{ id: string }> }
        expect(rows[0].success).toBe(true)
        expect(codeSync.error).toBe("Line 2: Unknown directive")
        expect(codeSync.outputs.map(p => p.id)).toEqual(["js1-out-out"])
    })

    test("setParams with clean code reports codeSync.error null", () => {
        const graph: Graph = { nodes: [jsNode("js1", { code: "old" })], connections: [] }
        const result = callTool(makeSyncingRefs(graph, ""), "graph_action", {
            actions: [{ action: "setParams", nodeId: "js1", params: { code: "good code" } }],
        })
        const rows = (result.structuredContent as { results: Array<Record<string, unknown>> }).results
        const codeSync = rows[0].codeSync as { error: string | null }
        expect(codeSync.error).toBe(null)
    })

    test("setParams without code carries no codeSync", () => {
        const graph: Graph = { nodes: [jsNode("js1", { code: "old" })], connections: [] }
        const result = callTool(makeSyncingRefs(graph, ""), "graph_action", {
            actions: [{ action: "setParams", nodeId: "js1", params: { foo: 1 } }],
        })
        const rows = (result.structuredContent as { results: Array<Record<string, unknown>> }).results
        expect(rows[0].codeSync).toBe(undefined)
    })
})

// addConnection — tolerant port-id forms

describe("MCP addConnection — tolerant port-id forms", () => {
    function wireGraph(): Graph {
        return {
            nodes: [
                { id: "a", type: "noise", x: 0, y: 0, label: "", inputs: [], outputs: [{ id: "a-out-image", name: "Image", type: "image" }], params: {} },
                { id: "b", type: "blur", x: 0, y: 0, label: "", inputs: [{ id: "b-in-image", name: "Image", type: "image" }], outputs: [], params: {} },
            ] as unknown as GraphNode[],
            connections: [],
        }
    }

    test("catalog short ids resolve to the node's prefixed graph ids", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs(wireGraph(), dispatched))
        const connId = ctx.applyGraphVerb("main", { action: "addConnection", fromNode: "a", fromPort: "out-image", toNode: "b", toPort: "in-image" }).id ?? null
        expect(connId).not.toBe(null)
        const added = dispatched.find(a => a.type === "addConnection") as unknown as { connection: { fromPortId: string; toPortId: string } }
        expect(added.connection.fromPortId).toBe("a-out-image")
        expect(added.connection.toPortId).toBe("b-in-image")
    })

    test("exact graph ids still connect", () => {
        const ctx = createMCPContext(makeRefs(wireGraph(), []))
        expect(ctx.applyGraphVerb("main", { action: "addConnection", fromNode: "a", fromPort: "a-out-image", toNode: "b", toPort: "b-in-image" }).id ?? null).not.toBe(null)
    })

    test("unknown port ids still fail", () => {
        const ctx = createMCPContext(makeRefs(wireGraph(), []))
        expect(ctx.applyGraphVerb("main", { action: "addConnection", fromNode: "a", fromPort: "out-ghost", toNode: "b", toPort: "in-image" }).id ?? null).toBe(null)
    })
})

// getNodeSnapshot + portId resolution

describe("MCP getNodeSnapshot", () => {
    test("returns the node snapshot by id, null for unknown", () => {
        const ctx = createMCPContext(makeRefs({ nodes: [jsNode("js1", { code: "c" })], connections: [] }, []))
        const snap = ctx.getNodeSnapshot("main", "js1")
        expect(snap?.type).toBe("javascript")
        expect((snap?.params as { code?: string }).code).toBe("c")
        expect(ctx.getNodeSnapshot("main", "ghost")).toBe(null)
    })
})

describe("MCP read_output — first-output-port resolution", () => {
    test("omitted portId resolves to the node's first output port", () => {
        let seenPort: string | undefined
        const refs = makeRefs({ nodes: [jsNode("js1")], connections: [] }, [], {
            output: { type: "text", value: "hi" },
            onGetOutput: (_n, p) => { seenPort = p },
        })
        const out = syncOut(createMCPContext(refs).getNodeOutput("main", "js1"))
        expect(seenPort).toBe("js1-out-out")
        expect(out?.portId).toBe("js1-out-out")
    })

    test("explicit portId passes through unchanged", () => {
        let seenPort: string | undefined
        const refs = makeRefs({ nodes: [jsNode("js1")], connections: [] }, [], {
            output: { type: "text", value: "hi" },
            onGetOutput: (_n, p) => { seenPort = p },
        })
        syncOut(createMCPContext(refs).getNodeOutput("main", "js1", "custom-port"))
        expect(seenPort).toBe("custom-port")
    })
})

// read_output — renderer2d + video snapshots (mocked pipeline)

describe("MCP read_output — renderer2d recipes", () => {
    const recipeOutput = {
        type: "renderer2d",
        renderable: { kind: "canvas2d", paint: () => {} },
        metadata: { suggestedResolution: { width: 64, height: 64 } },
    }

    test("renders the recipe at the requested time, thumbnails it, and releases the texture", () => {
        let renderedAt: number | undefined
        let released: string | undefined
        const refs = makeRefs({ nodes: [jsNode("js1")], connections: [] }, [], {
            output: recipeOutput,
            renderRecipe: (_r, _m, time) => { renderedAt = time; return { textureId: "tex-r", width: 128, height: 128 } },
            releaseTexture: (id) => { released = id },
            encodeThumbnail: () => ({ base64: "THUMB", mime: "image/jpeg" }),
        })
        const out = syncOut(createMCPContext(refs).getNodeOutput("main", "js1", undefined, 256, 1.5))
        expect(out?.type).toBe("renderer2d")
        expect(out?.image?.width).toBe(128)
        expect(out?.image?.height).toBe(128)
        expect(out?.image?.thumbnail).toBe("THUMB")
        expect(out?.image?.thumbnailMime).toBe("image/jpeg")
        expect(renderedAt).toBe(1.5)
        expect(released).toBe("tex-r")
    })

    test("thumbnailSize 0 renders dims but skips the thumbnail", () => {
        let encoded = false
        const refs = makeRefs({ nodes: [jsNode("js1")], connections: [] }, [], {
            output: recipeOutput,
            renderRecipe: () => ({ textureId: "tex-r", width: 128, height: 128 }),
            releaseTexture: () => {},
            encodeThumbnail: () => { encoded = true; return { base64: "T", mime: "image/jpeg" } },
        })
        const out = syncOut(createMCPContext(refs).getNodeOutput("main", "js1", undefined, 0))
        expect(out?.image?.width).toBe(128)
        expect(out?.image?.thumbnail).toBe(undefined)
        expect(encoded).toBe(false)
    })

    test("missing renderRecipe ref degrades to the bare type", () => {
        const refs = makeRefs({ nodes: [jsNode("js1")], connections: [] }, [], { output: recipeOutput })
        const out = syncOut(createMCPContext(refs).getNodeOutput("main", "js1"))
        expect(out?.type).toBe("renderer2d")
        expect(out?.image).toBe(undefined)
    })
})

describe("MCP read_output — video descriptor summary", () => {
    test("summarizes size, fps, duration, tracks, clips, and audio", () => {
        const refs = makeRefs({ nodes: [jsNode("v1")], connections: [] }, [], {
            output: {
                type: "video",
                descriptor: {
                    width: 1920, height: 1080, fps: 30, duration: 4.5,
                    tracks: [
                        { clips: [{}, {}] },
                        { kind: "audio", clips: [{}] },
                    ],
                },
            },
        })
        const out = syncOut(createMCPContext(refs).getNodeOutput("main", "v1"))
        expect(out?.type).toBe("video")
        expect(out?.video).toEqual({
            width: 1920, height: 1080, fps: 30, duration: 4.5,
            trackCount: 2, clipCount: 3, hasAudio: true,
        })
    })

    test("descriptor without tracks summarizes to zero counts", () => {
        const refs = makeRefs({ nodes: [jsNode("v1")], connections: [] }, [], {
            output: { type: "video", descriptor: { width: 640, height: 480, fps: 24, duration: 1 } },
        })
        const out = syncOut(createMCPContext(refs).getNodeOutput("main", "v1"))
        expect(out?.video?.trackCount).toBe(0)
        expect(out?.video?.clipCount).toBe(0)
        expect(out?.video?.hasAudio).toBe(false)
    })
})

// GPU: real render primitive + full loop through the real JS executor

function makeExecContext(gpu: NonNullable<ReturnType<typeof createGPUContext>>, nodeId: string): ExecutionContext {
    return createMockContext({ nodeId, gpu })
}

describeIf(isGPUAvailable(), "MCP renderer2d readback (GPU)", () => {
    test("renderRenderableToTexture renders a canvas2d recipe at declared resolution x retina ratio", () => {
        const gpu = createGPUContext()!
        const before = getGPUTextureCount()
        const renderable = {
            kind: "canvas2d",
            paint: ((ctx: { fillStyle: string; fillRect: (x: number, y: number, w: number, h: number) => void }) => {
                ctx.fillStyle = "#ff0000"
                ctx.fillRect(0, 0, 64, 64)
            }) as unknown as Renderable["paint"],
        } as Renderable
        const rendered = renderRenderableToTexture(renderable, { suggestedResolution: { width: 64, height: 64 } }, gpu, 0)
        expect(rendered).not.toBe(null)
        // canvas2d recipes render with pixelRatio 2 (retina backing)
        expect(rendered!.width).toBe(128)
        expect(rendered!.height).toBe(128)
        const readback = readTexture(rendered!.textureId)
        const px = readback!.at(64, 64)
        expect(px.r).toBeGreaterThan(200)
        expect(px.g).toBe(0)
        expect(px.b).toBe(0)
        gpu.releaseTexture(rendered!.textureId)
        expect(getGPUTextureCount()).toBe(before)
    })

    test("full loop: real JS executor output -> createMCPPipelineRefs -> read_output visual", async () => {
        const gpu = createGPUContext()!
        const nodeId = "js-mcp-e2e"
        const before = getGPUTextureCount()

        // Real executor run (manual model: _runNonce > 0 arms it).
        const code = '// @output renderer2d out 32x32\nout.draw((ctx) => { ctx.fillStyle = "#00ff00"; ctx.fillRect(0, 0, out.width, out.height) })\n'
        const params = {
            code,
            outputManifest: [{ name: "out", type: "renderer2d" }],
            _runNonce: 1,
        }
        const outputs = await runJavaScriptNode(params as never, makeExecContext(gpu, nodeId))
        const port = outputs.find(o => o.portId === "out-out")
        expect(port?.output?.type).toBe("renderer2d")

        // Real MCP wiring: pipelineRefs' renderRecipe + encodeThumbnail.
        const engineStub = {
            getState: () => ({ nodeStates: new Map(), executingNodes: new Set(), errors: new Map(), status: "idle" }),
            on: () => () => {},
            getRetryingNodes: () => [],
            setBlockingAssetLoads: () => {},
        } as unknown as NativePipelineEngine
        const pipelineRefs = createMCPPipelineRefs(
            engineStub,
            (id, portId) => (id === nodeId && portId === `${nodeId}-out-out`) ? port!.output : null,
            () => {},
        )
        const refs = makeRefs({ nodes: [jsNode(nodeId)], connections: [] }, [])
        refs.pipeline = pipelineRefs

        const snap = syncOut(createMCPContext(refs).getNodeOutput("main", nodeId, undefined, 64, 0))
        expect(snap?.type).toBe("renderer2d")
        // 32x32 declared, canvas2d retina backing -> 64x64
        expect(snap?.image?.width).toBe(64)
        expect(snap?.image?.height).toBe(64)
        expect(snap?.image?.thumbnailMime).toBe("image/jpeg")
        expect((snap?.image?.thumbnail ?? "").length).toBeGreaterThan(0)

        // The render target must not leak (released after thumbnailing).
        clearJavaScriptArm(nodeId)
        expect(getGPUTextureCount()).toBe(before)
    })

    test("setup throw surfaces as runtimeError on the node snapshot and the awaited run", async () => {
        const gpu = createGPUContext()!
        const nodeId = "js-rt-error"
        const params = {
            code: '//@output renderer2d out 32x32\nthrow new Error("boom-setup")',
            outputManifest: [{ name: "out", type: "renderer2d" }],
            _runNonce: 1,
        }
        await runJavaScriptNode(params as never, makeExecContext(gpu, nodeId))

        const graph = { nodes: [jsNode(nodeId)], connections: [] }
        const refs = makeRefs(graph, [], { output: null })
        const ctx = createMCPContext(refs)
        // Snapshot carries the live runtime error
        const snap = ctx.getNodeSnapshot("main", nodeId)
        expect(snap?.runtimeError).toBe("boom-setup")
        // An awaited run reports it in the same round-trip (no-contract path
        // exercised here; the pipeline-idle path decorates identically)
        const r = await ctx.triggerNodeButtonAndWait("main", nodeId, "syncManifest", 1000)
        expect(r.runtimeError).toBe("boom-setup")
        clearJavaScriptArm(nodeId)
    })

    test("draw-recipe throw surfaces as error on a failed read_output render", async () => {
        const gpu = createGPUContext()!
        const nodeId = "js-draw-error"
        const params = {
            code: '//@output renderer2d out 32x32\nout.draw(() => { throw new Error("boom-draw") })',
            outputManifest: [{ name: "out", type: "renderer2d" }],
            _runNonce: 1,
        }
        const outputs = await runJavaScriptNode(params as never, makeExecContext(gpu, nodeId))
        const port = outputs.find(o => o.portId === "out-out")
        expect(port?.output?.type).toBe("renderer2d")

        const engineStub = {
            getState: () => ({ nodeStates: new Map(), executingNodes: new Set(), errors: new Map(), status: "idle" }),
            on: () => () => {},
            getRetryingNodes: () => [],
            setBlockingAssetLoads: () => {},
        } as unknown as NativePipelineEngine
        const pipelineRefs = createMCPPipelineRefs(
            engineStub,
            (id, portId) => (id === nodeId && portId === `${nodeId}-out-out`) ? port!.output : null,
            () => {},
        )
        const refs = makeRefs({ nodes: [jsNode(nodeId)], connections: [] }, [])
        refs.pipeline = pipelineRefs
        const snap = syncOut(createMCPContext(refs).getNodeOutput("main", nodeId, undefined, 0, 0))
        expect(snap?.type).toBe("renderer2d")
        expect(snap?.error).toBe("boom-draw")
        expect(snap?.image).toBe(undefined)
        clearJavaScriptArm(nodeId)
    })
})
