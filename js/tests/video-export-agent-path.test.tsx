// Video Exporter: an agent's press names the file (hero-video prep, 5 Oct).
//
// The Export button always opened the native save dialog, which an agent
// cannot answer. An agent's press (MCP triggerButton with args.path) now
// exports straight to that path and reports the outcome in params.exportResult,
// the param the button's completion contract watches. The path rides on the
// press and is never stored; a person's press (no args) keeps the dialog and
// the File row. Drives the production hook with the native surfaces stubbed.

import React from "react"
import { describe, test, expect, mountTestHarness, stubNative, scratchFolder, removeScratchFolder } from "./framework"
import { useVideoExport } from "../src/app"
import { createMCPContext } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { videoExportSource } from "./test-helpers"

interface Captured { type: string; nodeId?: string; paramKey?: string; value?: unknown; interim?: boolean; transient?: boolean }
interface ExportCall { out: string; settings: string }

interface Rig {
    press: (nodeId: string, args?: Record<string, unknown>) => void
    captured: Captured[]
    exports: ExportCall[]
    dialogs: () => number
    /** Finish the pending native export: a written path, or "" with an error. */
    finish: (written: string, error?: string) => void
}

function rig(params: Record<string, unknown>, opts: { cancelled?: boolean } = {}): Rig {
    const exports: ExportCall[] = []
    let pendingDone: ((w: string, e?: string) => void) | null = null
    let pendingProgress: ((f: number) => void) | null = null
    let dialogCount = 0
    stubNative(magerie.video, "capabilities", (() => ({ playback: true, proxy: true, export: true })) as typeof magerie.video.capabilities)
    stubNative(magerie, "progress", {
        start: () => 1, update: () => {}, done: () => {}, fail: () => {}, clear: () => {},
        isCancelled: () => opts.cancelled === true,
    } as unknown as typeof magerie.progress)
    stubNative(magerie.dialog, "showSaveDialog", (() => { dialogCount++ }) as typeof magerie.dialog.showSaveDialog)
    stubNative(magerie.dialog, "showAlert", (() => {}) as typeof magerie.dialog.showAlert)
    stubNative(magerie.video, "exportComposition", ((_d: string, settings: string, out: string, progress: (f: number) => void, done: (w: string, e?: string) => void) => {
        exports.push({ out, settings })
        pendingDone = done
        pendingProgress = progress
        return 7
    }) as typeof magerie.video.exportComposition)
    stubNative(magerie.video, "cancelExport", (() => {}) as typeof magerie.video.cancelExport)

    const captured: Captured[] = []
    const graphRef = { current: { nodes: [{ id: "vx", type: "videoExporter", params: { container: "mp4", codec: "h264", quality: "medium", filePath: "", ...params } }], connections: [] } }
    const dispatchRef = { current: (a: Captured) => captured.push(a) }
    const source = videoExportSource(new Map([["vx", JSON.stringify({ width: 1920, height: 1080, fps: 30, duration: 2, tracks: [{ clips: [] }] })]]))

    let handler: ((id: string, args?: Record<string, unknown>) => void) | null = null
    function Probe() {
        const r = useVideoExport({ ...source, documentName: "doc", graphRef, dispatchGraphActionRef: dispatchRef, documentPathRef: { current: null } } as unknown as Parameters<typeof useVideoExport>[0])
        handler = r.handleVideoExportFromNode
        return null
    }
    mountTestHarness(<Probe />)
    return {
        press: (id, args) => handler!(id, args),
        captured, exports,
        dialogs: () => dialogCount,
        finish: (written, error) => { pendingProgress?.(1); pendingDone?.(written, error) },
    }
}

function results(r: Rig): Array<{ path?: string; error?: string; at?: number }> {
    return r.captured.filter(a => a.type === "paramChange" && a.paramKey === "exportResult")
        .map(a => a.value as { path?: string; error?: string; at?: number })
}

/** A scratch folder outside every denied root on every platform (on Windows
 *  %TEMP% sits under the denied AppData). */
function withScratchDir(body: (dir: string) => void) {
    const dir = scratchFolder("magerie-vx-agent-test")
    magerie.fs.mkdir(dir, true)
    try { body(dir) } finally { removeScratchFolder(dir) }
}

describe("Video Exporter: an agent's press takes its path", () => {
    test("exports to args.path with no dialog, reports the path, stores nothing", () => {
        withScratchDir(dir => {
            const r = rig({})
            const out = magerie.fs.join(dir, "Target composite.mp4")
            r.press("vx", { path: out })
            expect(r.exports.map(e => e.out)).toEqual([out])
            expect(r.dialogs()).toBe(0)
            r.finish(out)
            const res = results(r)
            expect(res.length).toBe(1)
            expect(res[0].path).toBe(out)
            expect(res[0].error).toBe(undefined)
            expect(typeof res[0].at).toBe("number")
            // The completion write is transient and never touches the File row.
            expect(r.captured.find(a => a.paramKey === "exportResult")?.transient).toBe(true)
            expect(r.captured.some(a => a.paramKey === "filePath")).toBe(false)
        })
    })

    test("refusals are reported and nothing is encoded: no path, wrong extension, relative, hidden folder", () => {
        withScratchDir(dir => {
            const r = rig({})
            r.press("vx", {})
            r.press("vx", { path: magerie.fs.join(dir, "clip.mov") })
            r.press("vx", { path: "relative/clip.mp4" })
            r.press("vx", { path: magerie.fs.join(magerie.fs.homeDir, ".config", "clip.mp4") })
            const res = results(r)
            expect(res.length).toBe(4)
            for (const x of res) {
                expect(typeof x.error).toBe("string")
                expect(x.path).toBe(undefined)
            }
            expect(res[0].error ?? "").toContain("args.path")
            expect(r.exports.length).toBe(0)
            expect(r.dialogs()).toBe(0)
        })
    })

    test("an existing file is replaced only when it is this exporter's own earlier export", () => {
        withScratchDir(dir => {
            const mine = magerie.fs.join(dir, "mine.mp4")
            const theirs = magerie.fs.join(dir, "theirs.mp4")
            magerie.fs.writeFile(mine, "x")
            magerie.fs.writeFile(theirs, "x")
            const r = rig({ exportResult: { at: 1, path: mine } })
            r.press("vx", { path: theirs })
            expect(r.exports.length).toBe(0)
            expect(results(r)[0].error ?? "").toContain("not this exporter")
            r.press("vx", { path: mine })
            expect(r.exports.map(e => e.out)).toEqual([mine])
        })
    })

    test("an engine failure is reported with its reason", () => {
        withScratchDir(dir => {
            const r = rig({})
            r.press("vx", { path: magerie.fs.join(dir, "a.mp4") })
            r.finish("", "Output not writable")
            expect(results(r)[0].error).toBe("Output not writable")
        })
    })

    test("a cancelled export is reported as cancelled", () => {
        withScratchDir(dir => {
            const r = rig({}, { cancelled: true })
            r.press("vx", { path: magerie.fs.join(dir, "a.mp4") })
            r.finish("")
            expect(results(r)[0].error ?? "").toContain("cancelled")
        })
    })

    test("a person's press (no args) still opens the save dialog and reports nothing", () => {
        const r = rig({})
        r.press("vx")
        expect(r.dialogs()).toBe(1)
        expect(r.exports.length).toBe(0)
        expect(results(r).length).toBe(0)
    })
})

// #720: an export ran by itself on Windows, once, after an agent pressed
// Export with no args. Every MCP press is an agent's, args or not: one with
// no args.path is refused in exportResult. It never opens the person's save
// dialog (which an agent cannot answer, and which on Windows can wait unseen
// behind the window to be answered later) and never writes the stored File.
describe("Video Exporter: an MCP press without args is still an agent's (#720)", () => {
    function mcpPress(r: Rig, params: Record<string, unknown>): boolean {
        const graph = { nodes: [{ id: "vx", type: "videoExporter", x: 0, y: 0, params }], connections: [] } as unknown as Graph
        const refs: MCPAppRefs = {
            getGraph: () => graph,
            getDocumentName: () => "test.mage",
            getFilePath: () => null,
            getIsDirty: () => false,
            dispatchAction: (a: NodeGraphAction) => {
                if (a.type === "nodeButtonPress") r.press(a.nodeId, a.args)
            },
            getBridge: () => null,
            pipeline: { getNodeOutput: () => null, execute: () => {} },
            undo: () => {},
            redo: () => {},
            getCanUndo: () => false,
            getCanRedo: () => false,
        }
        return createMCPContext(refs).triggerNodeButton("main", "vx", "exportButton")
    }

    test("no File stored: refused, no dialog", () => {
        const r = rig({})
        expect(mcpPress(r, {})).toBe(true)
        expect(r.dialogs()).toBe(0)
        expect(r.exports.length).toBe(0)
        const res = results(r)
        expect(res.length).toBe(1)
        expect(res[0].error ?? "").toContain("args.path")
    })

    test("a File stored by a person: refused, nothing written over it", () => {
        withScratchDir(dir => {
            const stored = magerie.fs.join(dir, "Exporter.mp4")
            const r = rig({ filePath: stored })
            expect(mcpPress(r, { filePath: stored })).toBe(true)
            expect(r.exports.length).toBe(0)
            expect(r.dialogs()).toBe(0)
            expect(results(r)[0]?.error ?? "").toContain("args.path")
        })
    })
})
