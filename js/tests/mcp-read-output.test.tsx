// MCP read_output thumbnail + vector outputs, and pipeline-state wiring.
// Verifies createMCPContext now populates the advertised base64 thumbnail,
// reads vector2/3/4 outputs (previously dropped), backs getPipelineState with
// the live engine state, and forwards engine changes as pipelineChanged.

import { describe, test, expect } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, OutputSnapshot } from "../src/mcp"
import type { PipelineState } from "../src/pipeline"
import type { MCPAppRefs } from "../src/mcp/types"

/** Narrow getNodeOutput's union: every path here is synchronous (only video
 *  frame captures return a Promise — covered in mcp-transport-control). */
function sync(out: OutputSnapshot | null | Promise<OutputSnapshot | null>): OutputSnapshot | null {
    return out instanceof Promise ? null : out
}

function makeRefs(opts: {
    output?: unknown
    encodeThumbnail?: (textureId: string, w: number, h: number, max: number) => { base64: string; mime: string } | undefined
    getState?: () => PipelineState
    getWaiting?: () => Map<string, string[]>
    onStateChange?: (cb: () => void) => () => void
}): MCPAppRefs {
    return {
        getGraph: () => ({ nodes: [], connections: [] }),
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: {
            getNodeOutput: () => opts.output ?? null,
            execute: () => {},
            encodeThumbnail: opts.encodeThumbnail,
            getState: opts.getState,
            getWaiting: opts.getWaiting,
            onStateChange: opts.onStateChange,
        },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
}

function imageOutput(textureId: string, w = 512, h = 256) {
    return { type: "image", handle: { textureId, width: w, height: h, isGPU: true } }
}

describe("MCP read_output — image thumbnail", () => {
    test("populates a base64 thumbnail (with mime) for an image output", () => {
        let seen: { w: number; h: number; max: number } | null = null
        const ctx = createMCPContext(makeRefs({
            output: imageOutput("tex-1", 512, 256),
            encodeThumbnail: (_id, w, h, max) => { seen = { w, h, max }; return { base64: "BASE64JPG", mime: "image/jpeg" } },
        }))
        const out = sync(ctx.getNodeOutput("main", "node-1", undefined, 128))
        expect(out?.image?.width).toBe(512)
        expect(out?.image?.thumbnail).toBe("BASE64JPG")
        expect(out?.image?.thumbnailMime).toBe("image/jpeg")
        expect(seen).not.toBe(null)
        expect(seen!.max).toBe(128)
    })

    test("skips the thumbnail when thumbnailSize is 0", () => {
        let called = false
        const ctx = createMCPContext(makeRefs({
            output: imageOutput("tex-1"),
            encodeThumbnail: () => { called = true; return { base64: "x", mime: "image/jpeg" } },
        }))
        const out = sync(ctx.getNodeOutput("main", "node-1", undefined, 0))
        expect(out?.image?.thumbnail).toBe(undefined)
        expect(called).toBe(false)
    })

    test("omits the thumbnail field when the encoder yields undefined", () => {
        const ctx = createMCPContext(makeRefs({
            output: imageOutput("tex-1"),
            encodeThumbnail: () => undefined,
        }))
        const out = sync(ctx.getNodeOutput("main", "node-1", undefined, 256))
        expect(out?.image?.thumbnail).toBe(undefined)
    })

    test("read_output tool emits an image content block (jpeg mime) when a thumbnail exists", () => {
        const ctx = createMCPContext(makeRefs({
            output: imageOutput("tex-1"),
            encodeThumbnail: () => ({ base64: "BASE64JPG", mime: "image/jpeg" }),
        }))
        const server = createMCPServer(ctx)
        const init: JSONRPCRequest = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} }
        server.handleMessage(init)
        const call: JSONRPCRequest = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "read_output", arguments: { nodeId: "node-1" } } }
        const res = server.handleMessage(call) as JSONRPCResponse
        const result = res.result as { content: Array<{ type: string; data?: string; mimeType?: string }> }
        const image = result.content.find(c => c.type === "image")
        expect(image?.data).toBe("BASE64JPG")
        expect(image?.mimeType).toBe("image/jpeg")
    })
})

describe("MCP read_output — vector outputs", () => {
    test("reads vector2", () => {
        const ctx = createMCPContext(makeRefs({ output: { type: "vector2", x: 1, y: 2 } }))
        const out = sync(ctx.getNodeOutput("main", "n", undefined, 0))
        expect(out?.vector).toEqual({ x: 1, y: 2 })
    })
    test("reads vector3", () => {
        const ctx = createMCPContext(makeRefs({ output: { type: "vector3", x: 1, y: 2, z: 3 } }))
        const out = sync(ctx.getNodeOutput("main", "n", undefined, 0))
        expect(out?.vector).toEqual({ x: 1, y: 2, z: 3 })
    })
    test("reads vector4", () => {
        const ctx = createMCPContext(makeRefs({ output: { type: "vector4", x: 1, y: 2, z: 3, w: 4 } }))
        const out = sync(ctx.getNodeOutput("main", "n", undefined, 0))
        expect(out?.vector).toEqual({ x: 1, y: 2, z: 3, w: 4 })
    })
})

describe("MCP getPipelineState", () => {
    test("converts the live engine PipelineState (Maps) into a snapshot (Records)", () => {
        const state: PipelineState = {
            nodeStates: new Map([["a", "clean"], ["b", "executing"], ["c", "error"]]),
            executingNodes: new Set(["b"]),
            errors: new Map([["c", "boom"]]),
            status: "executing",
        }
        const ctx = createMCPContext(makeRefs({ getState: () => state }))
        const snap = ctx.getPipelineState("main")
        expect(snap?.status).toBe("executing")
        expect(snap?.nodeStates).toEqual({ a: "clean", b: "executing", c: "error" })
        expect(snap?.errors).toEqual({ c: "boom" })
    })

    test("falls back to an idle stub when no engine state ref is supplied", () => {
        const ctx = createMCPContext(makeRefs({}))
        const snap = ctx.getPipelineState("main")
        expect(snap?.status).toBe("idle")
        expect(snap?.nodeStates).toEqual({})
        expect(snap?.waiting).toEqual({})
    })

    test("says which inputs a node that gave nothing waits for, beside the errors (#1402)", () => {
        const state: PipelineState = {
            nodeStates: new Map([["inv", "clean"], ["mix", "clean"]]),
            executingNodes: new Set(),
            errors: new Map(),
            status: "idle",
        }
        const ctx = createMCPContext(makeRefs({
            getState: () => state,
            getWaiting: () => new Map([["inv", ["in-image"]], ["mix", ["in-a", "in-b"]]]),
        }))
        const snap = ctx.getPipelineState("main")
        expect(snap?.waiting).toEqual({ inv: ["in-image"], mix: ["in-a", "in-b"] })
        // A quiet note: not an error.
        expect(snap?.errors).toEqual({})
        expect(snap?.status).toBe("idle")
    })
})

describe("MCP pipelineChanged forwarding", () => {
    test("fires pipelineChanged when the engine reports a state change", () => {
        let fire: (() => void) | null = null
        const ctx = createMCPContext(makeRefs({
            onStateChange: (cb) => { fire = cb; return () => { fire = null } },
        }))
        let changedWindow: string | null = null
        ctx.on("pipelineChanged", (windowId) => { changedWindow = windowId })
        expect(fire).not.toBe(null)
        fire!()
        expect(changedWindow).toBe("main")
    })
})
