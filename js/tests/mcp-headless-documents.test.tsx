// Headless Magerie, slice 1 (docs/design/headless.md): the document verbs an
// agent lacked (new_document, open_document, quit_app) and a lossless
// picture of a node's output. Each tool runs through the real MCP server and
// context against refs that record what the app was asked to do; the picture
// also runs the real GPU encoder on a real texture.

import { describe, describeIf, test, expect, beforeEach, afterEach, readTexture, scratchFolder, removeScratchFolder } from "./framework"
import { createMCPContext, createMCPServer, createMCPPipelineRefs } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs } from "../src/mcp"
import { createGPUContext, isGPUAvailable, getGPUTextureCount } from "../src/pipeline"
import type { NativePipelineEngine, Renderable } from "../src/pipeline"
import { renderRenderableToTexture } from "../src/nodes"
import { base64Decode } from "../src/document"
import { createGraphNode } from "../src/node-graph"
import type { GraphNode } from "../src/graph-model"

type OpenResult = { ok: true } | { ok: false; error: string }

interface Recorded {
    news: number
    opens: string[]
    saves: string[]
    quits: number
}

function makeRefs(opts: {
    dirty?: boolean
    filePath?: string | null
    headless?: boolean
    open?: (path: string) => Promise<OpenResult>
    save?: (path: string) => { ok: true } | { ok: false; error: string }
    pipeline?: MCPAppRefs["pipeline"]
    nodes?: GraphNode[]
}, rec: Recorded): MCPAppRefs {
    let dirty = opts.dirty ?? false
    return {
        getGraph: () => ({ nodes: opts.nodes ?? [], connections: [] }),
        getDocumentName: () => "Main Board",
        getFilePath: () => opts.filePath ?? null,
        getIsDirty: () => dirty,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: opts.pipeline ?? { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
        saveDocument: (path) => {
            rec.saves.push(path)
            const r = opts.save ? opts.save(path) : { ok: true as const }
            if (r.ok) dirty = false
            return r
        },
        newDocument: () => { rec.news++; dirty = false },
        openDocument: async (path) => {
            rec.opens.push(path)
            return opts.open ? opts.open(path) : { ok: true }
        },
        isHeadless: () => opts.headless === true,
        quitApp: () => { rec.quits++; return true },
    }
}

function fresh(): Recorded {
    return { news: 0, opens: [], saves: [], quits: 0 }
}

type CallResult = { isError?: boolean; text: string; content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; structured?: Record<string, unknown> }

async function callTool(refs: MCPAppRefs, name: string, args: Record<string, unknown>): Promise<CallResult> {
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const call: JSONRPCRequest = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }
    const res = (await server.handleMessage(call)) as JSONRPCResponse
    const result = res.result as { isError?: boolean; content: CallResult["content"]; structuredContent?: Record<string, unknown> }
    return { isError: result.isError, text: result.content[0]?.text ?? "", content: result.content, structured: result.structuredContent }
}

describe("MCP new_document", () => {
    test("a clean board becomes a fresh one, in place", async () => {
        const rec = fresh()
        const r = await callTool(makeRefs({}, rec), "new_document", {})
        expect(r.isError).toBe(undefined)
        expect(rec.news).toBe(1)
    })

    test("unsaved changes refuse and name both ways on; nothing is replaced", async () => {
        const rec = fresh()
        const r = await callTool(makeRefs({ dirty: true }, rec), "new_document", {})
        expect(r.isError).toBe(true)
        expect(r.text).toContain("unsaved changes")
        expect(r.text).toContain("save_document")
        expect(r.text).toContain("discard: true")
        expect(rec.news).toBe(0)
    })

    test("discard: true drops unsaved changes", async () => {
        const rec = fresh()
        const r = await callTool(makeRefs({ dirty: true }, rec), "new_document", { discard: true })
        expect(r.isError).toBe(undefined)
        expect(rec.news).toBe(1)
    })
})

describe("MCP open_document", () => {
    // Under home, not tempDir: on Windows %TEMP% sits under the denied AppData.
    const dir = scratchFolder("magerie-open-document-test")
    const board = magerie.fs.join(dir, "Board.mage")

    beforeEach(() => {
        removeScratchFolder(dir)
        magerie.fs.mkdir(dir, true)
        magerie.fs.writeFile(board, "stand-in: the refs open it")
    })
    afterEach(() => { removeScratchFolder(dir) })

    test("opens a .mage from any plain folder through the app's open", async () => {
        const rec = fresh()
        const r = await callTool(makeRefs({}, rec), "open_document", { filePath: board })
        expect(r.isError).toBe(undefined)
        expect(rec.opens).toEqual([board])
        expect(JSON.parse(r.text).filePath).toBe(board)
    })

    test("unsaved changes refuse unless discard; discard opens", async () => {
        const rec = fresh()
        const refused = await callTool(makeRefs({ dirty: true }, rec), "open_document", { filePath: board })
        expect(refused.isError).toBe(true)
        expect(refused.text).toContain("discard: true")
        expect(rec.opens.length).toBe(0)
        const opened = await callTool(makeRefs({ dirty: true }, rec), "open_document", { filePath: board, discard: true })
        expect(opened.isError).toBe(undefined)
        expect(rec.opens).toEqual([board])
    })

    test("a missing file, another type, or a hidden folder never reach the app", async () => {
        const rec = fresh()
        const missing = await callTool(makeRefs({}, rec), "open_document", { filePath: magerie.fs.join(dir, "Nope.mage") })
        expect(missing.isError).toBe(true)
        expect(missing.text).toContain("No file at")
        const png = magerie.fs.join(dir, "Board.png")
        magerie.fs.writeFile(png, "x")
        const wrongType = await callTool(makeRefs({}, rec), "open_document", { filePath: png })
        expect(wrongType.isError).toBe(true)
        const hiddenDir = magerie.fs.join(dir, ".secret")
        magerie.fs.mkdir(hiddenDir, true)
        const hiddenBoard = magerie.fs.join(hiddenDir, "Board.mage")
        magerie.fs.writeFile(hiddenBoard, "x")
        const hidden = await callTool(makeRefs({}, rec), "open_document", { filePath: hiddenBoard })
        expect(hidden.isError).toBe(true)
        // The refusal names the component, so an agent knows what to change.
        expect(hidden.text).toContain("\".secret\"")
        expect(rec.opens.length).toBe(0)
    })

    test("the app's own open failure reaches the agent", async () => {
        const rec = fresh()
        const refs = makeRefs({ open: async () => ({ ok: false, error: "Not a Magerie document." }) }, rec)
        const r = await callTool(refs, "open_document", { filePath: board })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("Not a Magerie document.")
        expect(rec.opens).toEqual([board])
    })
})

describe("MCP export_replay", () => {
    test("a person's window refuses, and points at the replay card's Export", async () => {
        const r = await callTool(makeRefs({ headless: false }, fresh()), "export_replay", {})
        expect(r.isError).toBe(true)
        expect(r.text).toContain("magerie export-take")
        expect(r.text).toContain("replay's card")
    })

    test("a headless board with no take open refuses, naming export-take", async () => {
        const r = await callTool(makeRefs({ headless: true }, fresh()), "export_replay", {})
        expect(r.isError).toBe(true)
        expect(r.text).toContain("No take is open")
    })
})

describe("MCP quit_app", () => {
    test("a person's window refuses, and points at magerie start", async () => {
        const rec = fresh()
        const r = await callTool(makeRefs({ headless: false }, rec), "quit_app", { discard: true })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("magerie start")
        expect(rec.quits).toBe(0)
    })

    test("a clean headless board quits", async () => {
        const rec = fresh()
        const r = await callTool(makeRefs({ headless: true }, rec), "quit_app", {})
        expect(r.isError).toBe(undefined)
        expect(rec.quits).toBe(1)
    })

    test("unsaved changes refuse with no flag, naming save and discard", async () => {
        const rec = fresh()
        const r = await callTool(makeRefs({ headless: true, dirty: true, filePath: "/tmp/x.mage" }, rec), "quit_app", {})
        expect(r.isError).toBe(true)
        expect(r.text).toContain("save: true")
        expect(r.text).toContain("discard: true")
        expect(rec.quits).toBe(0)
        expect(rec.saves.length).toBe(0)
    })

    test("save: true saves to the document's own file, then quits", async () => {
        const dir = scratchFolder("magerie-quit-save-test")
        magerie.fs.mkdir(dir, true)
        const own = magerie.fs.join(dir, "Board.mage")
        magerie.fs.writeFile(own, "old")
        try {
            const rec = fresh()
            const r = await callTool(makeRefs({ headless: true, dirty: true, filePath: own }, rec), "quit_app", { save: true })
            expect(r.isError).toBe(undefined)
            expect(rec.saves).toEqual([own])
            expect(rec.quits).toBe(1)
            expect(JSON.parse(r.text).saved).toBe(own)
        } finally {
            removeScratchFolder(dir)
        }
    })

    test("save: true on an untitled board refuses and does not quit", async () => {
        const rec = fresh()
        const r = await callTool(makeRefs({ headless: true, dirty: true, filePath: null }, rec), "quit_app", { save: true })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("never been saved")
        expect(rec.quits).toBe(0)
    })

    test("discard: true quits without saving", async () => {
        const rec = fresh()
        const r = await callTool(makeRefs({ headless: true, dirty: true }, rec), "quit_app", { discard: true })
        expect(r.isError).toBe(undefined)
        expect(rec.saves.length).toBe(0)
        expect(rec.quits).toBe(1)
    })
})

describe("MCP picture", () => {
    test("asks the encoder for PNG at the default 1024 longest edge", async () => {
        const asked: Array<{ maxSize: number; format?: string }> = []
        const pipeline: MCPAppRefs["pipeline"] = {
            getNodeOutput: () => ({ type: "image", handle: { textureId: "tex_1", width: 2048, height: 1024 } }),
            execute: () => {},
            encodeThumbnail: (_id, _w, _h, maxSize, format) => {
                asked.push({ maxSize, format })
                return { base64: "AAAA", mime: format === "png" ? "image/png" : "image/jpeg" }
            },
        }
        const r = await callTool(makeRefs({ pipeline }, fresh()), "picture", { nodeId: "n1" })
        expect(r.isError).toBe(undefined)
        expect(asked).toEqual([{ maxSize: 1024, format: "png" }])
        const image = r.content.find(c => c.type === "image")
        expect(image?.mimeType).toBe("image/png")
        expect(r.structured?.width).toBe(2048)
    })

    test("read_output keeps its JPEG glance", async () => {
        const asked: Array<string | undefined> = []
        const pipeline: MCPAppRefs["pipeline"] = {
            getNodeOutput: () => ({ type: "image", handle: { textureId: "tex_1", width: 64, height: 64 } }),
            execute: () => {},
            encodeThumbnail: (_id, _w, _h, _m, format) => { asked.push(format); return { base64: "AAAA", mime: "image/jpeg" } },
        }
        await callTool(makeRefs({ pipeline }, fresh()), "read_output", { nodeId: "n1" })
        expect(asked).toEqual([undefined])
    })

    test("read_output's text leaves the base64 out; the image block carries it", async () => {
        const pipeline: MCPAppRefs["pipeline"] = {
            getNodeOutput: () => ({ type: "image", handle: { textureId: "tex_1", width: 64, height: 64 } }),
            execute: () => {},
            encodeThumbnail: () => ({ base64: "QkFTRTY0QkFTRTY0", mime: "image/jpeg" }),
        }
        const r = await callTool(makeRefs({ pipeline }, fresh()), "read_output", { nodeId: "n1" })
        expect(r.text.includes("QkFTRTY0QkFTRTY0")).toBe(false)
        expect(JSON.parse(r.text).image.width).toBe(64)
        expect(r.content.find(c => c.type === "image")?.data).toBe("QkFTRTY0QkFTRTY0")
    })

    test("a number output has no picture, and says to read it instead", async () => {
        const pipeline: MCPAppRefs["pipeline"] = {
            getNodeOutput: () => ({ type: "number", value: 3 }),
            execute: () => {},
        }
        const r = await callTool(makeRefs({ pipeline }, fresh()), "picture", { nodeId: "n1" })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("read_output")
    })

    test("a node with no output yet is an error, not an empty picture", async () => {
        // On the board, so the answer is about its output (#1342: an id no
        // node has is refused as that).
        const r = await callTool(makeRefs({ nodes: [createGraphNode({ type: "noise", x: 0, y: 0, id: "n1" })] }, fresh()), "picture", { nodeId: "n1" })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("no output yet")
    })
})

describeIf(isGPUAvailable(), "MCP picture (GPU)", () => {
    const dir = scratchFolder("magerie-picture-test")
    beforeEach(() => {
        removeScratchFolder(dir)
        magerie.fs.mkdir(dir, true)
    })
    afterEach(() => { removeScratchFolder(dir) })

    /** A 128x128 texture, red left half and blue right half. */
    function halves(): { textureId: string; width: number; height: number } {
        const gpu = createGPUContext()!
        const renderable = {
            kind: "canvas2d",
            paint: ((ctx: { fillStyle: string; fillRect: (x: number, y: number, w: number, h: number) => void }) => {
                ctx.fillStyle = "#ff0000"
                ctx.fillRect(0, 0, 32, 64)
                ctx.fillStyle = "#0000ff"
                ctx.fillRect(32, 0, 32, 64)
            }) as unknown as Renderable["paint"],
        } as Renderable
        return renderRenderableToTexture(renderable, { suggestedResolution: { width: 64, height: 64 } }, gpu, 0)!
    }

    function pipelineFor(tex: { textureId: string; width: number; height: number }): MCPAppRefs["pipeline"] {
        // The context subscribes to the engine's state; nothing here changes it.
        const engine = { on: () => () => {} } as unknown as NativePipelineEngine
        return createMCPPipelineRefs(engine, () => ({ type: "image", handle: tex }), () => {})
    }

    /** IHDR width and height of a PNG. */
    function pngSize(bytes: Uint8Array): { width: number; height: number } {
        const u32 = (o: number) => ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0
        return { width: u32(16), height: u32(20) }
    }

    test("a real texture comes back as a PNG at the asked size, colours exact", async () => {
        const tex = halves()
        const before = getGPUTextureCount()
        const r = await callTool(makeRefs({ pipeline: pipelineFor(tex) }, fresh()), "picture", { nodeId: "n1", size: 32 })
        expect(r.isError).toBe(undefined)
        const image = r.content.find(c => c.type === "image")!
        const bytes = new Uint8Array(base64Decode(image.data!)!)
        // The PNG signature, then the downscaled size: 128 -> 32, never up.
        expect(Array.from(bytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
        expect(pngSize(bytes)).toEqual({ width: 32, height: 32 })
        // The answer names both: the node's output, and the picture made
        // (an artist try read "width 1536" beside a 512 px file as the file's).
        expect(r.structured?.width).toBe(tex.width)
        expect(r.structured?.pictureWidth).toBe(32)
        expect(r.structured?.pictureHeight).toBe(32)
        const loaded = magerie.gpu!.loadImageFromBytes(bytes.buffer as ArrayBuffer)!
        const px = readTexture(loaded.textureId)!
        const left = px.at(4, 16)
        const right = px.at(28, 16)
        expect([left.r, left.g, left.b, left.a]).toEqual([255, 0, 0, 255])
        expect([right.r, right.g, right.b, right.a]).toEqual([0, 0, 255, 255])
        magerie.gpu!.releaseTexture(loaded.textureId)
        // The scaled copy it encoded from is gone again.
        expect(getGPUTextureCount()).toBe(before)
        magerie.gpu!.releaseTexture(tex.textureId)
    })

    test("never upscales: a size past the texture keeps its own", async () => {
        const tex = halves()
        const r = await callTool(makeRefs({ pipeline: pipelineFor(tex) }, fresh()), "picture", { nodeId: "n1", size: 4096 })
        const bytes = new Uint8Array(base64Decode(r.content.find(c => c.type === "image")!.data!)!)
        expect(pngSize(bytes)).toEqual({ width: 128, height: 128 })
        magerie.gpu!.releaseTexture(tex.textureId)
    })

    test("filePath writes the PNG there and returns the path, no inline image", async () => {
        const tex = halves()
        const out = magerie.fs.join(dir, "picture.png")
        const r = await callTool(makeRefs({ pipeline: pipelineFor(tex) }, fresh()), "picture", { nodeId: "n1", size: 64, filePath: out })
        expect(r.isError).toBe(undefined)
        expect(r.content.some(c => c.type === "image")).toBe(false)
        expect(JSON.parse(r.text).filePath).toBe(out)
        const read = magerie.fs.readFileBuffer(out)
        expect(read.ok).toBe(true)
        if (read.ok) expect(pngSize(new Uint8Array(read.value))).toEqual({ width: 64, height: 64 })
        magerie.gpu!.releaseTexture(tex.textureId)
    })

    test("filePath in a hidden folder is refused before anything is encoded", async () => {
        const tex = halves()
        let encoded = 0
        const pipeline = pipelineFor(tex)
        const real = pipeline.encodeThumbnail!
        pipeline.encodeThumbnail = (...a) => { encoded++; return real(...a) }
        const r = await callTool(makeRefs({ pipeline }, fresh()), "picture", { nodeId: "n1", filePath: magerie.fs.join(dir, ".hidden", "p.png") })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("\".hidden\"")
        expect(encoded).toBe(0)
        magerie.gpu!.releaseTexture(tex.textureId)
    })
})
