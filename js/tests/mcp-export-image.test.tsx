// MCP export_image — verifies createMCPContext.exportNodeOutput is wired to the
// GPU exportTexture binding and that the export_image tool surfaces failures as
// isError instead of a silent { success: false } envelope.

import { describe, test, expect, scratchFolder } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp/types"
import { createGraphNode } from "../src/node-graph"

interface ExportCall { textureId: string; filePath: string; format: string; quality: number }

function makeRefs(opts: {
    output?: unknown
    exportTexture?: () => boolean
    calls?: ExportCall[]
}): MCPAppRefs {
    return {
        // The node every test exports: export_image refuses a name no node has.
        getGraph: () => ({ nodes: [createGraphNode({ type: "image", x: 0, y: 0, id: "n1" })], connections: [] }),
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: {
            getNodeOutput: () => opts.output ?? null,
            execute: () => {},
            exportTexture: opts.exportTexture
                ? (textureId, filePath, format, quality) => {
                      opts.calls?.push({ textureId, filePath, format, quality })
                      return opts.exportTexture!()
                  }
                : undefined,
        },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
}

function imageOutput(textureId: string) {
    return { type: "image", handle: { textureId, width: 64, height: 64, isGPU: true } }
}

describe("MCP exportNodeOutput", () => {
    test("exports a GPU image output via exportTexture", () => {
        const calls: ExportCall[] = []
        const ctx = createMCPContext(makeRefs({
            output: imageOutput("tex-1"),
            exportTexture: () => true,
            calls,
        }))
        const res = ctx.exportNodeOutput("main", "node-1", "/tmp/out.png", "png", 90)
        expect(res.success).toBe(true)
        expect(calls.length).toBe(1)
        expect(calls[0].textureId).toBe("tex-1")
        expect(calls[0].filePath).toBe("/tmp/out.png")
    })

    test("returns a clear error when the node has no cached output", () => {
        const ctx = createMCPContext(makeRefs({ output: null, exportTexture: () => true }))
        const res = ctx.exportNodeOutput("main", "node-1", "/tmp/out.png", "png", 90)
        expect(res.success).toBe(false)
        expect(!!res.error).toBe(true)
    })

    test("returns an error when the output is not an image", () => {
        const ctx = createMCPContext(makeRefs({ output: { type: "number", value: 5 }, exportTexture: () => true }))
        const res = ctx.exportNodeOutput("main", "node-1", "/tmp/out.png", "png", 90)
        expect(res.success).toBe(false)
    })

    test("propagates an encoder/write failure", () => {
        const ctx = createMCPContext(makeRefs({ output: imageOutput("tex-1"), exportTexture: () => false }))
        const res = ctx.exportNodeOutput("main", "node-1", "/tmp/out.png", "png", 90)
        expect(res.success).toBe(false)
        expect(!!res.error).toBe(true)
    })

    test("reports unavailable when the exportTexture ref is missing", () => {
        const ctx = createMCPContext(makeRefs({ output: imageOutput("tex-1") }))
        const res = ctx.exportNodeOutput("main", "node-1", "/tmp/out.png", "png", 90)
        expect(res.success).toBe(false)
        expect(!!res.error).toBe(true)
    })
})

describe("export_image tool", () => {
    function callTool(
        server: ReturnType<typeof createMCPServer>,
        name: string,
        args: Record<string, unknown>,
    ): JSONRPCResponse {
        const init: JSONRPCRequest = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} }
        server.handleMessage(init)
        const call: JSONRPCRequest = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }
        return server.handleMessage(call)!
    }

    test("surfaces an export failure as isError", () => {
        const ctx = createMCPContext(makeRefs({ output: null, exportTexture: () => true }))
        const server = createMCPServer(ctx)
        const res = callTool(server, "export_image", { nodeId: "n1", filePath: "/tmp/x.png" })
        const result = res.result as { content: unknown[]; isError?: boolean }
        expect(result.isError).toBe(true)
    })

    test("infers format from the file extension and succeeds", () => {
        const calls: ExportCall[] = []
        const ctx = createMCPContext(makeRefs({ output: imageOutput("tex-9"), exportTexture: () => true, calls }))
        const server = createMCPServer(ctx)
        const res = callTool(server, "export_image", { nodeId: "n1", filePath: "/tmp/x.jpg" })
        const result = res.result as { structuredContent?: { success?: boolean; format?: string } }
        expect(result.structuredContent?.success).toBe(true)
        expect(calls[0].format).toBe("jpeg")
    })

    test(".tif and .tiff write TIFF; an ending it cannot write is refused, never written as PNG", () => {
        // An artist try's .tif came back PNG bytes with "format": "png".
        const calls: ExportCall[] = []
        const server = createMCPServer(createMCPContext(makeRefs({ output: imageOutput("tex-5"), exportTexture: () => true, calls })))
        const answer = (args: Record<string, unknown>) => callTool(server, "export_image", { nodeId: "n1", ...args }).result as {
            isError?: boolean; content: Array<{ text: string }>; structuredContent?: { format?: string }
        }
        expect(answer({ filePath: "/tmp/grade.tif" }).structuredContent?.format).toBe("tiff")
        expect(answer({ filePath: "/tmp/grade.TIFF" }).structuredContent?.format).toBe("tiff")
        expect(calls.map(c => c.format)).toEqual(["tiff", "tiff"])
        for (const [args, says] of [
            [{ filePath: "/tmp/grade.gif" }, "ends in .gif"],
            [{ filePath: "/tmp/grade" }, "has no extension"],
            [{ filePath: "/tmp/grade.tif", format: "png" }, "but format is png"],
            [{ filePath: "/tmp/grade.png", format: "bmp" }, "format must be one of"],
        ] as const) {
            const r = answer(args)
            expect(r.isError).toBe(true)
            expect(r.content[0].text).toContain(says)
            expect(r.content[0].text).toContain("Nothing was written")
        }
        expect(calls).toHaveLength(2)
    })

    test("its answer says the size it wrote, so a script's sheet JSON can measure, not compute", () => {
        const ctx = createMCPContext(makeRefs({ output: { type: "image", handle: { textureId: "tex-3", width: 768, height: 192, isGPU: true } }, exportTexture: () => true }))
        const server = createMCPServer(ctx)
        const res = callTool(server, "export_image", { nodeId: "n1", filePath: "/tmp/sheet.png" })
        const result = res.result as { structuredContent?: Record<string, unknown> }
        expect(result.structuredContent).toEqual({ success: true, filePath: "/tmp/sheet.png", format: "png", width: 768, height: 192 })
    })

    test("a folder that is not there is named as such, not as an encode error, and nothing is written", () => {
        const calls: ExportCall[] = []
        const ctx = createMCPContext(makeRefs({ output: imageOutput("tex-4"), exportTexture: () => true, calls }))
        const server = createMCPServer(ctx)
        const dir = magerie.fs.join(scratchFolder("no-such-folder"), "deeper")
        const res = callTool(server, "export_image", { nodeId: "n1", filePath: magerie.fs.join(dir, "x.png") })
        const result = res.result as { content: Array<{ text: string }>; isError?: boolean }
        expect(result.isError).toBe(true)
        expect(result.content[0].text).toBe(`The folder ${dir} does not exist. An export makes no folders: pick one that exists, or make it first.`)
        expect(calls).toHaveLength(0)
    })
})
