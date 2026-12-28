// An exporter's stored path is a proposal until the person at this computer
// confirms it (#1317). A .mage that someone sends you keeps their Image
// Exporter's and Video Exporter's File. Pressing Export on such a path opens
// the save dialog on that folder and name, and writes nothing until the
// person picks: no new file in a folder they never chose, no channel file or
// video replaced, no "Overwrite?" alert about a path they never picked. What
// the person picks is confirmed on this computer, and later presses write
// straight there.
//
// Production path: the real useImageExport / useVideoExport hooks, as the
// node's Export button calls them, with a planted path in the node's params.

import React, { useEffect } from "react"
import { describe, describeIf, test, expect, mountTestHarness, stubNative, afterEach } from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import type { NodeOutput } from "../src/pipeline"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import { useImageExport, useVideoExport } from "../src/app"
import type { UseImageExportResult } from "../src/app"
import { saveSettingsKeys } from "../src/settings"
import type { AppSettings } from "../src/settings"
import { videoExportSource } from "./test-helpers"

interface SaveAsk { defaultName?: string; defaultPath?: string }

/** The save dialog, stubbed: records what it was opened on, answers `pick`. */
function stubSaveDialog(pick: () => string): SaveAsk[] {
    const asks: SaveAsk[] = []
    stubNative(magerie.dialog, "showSaveDialog", ((o: SaveAsk, cb: (p: string) => void) => {
        asks.push({ defaultName: o.defaultName, defaultPath: o.defaultPath })
        cb(pick())
    }) as typeof magerie.dialog.showSaveDialog)
    return asks
}

/** Alert titles; each one's text goes to `messages` when given. */
function stubAlerts(messages: string[] = []): string[] {
    const titles: string[] = []
    stubNative(magerie.dialog, "showAlert", ((o: { title: string; message?: string }) => {
        titles.push(o.title)
        messages.push(o.message ?? "")
    }) as typeof magerie.dialog.showAlert)
    return titles
}

function scratch(tag: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-path-confirm-${tag}-${Date.now()}`)
    magerie.fs.mkdir(dir, true)
    return dir
}

function removeDir(dir: string) {
    const listed = magerie.fs.readDir(dir)
    if (listed.ok) for (const e of listed.value) magerie.fs.delete(magerie.fs.join(dir, e.name))
    magerie.fs.delete(dir)
}

function contents(path: string): string {
    const r = magerie.fs.readFile(path)
    return r.ok ? r.value : ""
}

function forgetConfirmations() {
    saveSettingsKeys({ confirmedExportPaths: undefined } as Partial<AppSettings>)
}

interface ImageRig {
    press: () => void
    stored: string[]
    graph: Graph
}

/** An Image Exporter (id "ex" unless `nodeId`; plain, or fed by a Material
 *  "mat") whose image is a small solid texture, behind the real hook, on a
 *  board saved at `docPath` (default: one fixed document). */
function imageRig(params: Record<string, unknown>, opts: { material?: boolean; nodeId?: string; docPath?: string | null } = {}): ImageRig & { release: () => void } {
    const id = opts.nodeId ?? "ex"
    const docPath = opts.docPath === undefined ? "/Users/me/boards/rock.mage" : opts.docPath
    const tex = magerie.gpu!.createBlankTexture(8, 8, 0.8, 0.4, 0.2, 1)
    const stored: string[] = []
    const graph = {
        nodes: [
            { id, type: "export", x: 0, y: 0, params: { format: "png", quality: 100, filePath: "", ...params } },
            ...(opts.material ? [{ id: "mat", type: "material", x: 0, y: 0, params: {} }] : []),
        ],
        connections: opts.material
            ? [{ id: "w", fromNodeId: "mat", fromPortId: "mat-out-material", toNodeId: id, toPortId: `${id}-in-material` }]
            : [{ id: "w", fromNodeId: "src", fromPortId: "src-out-image", toNodeId: id, toPortId: `${id}-in-image` }],
    } as unknown as Graph
    const graphRef = { current: graph }
    const dispatch = (a: NodeGraphAction) => {
        if (a.type !== "paramChange" || a.paramKey !== "filePath") return
        stored.push(String(a.value))
        const ex = graphRef.current.nodes.find(n => n.id === id)!
        ex.params = { ...(ex.params as object), filePath: a.value } as typeof ex.params
    }
    let hook: UseImageExportResult | null = null
    function Harness() {
        const result = useImageExport({
            documentName: "doc",
            graphRef,
            dispatchGraphActionRef: { current: dispatch },
            // The press reads the wired output: the picture, or the material.
            getNodeOutput: (n: string) => (n === "src" ? { type: "image", handle: { isGPU: true, textureId: tex, width: 8, height: 8 } }
                : n === "mat" ? { type: "material", albedo: { isGPU: true, textureId: tex, width: 8, height: 8 } } : null) as NodeOutput | null,
            documentPathRef: { current: docPath },
            pipeline: { execute: () => {} },
        })
        useEffect(() => { hook = result })
        return null
    }
    mountTestHarness(<Harness />)
    if (!hook) throw new Error("hook not mounted")
    const h = hook as UseImageExportResult
    return { press: () => h.handleExportFromNode(id), stored, graph, release: () => magerie.gpu!.releaseTexture(tex) }
}

describeIf(isGPUAvailable(), "Image Exporter: a path that came with the document asks first", () => {
    afterEach(forgetConfirmations)

    test("a new file the document named: the dialog opens on its folder and name, nothing is written first", () => {
        const dir = scratch("new")
        const planted = magerie.fs.join(dir, "planted.png")
        const rig = imageRig({ filePath: planted })
        try {
            const alerts = stubAlerts()
            const asks = stubSaveDialog(() => "")
            rig.press()
            expect(asks).toEqual([{ defaultName: "planted.png", defaultPath: dir }])
            expect(alerts).toEqual([])
            // Cancelled: nothing written, nothing stored.
            expect(magerie.fs.exists(planted)).toBe(false)
            expect(rig.stored).toEqual([])
        } finally { rig.release(); removeDir(dir) }
    })

    test("an existing file the document named stays as it was until the person picks", () => {
        const dir = scratch("existing")
        const precious = magerie.fs.join(dir, "precious.png")
        magerie.fs.writeFile(precious, "the person's own file")
        const rig = imageRig({ filePath: precious })
        try {
            const alerts = stubAlerts()
            const asks = stubSaveDialog(() => "")
            rig.press()
            // The save dialog, not an "Overwrite file?" alert about a path
            // this person never chose.
            expect(asks.length).toBe(1)
            expect(alerts).toEqual([])
            expect(contents(precious)).toBe("the person's own file")
        } finally { rig.release(); removeDir(dir) }
    })

    test("the person's pick is confirmed here: it is written and stored, and the next press writes straight there", () => {
        const dir = scratch("pick")
        const planted = magerie.fs.join(dir, "planted.png")
        const chosen = magerie.fs.join(dir, "chosen.png")
        const rig = imageRig({ filePath: planted })
        try {
            stubAlerts()
            const asks = stubSaveDialog(() => chosen)
            rig.press()
            expect(asks.length).toBe(1)
            expect(magerie.fs.exists(chosen)).toBe(true)
            expect(magerie.fs.exists(planted)).toBe(false)
            expect(rig.stored).toEqual([chosen])
            magerie.fs.delete(chosen)
            rig.press()
            // Liveness: the second press wrote. Target: with no dialog.
            expect(magerie.fs.exists(chosen)).toBe(true)
            expect(asks.length).toBe(1)
        } finally { rig.release(); removeDir(dir) }
    })

    test("a confirmation stays with its board and node: a copy or rename of the board, or a duplicated node, asks again", () => {
        const dir = scratch("scope")
        const chosen = magerie.fs.join(dir, "chosen.png")
        const at = (opts: { nodeId?: string; docPath?: string | null }) => imageRig({ filePath: chosen }, opts)
        const rigs: Array<{ release: () => void }> = []
        try {
            stubAlerts()
            // The person picks chosen.png for "ex" on rock.mage.
            const first = imageRig({ filePath: magerie.fs.join(dir, "planted.png") })
            rigs.push(first)
            stubSaveDialog(() => chosen)
            first.press()
            expect(first.stored).toEqual([chosen])
            const after = stubSaveDialog(() => "")
            // Liveness: the same node on the same board writes straight.
            const same = at({})
            rigs.push(same)
            magerie.fs.delete(chosen)
            same.press()
            expect(after.length).toBe(0)
            expect(magerie.fs.exists(chosen)).toBe(true)
            magerie.fs.delete(chosen)
            // Target: the board saved as a copy or renamed, an untitled
            // board, and a duplicated node each ask, and write nothing.
            for (const other of [
                at({ docPath: "/Users/me/boards/rock copy.mage" }),
                at({ docPath: null }),
                at({ nodeId: "ex-duplicate" }),
            ]) {
                rigs.push(other)
                other.press()
            }
            expect(after.length).toBe(3)
            expect(magerie.fs.exists(chosen)).toBe(false)
        } finally { for (const r of rigs) r.release(); removeDir(dir) }
    })

    test("the Overwrite alert names only a path this person picked", () => {
        const dir = scratch("overwrite")
        const chosen = magerie.fs.join(dir, "chosen.png")
        const rig = imageRig({ filePath: magerie.fs.join(dir, "planted.png") })
        try {
            const messages: string[] = []
            const alerts = stubAlerts(messages)
            stubSaveDialog(() => chosen)
            rig.press()
            expect(magerie.fs.exists(chosen)).toBe(true)
            expect(alerts).toEqual([])
            // Their own earlier export is there: the press asks before
            // replacing it, and the alert names their pick.
            rig.press()
            expect(alerts).toEqual(["Overwrite file?"])
            expect(messages[0]).toContain(chosen)
        } finally { rig.release(); removeDir(dir) }
    })

    test("material mode: the document's base asks first, and an existing channel file stays as it was", () => {
        const dir = scratch("material")
        const channel = magerie.fs.join(dir, "tex_basecolor.png")
        magerie.fs.writeFile(channel, "the person's own file")
        const rig = imageRig({ filePath: magerie.fs.join(dir, "tex.png") }, { material: true })
        try {
            const alerts = stubAlerts()
            const asks = stubSaveDialog(() => "")
            rig.press()
            expect(asks).toEqual([{ defaultName: "tex.png", defaultPath: dir }])
            expect(alerts).toEqual([])
            expect(contents(channel)).toBe("the person's own file")
        } finally { rig.release(); removeDir(dir) }
    })
})

describe("Video Exporter: a path that came with the document asks first", () => {
    afterEach(forgetConfirmations)

    function videoRig(filePath: string, docPath: string | null = "/Users/me/boards/film.mage") {
        const exports: string[] = []
        const stored: string[] = []
        stubNative(magerie.video, "capabilities", (() => ({ playback: true, proxy: true, export: true })) as typeof magerie.video.capabilities)
        stubNative(magerie, "progress", {
            start: () => 1, update: () => {}, done: () => {}, fail: () => {}, clear: () => {},
            isCancelled: () => false,
        } as unknown as typeof magerie.progress)
        stubNative(magerie.video, "exportComposition", ((_d: string, _s: string, out: string, _p: unknown, done: (w: string) => void) => {
            exports.push(out)
            done(out)
            return 7
        }) as typeof magerie.video.exportComposition)
        const graphRef = { current: { nodes: [{ id: "vx", type: "videoExporter", params: { container: "mp4", codec: "h264", quality: "medium", filePath } }], connections: [] } }
        const dispatchRef = {
            current: (a: { type: string; paramKey?: string; value?: unknown }) => {
                if (a.type !== "paramChange" || a.paramKey !== "filePath") return
                stored.push(String(a.value))
                graphRef.current.nodes[0].params.filePath = String(a.value)
            },
        }
        const source = videoExportSource(new Map([["vx", JSON.stringify({ width: 64, height: 64, fps: 30, duration: 1, tracks: [{ clips: [] }] })]]))
        let handler: ((id: string) => void) | null = null
        function Probe() {
            handler = useVideoExport({ ...source, documentName: "doc", graphRef, dispatchGraphActionRef: dispatchRef, documentPathRef: { current: docPath } } as unknown as Parameters<typeof useVideoExport>[0]).handleVideoExportFromNode
            return null
        }
        mountTestHarness(<Probe />)
        return { press: () => handler!("vx"), exports, stored }
    }

    test("the document's path opens the dialog on its folder and name; nothing is exported until the person picks", () => {
        const theirs = magerie.fs.join(magerie.fs.homeDir, "Movies")
        const rig = videoRig(magerie.fs.join(theirs, "their-clip.mp4"))
        stubAlerts()
        const asks = stubSaveDialog(() => "")
        rig.press()
        expect(asks).toEqual([{ defaultName: "their-clip.mp4", defaultPath: theirs }])
        expect(rig.exports).toEqual([])
    })

    test("the person's pick is exported, stored, and the next press goes straight there", () => {
        const chosen = magerie.fs.join(magerie.fs.tempDir, "path-confirm-chosen.mp4")
        const rig = videoRig(magerie.fs.join(magerie.fs.homeDir, "Movies", "their-clip.mp4"))
        stubAlerts()
        const asks = stubSaveDialog(() => chosen)
        rig.press()
        expect(rig.exports).toEqual([chosen])
        expect(rig.stored).toEqual([chosen])
        rig.press()
        expect(rig.exports).toEqual([chosen, chosen])
        expect(asks.length).toBe(1)
        // The same exporter and path on a copy of the board asks again.
        const copy = videoRig(chosen, "/Users/me/boards/film copy.mage")
        copy.press()
        expect(asks.length).toBe(2)
    })
})
