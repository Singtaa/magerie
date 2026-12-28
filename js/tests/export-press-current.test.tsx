// #1362: an agent presses the Image Exporter's Export Image in the same
// batch as the change before it (a wire, a param), a few ms apart or at once.
// The file must be the picture the node shows after that change: not "Connect
// an image" on a wired board, and not the picture from before the change,
// written with no error. MCP's export_image after a change is held to the
// same rule. And a press that opens a dialog (where to save, "Overwrite
// file?") waits on a person: it must not answer success, as no file exists
// yet. The node menu's Export Image... and Copy Image, and the Video
// Exporter's press with args.path, take the same rule. Driven through the
// MCP server, on the board with the pipeline behind it and App's own
// useImageExport and useVideoExport (pipeline-board-harness.tsx).

import React from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, afterEach, beforeEach, flushAll, stubNative, settle } from "./framework"
import { releaseBoard } from "./graph-content-area-harness"
import { PipelineBoard, disposePipelineBoards } from "./pipeline-board-harness"
import type { PipelineBoardApi } from "./pipeline-board-harness"
import { picture, stubSaves, readSaved, meanDiff, saveFolder, removeFolder, caughtUp } from "./recipe-steps"
import { isGPUAvailable } from "../src/pipeline"
import { createMCPContext, createMCPServer, createMCPPipelineRefs } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp/types"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"

interface Row { action: string; success: boolean; error?: string }
type Call = (name: string, args: Record<string, unknown>) => { isError?: boolean; text: string; results: Row[] }

/** The MCP server an agent talks to, over this board. */
function agentOn(board: PipelineBoardApi): Call {
    const refs = {
        getGraph: () => board.graph(),
        getDocumentName: () => "board",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: board.dispatch,
        getBridge: () => null,
        pipeline: createMCPPipelineRefs(board.pipe.engine, (n, p) => board.pipe.getNodeOutput(n, p), () => { board.pipe.execute() }),
        undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
    } as MCPAppRefs
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    return (name, args) => {
        const r = (server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest) as JSONRPCResponse).result as {
            isError?: boolean; content: Array<{ type: string; text?: string }>; structuredContent?: { results?: Row[] }
        }
        return { isError: r.isError, text: r.content.find(c => c.type === "text")?.text ?? "", results: r.structuredContent?.results ?? [] }
    }
}

/** A Shape and an Image Exporter, not wired, both run. */
async function shapeAndExporter(): Promise<{ board: PipelineBoardApi; shape: string; exporter: string; agent: Call }> {
    const shape = createGraphNode({ type: "sdfShape", x: 80, y: 80, id: "shape" })
    const exporter = createGraphNode({ type: "export", x: 520, y: 80, id: "exporter" })
    let api: PipelineBoardApi | null = null
    mountTestHarness(<PipelineBoard graph={{ nodes: [shape, exporter], connections: [] } as Graph} onReady={(a) => { api = a }} />)
    advanceFrames(2)
    const board = api!
    await caughtUp(board, shape.id)
    return { board, shape: shape.id, exporter: exporter.id, agent: agentOn(board) }
}

const WIRE = { action: "addConnection", fromNode: "shape", fromPort: "out-image", toNode: "exporter", toPort: "in-image" }
const PRESS = { action: "triggerButton", nodeId: "exporter", buttonKey: "exportButton" }

describeIf(isGPUAvailable(), "#1362 an agent's Export right after a change writes the picture the node shows now", () => {
    beforeEach(releaseBoard)
    afterEach(() => {
        releaseBoard()
        disposePipelineBoards()
    })

    test("a wire and a press in one graph_action: the file is the wired picture, not 'Connect an image'", async () => {
        const { board, shape, agent } = await shapeAndExporter()
        const dir = saveFolder("agent-wire")
        try {
            const saves = stubSaves(dir)
            const r = agent("graph_action", { actions: [WIRE, PRESS] })
            expect(r.isError).toBeFalsy()
            flushAll()
            expect(saves.alerts).toEqual([])
            expect(saves.asks).toHaveLength(1)
            const saved = await readSaved(magerie.fs.join(dir, saves.asks[0]))
            expect(meanDiff(saved.pixels, await picture(board, shape))).toBeLessThan(2)
        } finally { removeFolder(dir) }
    })

    test("a param change and a press in one graph_action, on a path already saved: the file holds the change", async () => {
        const { board, shape, exporter, agent } = await shapeAndExporter()
        const dir = saveFolder("agent-change")
        try {
            const saves = stubSaves(dir)
            agent("graph_action", { actions: [WIRE] })
            await caughtUp(board, exporter)
            agent("graph_action", { actions: [PRESS] })
            flushAll()
            expect(saves.asks).toHaveLength(1)
            const path = magerie.fs.join(dir, saves.asks[0])
            const before = await readSaved(path)
            // Liveness: the change makes a different picture.
            agent("graph_action", { actions: [{ action: "setParams", nodeId: "shape", params: { shape: "ring" } }, PRESS] })
            flushAll()
            const ring = await picture(board, shape)
            expect(meanDiff(before.pixels, ring)).toBeGreaterThan(20)
            // Written over (asked first, Overwrite taken), with the ring.
            expect(saves.alerts.map(a => a.split(":")[0])).toEqual(["Overwrite file?"])
            expect(saves.asks).toHaveLength(1)
            expect(meanDiff((await readSaved(path)).pixels, ring)).toBeLessThan(2)
        } finally { removeFolder(dir) }
    })

    test("export_image right after a change writes the changed picture", async () => {
        const { board, shape, agent } = await shapeAndExporter()
        const dir = saveFolder("agent-export-image")
        try {
            const first = magerie.fs.join(dir, "first.png")
            expect(agent("export_image", { nodeId: "shape", filePath: first }).isError).toBeFalsy()
            const before = await readSaved(first)
            agent("graph_action", { actions: [{ action: "setParams", nodeId: "shape", params: { shape: "ring" } }] })
            const path = magerie.fs.join(dir, "ring.png")
            const r = agent("export_image", { nodeId: "shape", filePath: path })
            expect(r.isError).toBeFalsy()
            const ring = await picture(board, shape)
            expect(meanDiff(before.pixels, ring)).toBeGreaterThan(20)
            expect(meanDiff((await readSaved(path)).pixels, ring)).toBeLessThan(2)
        } finally { removeFolder(dir) }
    })
})

/** The OS dialogs as a person away from the screen leaves them: open, not
 *  answered. */
function unanswered(): { opened: string[] } {
    const opened: string[] = []
    stubNative(magerie.dialog, "showSaveDialog", ((o: { title?: string }) => { opened.push(o.title ?? "save") }) as typeof magerie.dialog.showSaveDialog)
    stubNative(magerie.dialog, "showAlert", ((o: { title: string }) => { opened.push(o.title) }) as typeof magerie.dialog.showAlert)
    return { opened }
}

describeIf(isGPUAvailable(), "#1362 an agent's Export press that meets a dialog does not answer success", () => {
    beforeEach(releaseBoard)
    afterEach(() => {
        releaseBoard()
        disposePipelineBoards()
    })

    test("no path saved: the save dialog waits on a person, and the press says so and names export_image", async () => {
        const { agent } = await shapeAndExporter()
        const dir = saveFolder("agent-asks")
        try {
            const dialogs = unanswered()
            const r = agent("graph_action", { actions: [WIRE, PRESS] })
            expect(dialogs.opened).toEqual(["Export Image"])
            const press = r.results[1]
            expect(press.success).toBe(false)
            expect(press.error ?? "").toContain("no file is written")
            expect(press.error ?? "").toContain("export_image")
            // The node an agent exports instead: the one wired into Image.
            expect(press.error ?? "").toContain("\"shape\"")
            const listed = magerie.fs.readDir(dir)
            expect(listed.ok ? listed.value.length : -1).toBe(0)
        } finally { removeFolder(dir) }
    })

    test("a saved path whose file exists: Overwrite file? still asks the person, and the press does not answer success", async () => {
        const { board, exporter, agent } = await shapeAndExporter()
        const dir = saveFolder("agent-overwrite")
        try {
            // A person's export first: the path is theirs, confirmed.
            const saves = stubSaves(dir)
            agent("graph_action", { actions: [WIRE] })
            await caughtUp(board, exporter)
            expect(agent("graph_action", { actions: [PRESS] }).results[0].success).toBe(true)
            const path = magerie.fs.join(dir, saves.asks[0])
            const before = magerie.fs.readFileBuffer(path)
            const dialogs = unanswered()
            agent("graph_action", { actions: [{ action: "setParams", nodeId: "shape", params: { shape: "ring" } }] })
            const press = agent("graph_action", { actions: [PRESS] }).results[0]
            expect(dialogs.opened).toEqual(["Overwrite file?"])
            expect(press.success).toBe(false)
            expect(press.error ?? "").toContain("Overwrite file?")
            expect(press.error ?? "").toContain("no file is written")
            // The person's file is as it was until they answer.
            const after = magerie.fs.readFileBuffer(path)
            expect(after.ok && before.ok ? after.value.byteLength === before.value.byteLength : false).toBe(true)
            // Liveness: with the file gone, the same press writes and says so.
            magerie.fs.delete(path)
            const wrote = agent("graph_action", { actions: [PRESS] }).results[0]
            expect(wrote.success).toBe(true)
            expect(magerie.fs.exists(path)).toBe(true)
        } finally { removeFolder(dir) }
    })

    test("nothing wired: the press is refused with the alert's words, not success", async () => {
        const { agent } = await shapeAndExporter()
        const dialogs = unanswered()
        const press = agent("graph_action", { actions: [PRESS] }).results[0]
        expect(dialogs.opened).toEqual(["Export Failed"])
        expect(press.success).toBe(false)
        expect(press.error ?? "").toContain("Connect an image")
    })
})

// The node menu's Export Image... and Copy Image read a node's own picture
// too, and an agent reaches both (ui_click with button 2, then the item):
// right after a change, they take the picture the node shows now.
describeIf(isGPUAvailable(), "#1362 the node menu's Export Image... and Copy Image right after a change", () => {
    beforeEach(releaseBoard)
    afterEach(() => {
        releaseBoard()
        disposePipelineBoards()
    })

    test("Export Image... (the modal's Export) writes the changed picture", async () => {
        const { board, shape, agent } = await shapeAndExporter()
        const dir = saveFolder("menu-export")
        try {
            const before = await picture(board, shape)
            const saves = stubSaves(dir)
            agent("graph_action", { actions: [{ action: "setParams", nodeId: "shape", params: { shape: "ring" } }] })
            board.imageExport().performTextureExport(shape, "png", 100)
            flushAll()
            expect(saves.alerts).toEqual([])
            expect(saves.asks).toHaveLength(1)
            const saved = await readSaved(magerie.fs.join(dir, saves.asks[0]))
            const ring = await picture(board, shape)
            expect(meanDiff(before, ring)).toBeGreaterThan(20)
            expect(meanDiff(saved.pixels, ring)).toBeLessThan(2)
        } finally { removeFolder(dir) }
    })

    test("Copy Image puts the changed picture on the clipboard", async () => {
        const { board, shape, agent } = await shapeAndExporter()
        const before = await picture(board, shape)
        const copied: string[] = []
        stubNative(magerie, "copyImageToClipboard", ((path: string) => { copied.push(path) }) as typeof magerie.copyImageToClipboard)
        agent("graph_action", { actions: [{ action: "setParams", nodeId: "shape", params: { shape: "ring" } }] })
        board.imageExport().handleRequestCopyImage(shape)
        expect(copied).toHaveLength(1)
        try {
            const ring = await picture(board, shape)
            expect(meanDiff(before, ring)).toBeGreaterThan(20)
            expect(meanDiff((await readSaved(copied[0])).pixels, ring)).toBeLessThan(2)
        } finally { magerie.fs.delete(copied[0]) }
    })
})

// The Video Exporter's press: an agent passes args.path, and the render
// is the composition the exporter passes now. Two Video Proxies of
// different sizes over a scratch file stand in for footage; the native
// encoder is stubbed, and the test reads the composition it was handed.
describeIf(isGPUAvailable(), "#1362 an agent's Video Exporter press right after a change renders the composition as it stands", () => {
    beforeEach(releaseBoard)
    afterEach(() => {
        releaseBoard()
        disposePipelineBoards()
    })

    interface VideoBoard { board: PipelineBoardApi; agent: Call; renders: Array<{ width: number; height: number }>; results: () => unknown[]; dir: string }

    async function proxiesAndExporter(): Promise<VideoBoard> {
        const dir = saveFolder("video-press")
        const footage = magerie.fs.join(dir, "footage.mp4")
        magerie.fs.writeFile(footage, "stand-in")
        const proxy = (id: string, width: number, height: number, x: number) => createGraphNode({
            type: "videoProxy", x, y: 80, id,
            params: { sourcePath: footage, sourceGuid: id + "-guid", duration: 2, fps: 30, width, height, proxyEnabled: false },
        })
        const vx = createGraphNode({ type: "videoExporter", x: 620, y: 80, id: "vx" })
        let api: PipelineBoardApi | null = null
        mountTestHarness(<PipelineBoard graph={{ nodes: [proxy("wide", 1280, 720, 80), proxy("small", 640, 360, 80), vx], connections: [] } as Graph} onReady={(a) => { api = a }} />)
        advanceFrames(2)
        const board = api!
        await board.pipe.execute(true)
        flushAll()
        const renders: Array<{ width: number; height: number }> = []
        stubNative(magerie.video, "capabilities", (() => ({ playback: true, proxy: true, export: true })) as typeof magerie.video.capabilities)
        stubNative(magerie, "progress", {
            start: () => 1, update: () => {}, done: () => {}, fail: () => {}, clear: () => {}, isCancelled: () => false,
        } as unknown as typeof magerie.progress)
        stubNative(magerie.video, "exportComposition", ((desc: string) => {
            const d = JSON.parse(desc) as { width: number; height: number }
            renders.push({ width: d.width, height: d.height })
            return 1
        }) as typeof magerie.video.exportComposition)
        const results = () => board.graph().nodes.filter(n => n.id === "vx").map(n => (n.params as Record<string, unknown>).exportResult).filter(Boolean)
        return { board, agent: agentOn(board), renders, results, dir }
    }

    const wireFrom = (from: string) => ({ action: "addConnection", fromNode: from, fromPort: "out-video", toNode: "vx", toPort: "in-video" })
    const videoPress = (dir: string) => ({ action: "triggerButton", nodeId: "vx", buttonKey: "exportButton", args: { path: magerie.fs.join(dir, "cut.mp4") } })

    test("a wire and a press in one graph_action: it renders, not 'Connect a video'", async () => {
        const { agent, renders, results, dir } = await proxiesAndExporter()
        try {
            const r = agent("graph_action", { actions: [wireFrom("wide"), videoPress(dir)] })
            expect(r.isError).toBeFalsy()
            flushAll()
            expect(results()).toEqual([])
            expect(renders).toEqual([{ width: 1280, height: 720 }])
        } finally { removeFolder(dir) }
    })

    test("the other footage wired in and a press in one graph_action: the render is the new footage", async () => {
        const { board, agent, renders, results, dir } = await proxiesAndExporter()
        try {
            agent("graph_action", { actions: [wireFrom("wide")] })
            await board.pipe.execute(true)
            // Liveness: the exporter shows the wide footage first.
            const shown = () => JSON.parse(board.pipe.playbackStore.getSnapshot().nodeVideoOutputs.get("vx") ?? "{}") as { width?: number }
            await settle("vx shows the wide footage", () => { advanceFrames(1); return shown().width !== undefined })
            expect(shown().width).toBe(1280)
            const r = agent("graph_action", { actions: [wireFrom("small"), videoPress(dir)] })
            expect(r.isError).toBeFalsy()
            flushAll()
            expect(results()).toEqual([])
            expect(renders).toEqual([{ width: 640, height: 360 }])
        } finally { removeFolder(dir) }
    })
})
