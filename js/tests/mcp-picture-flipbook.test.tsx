// A picture of a Flipbook with no port asked (cold run r1, 3 Dec 2026): an
// agent drew four frames on a Flipbook, then `magerie picture <flipbook>`
// failed with exit 22, because a Flipbook's first port is its video, a
// pending one with no picture until rendered. With no port asked, the
// picture is its drawn frames (the contact sheet on out-frames), and the
// facts name the port pictured. A port asked, a rendered video, or another
// node keeps the old answer.

import { describe, test, expect } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs } from "../src/mcp"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/graph-model"

function rpc(videoRendered: boolean): (name: string, args: Record<string, unknown>) => { isError: boolean; text: string; hasImage: boolean } {
    const graph: Graph = {
        nodes: [
            createGraphNode({ type: "flipbook", x: 0, y: 0, id: "fb-1", label: "Bouncing Ball" }),
            createGraphNode({ type: "image", x: 400, y: 0, id: "img-1", label: "Sketch" }),
        ],
        connections: [],
    }
    const image = (textureId: string) => ({ type: "image", handle: { width: 64, height: 32, textureId } })
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Board",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: {
            getNodeOutput: (nodeId: string, asked?: string) => {
                if (nodeId !== "fb-1") return null
                // A graph node's port ids carry its id: "fb-1-out-video".
                const portId = asked?.replace(/^fb-1-/, "")
                if (portId === "out-frames") return image("sheet")
                // Unrendered with frames drawn: a pending video, which has no picture.
                if (portId === undefined || portId === "out-video") return videoRendered ? image("video") : { type: "video", descriptor: { width: 64, height: 32, fps: 12, duration: 0, tracks: [] } }
                return null
            },
            execute: () => {},
            exportTexture: () => false,
            encodeThumbnail: (textureId: string) => ({ base64: `png-of-${textureId}`, mime: "image/png" }),
        },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    return (name, args) => {
        const r = (server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest) as JSONRPCResponse).result as
            { isError?: boolean; content: Array<{ type: string; text?: string; data?: string }> }
        return {
            isError: r.isError === true,
            text: r.content.find(c => c.type === "text")?.text ?? "",
            hasImage: r.content.some(c => c.type === "image"),
        }
    }
}

describe("picture of a Flipbook with no port asked (cold run r1)", () => {
    test("an unrendered Flipbook pictures its drawn frames, by id or label, and says which port", () => {
        const call = rpc(false)
        for (const nodeId of ["fb-1", "Bouncing Ball"]) {
            const r = call("picture", { nodeId })
            expect(r.isError).toBe(false)
            expect(r.hasImage).toBe(true)
            expect(JSON.parse(r.text).portId).toBe("out-frames")
        }
    })

    test("a port asked keeps it: an empty video is refused as before", () => {
        const r = rpc(false)("picture", { nodeId: "fb-1", portId: "out-video" })
        expect(r.isError).toBe(true)
        expect(r.hasImage).toBe(false)
    })

    test("a rendered video stays the picture", () => {
        const r = rpc(true)("picture", { nodeId: "fb-1" })
        expect(r.isError).toBe(false)
        expect(String(JSON.parse(r.text).portId).endsWith("out-video")).toBe(true)
    })

    test("another node with no output is still told it has none", () => {
        const r = rpc(false)("picture", { nodeId: "img-1" })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("has no output yet")
    })
})
