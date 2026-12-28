// Agent-side gaps found preparing the Magerie hero video (5 Oct):
//   - save_document: an agent saves a board with no native dialog, under the
//     same path jail as every other agent write, and never replaces a file
//     that is not this document's own;
//   - Frame members in the board snapshot: ids, frame-local bounds / centre
//     and a path's stored style, the ids keyframes and states are keyed by;
//   - the Video Exporter's exportButton is listed ONCE in the catalog, as the
//     agentSurface entry that documents args.path and its completion.

import { describe, test, expect, beforeEach, afterEach, scratchFolder, removeScratchFolder } from "./framework"
import { createMCPContext, frameMembersOf } from "../src/mcp/createContext"
import { createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { Graph, GraphNode, Annotations, VectorPath } from "../src/graph-model"
import type { MCPAppRefs } from "../src/mcp/types"

type SaveResult = { ok: true } | { ok: false; error: string }

function makeRefs(opts: {
    graph?: Graph
    filePath?: string | null
    save?: (path: string) => SaveResult
}): MCPAppRefs {
    return {
        getGraph: () => opts.graph ?? { nodes: [], connections: [] },
        getDocumentName: () => "Main Board",
        getFilePath: () => opts.filePath ?? null,
        getIsDirty: () => true,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
        saveDocument: opts.save,
    }
}

function callTool(refs: MCPAppRefs, name: string, args: Record<string, unknown>): { isError?: boolean; text: string } {
    const server = createMCPServer(createMCPContext(refs))
    const init: JSONRPCRequest = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} }
    server.handleMessage(init)
    const call: JSONRPCRequest = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }
    const res = server.handleMessage(call) as JSONRPCResponse
    const result = res.result as { isError?: boolean; content: Array<{ text: string }> }
    return { isError: result.isError, text: result.content[0]?.text ?? "" }
}

// save_document

describe("MCP save_document", () => {
    // Under home, not tempDir: on Windows %TEMP% sits under the denied AppData.
    const dir = scratchFolder("magerie-save-document-test")
    const target = magerie.fs.join(dir, "Board.mage")
    const other = magerie.fs.join(dir, "Someone else.mage")

    beforeEach(() => {
        removeScratchFolder(dir)
        magerie.fs.mkdir(dir, true)
    })
    afterEach(() => { removeScratchFolder(dir) })

    test("saves to a new path through the app's save, with no dialog", () => {
        const saved: string[] = []
        const refs = makeRefs({ save: (p) => { saved.push(p); return { ok: true } } })
        const r = callTool(refs, "save_document", { filePath: target })
        expect(r.isError).toBe(undefined)
        expect(saved).toEqual([target])
        expect(JSON.parse(r.text).filePath).toBe(target)
    })

    test("an untitled board with no filePath is refused, and nothing is saved", () => {
        let calls = 0
        const refs = makeRefs({ filePath: null, save: () => { calls++; return { ok: true } } })
        const r = callTool(refs, "save_document", {})
        expect(r.isError).toBe(true)
        expect(r.text).toContain("never been saved")
        expect(calls).toBe(0)
    })

    test("omitting filePath saves to the document's own file, even though it exists", () => {
        magerie.fs.writeFile(target, "old")
        const saved: string[] = []
        const refs = makeRefs({ filePath: target, save: (p) => { saved.push(p); return { ok: true } } })
        const r = callTool(refs, "save_document", {})
        expect(r.isError).toBe(undefined)
        expect(saved).toEqual([target])
    })

    test("an existing file that is not this document is never replaced", () => {
        magerie.fs.writeFile(other, "keep me")
        let calls = 0
        const refs = makeRefs({ filePath: target, save: () => { calls++; return { ok: true } } })
        const r = callTool(refs, "save_document", { filePath: other })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("not this document")
        expect(calls).toBe(0)
        expect(magerie.fs.readFile(other).ok).toBe(true)
    })

    test("a build script's own output is written again by its next run; a save inside the script keeps the rule", () => {
        magerie.fs.writeFile(other, "the last run's board")
        const saved: string[] = []
        const refs = makeRefs({ filePath: null, save: (p) => { saved.push(p); return { ok: true } } })
        const again = callTool(refs, "run_script", { source: "return 1", name: "build.js", saveTo: other })
        expect(again.isError).toBe(undefined)
        expect(saved).toEqual([other])
        expect(JSON.parse(again.text).files).toEqual([other])
        // save(file) from inside a script is save_document, and that never replaces a file not its own.
        const inside = callTool(refs, "run_script", { source: `save(${JSON.stringify(other)})`, name: "build.js" })
        expect(inside.isError).toBe(true)
        expect(inside.text).toContain("not this document")
        expect(saved).toEqual([other])
    })

    test("a path outside the agent jail or without .mage is refused", () => {
        let calls = 0
        const refs = makeRefs({ save: () => { calls++; return { ok: true } } })
        const wrongExt = callTool(refs, "save_document", { filePath: magerie.fs.join(dir, "Board.png") })
        expect(wrongExt.isError).toBe(true)
        const hidden = callTool(refs, "save_document", { filePath: magerie.fs.join(magerie.fs.homeDir, ".ssh", "Board.mage") })
        expect(hidden.isError).toBe(true)
        expect(calls).toBe(0)
    })

    test("the app's own save failure reaches the agent as an error", () => {
        const refs = makeRefs({ save: () => ({ ok: false, error: "Disk full." }) })
        const r = callTool(refs, "save_document", { filePath: target })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("Disk full.")
    })

    // Field, 5 Oct: `path` for `filePath` was dropped and the save went to
    // the open file. The open file exists here, so the old behaviour would
    // have saved (calls = 1).
    test("a misspelled filePath is refused, not saved over the open file", () => {
        magerie.fs.writeFile(target, "old")
        let calls = 0
        const refs = makeRefs({ filePath: target, save: () => { calls++; return { ok: true } } })
        const r = callTool(refs, "save_document", { path: other })
        expect(r.isError).toBe(true)
        expect(r.text).toContain('"path": did you mean "filePath"?')
        expect(calls).toBe(0)
    })

    test("an extra key that names nothing the tool takes is left alone", () => {
        const saved: string[] = []
        const refs = makeRefs({ save: (p) => { saved.push(p); return { ok: true } } })
        const r = callTool(refs, "save_document", { filePath: target, reason: "checkpoint" })
        expect(r.isError).toBe(undefined)
        expect(saved).toEqual([target])
    })
})

// Frame members in the snapshot

function frameNode(id: string, x: number, y: number): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: 512, height: 512, label: "Disk",
        inputs: [], outputs: [], params: { width: 512, height: 512 },
    } as unknown as GraphNode
}

function circlePath(id: string, frameId: string | undefined, cx: number, cy: number, r: number): VectorPath {
    const a = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, frameId, closed: true,
        anchors: [a(cx, cy - r), a(cx + r, cy), a(cx, cy + r), a(cx - r, cy)],
        style: { fill: "none", stroke: "#f5f5f5", strokeWidth: 4, strokeDasharray: [12, 8] },
    } as unknown as VectorPath
}

describe("MCP board snapshot: Frame members", () => {
    test("paths, images and texts tagged into a Frame are listed, frame-local", () => {
        const frame = frameNode("f1", 1000, 500)
        const annotations = {
            paths: [circlePath("p1", "f1", 1256, 756, 100), circlePath("loose", undefined, 0, 0, 10)],
            images: [{ id: "i1", frameId: "f1", x: 1010, y: 520, width: 50, height: 40 }],
            texts: [{ id: "t1", frameId: "f1", x: 1100, y: 600, text: "Label" }],
        } as unknown as Annotations
        const members = frameMembersOf(frame, annotations)
        expect(members.map(m => m.id)).toEqual(["p1", "i1", "t1"])
        const p = members[0]
        expect(p.kind).toBe("path")
        expect(p.bounds).toEqual({ x: 156, y: 156, width: 200, height: 200 })
        expect(p.center).toEqual({ x: 256, y: 256 })
        expect(p.style?.strokeDasharray).toEqual([12, 8])
        expect(p.style?.fill).toBe("none")
        expect(members[1].bounds).toEqual({ x: 10, y: 20, width: 50, height: 40 })
        expect(members[2].kind).toBe("text")
    })

    test("a turned path is listed where it draws, with its rotation", () => {
        const frame = frameNode("f1", 1000, 500)
        const c = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
        // 40 x 20 at Frame-local (100, 100), a quarter turn: 20 x 40 about (120, 110).
        const bar = { id: "b1", frameId: "f1", closed: true, rotation: Math.PI / 2, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, anchors: [c(1100, 600), c(1140, 600), c(1140, 620), c(1100, 620)] }
        const [m] = frameMembersOf(frame, { paths: [bar] } as unknown as Annotations)
        const b = m.bounds
        expect([b.x, b.y, b.width, b.height].map(v => Math.round(v * 1e6) / 1e6)).toEqual([110, 90, 20, 40])
        expect(m.center).toEqual({ x: 120, y: 110 })
        expect(m.rotation).toBe(Math.PI / 2)
    })

    test("getGraph puts members on vectorFrame nodes only", () => {
        const graph = {
            nodes: [frameNode("f1", 0, 0), { ...frameNode("n1", 0, 0), type: "noise" }],
            connections: [],
            annotations: { paths: [circlePath("p1", "f1", 256, 256, 50)] },
        } as unknown as Graph
        const snap = createMCPContext(makeRefs({ graph })).getGraph("main")
        const f = snap?.nodes.find(n => n.id === "f1")
        const n = snap?.nodes.find(n => n.id === "n1")
        expect(f?.members?.map(m => m.id)).toEqual(["p1"])
        expect(n?.members).toBe(undefined)
    })
})

// Catalog: the Video Exporter's Export button

describe("MCP catalog: Video Exporter exportButton", () => {
    test("listed once, as the agentSurface entry with args.path and a completion", () => {
        const entry = createMCPContext(makeRefs({})).searchNodes().find(e => e.type === "videoExporter")
        const exportButtons = (entry?.buttons ?? []).filter(b => b.key === "exportButton")
        expect(exportButtons.length).toBe(1)
        const b = exportButtons[0] as { description?: string; completion?: { kind: string; paramKey?: string } }
        expect(b.description ?? "").toContain("args")
        expect(b.completion?.kind).toBe("param-change")
        expect(b.completion?.paramKey).toBe("exportResult")
        expect(entry?.parameters.exportButton).toBe(undefined)
    })
})
