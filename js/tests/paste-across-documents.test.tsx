// A copy pasted into ANOTHER document keeps its paint (#894 sweep).
//
// File > Open keeps the clipboard and closes the source document first:
// applyOpenedDocument empties the pipeline and purges every old node's
// instance state (the layers' paint textures), and restoreFlipbookFrames
// releases every Flipbook session. A paste that clones the source's live
// state then finds nothing, and the copy arrives blank.
//
// Cmd+C now keeps the pixels themselves (app/clipboardPaint): a GPU copy
// within a budget, PNG bytes encoded off the main thread past it. So a copy
// is a snapshot, in the same document too.
//
// The board's own copy and paste through its command bridge, the App's own
// handler (useGraphPipelineSync), and the App's own open
// (applyOpenedDocument) of a second document from disk in between.

import React, { useEffect, useRef, useState } from "react"
import { describe, test, expect, skip, afterEach, mountTestHarness, flushAll, advanceFrames, wallSleep, missing } from "./framework"
import { pipelineSyncTestOptions } from "./test-helpers"
import { NodeGraphWithProviders, selectNode } from "./node-graph-utils"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import { useGraphPipelineSync, applyOpenedDocument, restoreCanvasData, clearClipboardPaint, clipboardPaintStats } from "../src/app"
import { _setClipboardPaintGpuBudgetForTests } from "../src/app/testing"
import type { ApplyOpenedDocumentActions } from "../src/app"
import { createGraphNode, applyGraphAction } from "../src/node-graph"
import type { Graph, GraphNode, NodeGraphAction, GraphCommandBridge } from "../src/node-graph"
import { createDefaultFlipbookParams, getNodeRegistry } from "../src/nodes"
import { createDocument, openDocumentForEdit } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getFlipbookFrame, ensureFlipbookFrame, peekPendingFlipbookFrameBytes, releaseAllFlipbookSessions, clearPendingFlipbookFrames } from "../src/canvas"

const SIZE = 32
// Channels 0..1 into the GPU, read back as bytes; no default is this colour.
const PAINT = [10, 200, 30]
const PAINT_RGB = PAINT.join(",")

interface Api {
    pipe: ReturnType<typeof usePipeline>
    graphRef: { current: Graph }
    bridge: () => GraphCommandBridge
    log: NodeGraphAction[]
    open: (path: string) => DocumentHandle
}

function Board({ initial, onReady }: { initial: Graph; onReady: (api: Api) => void }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const graphRef = useRef<Graph>(initial)
    const [doc, setDoc] = useState<{ key: number; graph: Graph }>({ key: 1, graph: initial })
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    const logRef = useRef<NodeGraphAction[]>([])
    const docHandleRef = useRef<DocumentHandle | null>(null)
    const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)
    const noop = () => {}
    const sync = useGraphPipelineSync(pipelineSyncTestOptions({ graphRef, pipe, dispatchGraphActionRef, docHandleRef, documentKey: doc.key }))
    dispatchGraphActionRef.current = sync.handleAction
    const syncRef = useRef(sync)
    syncRef.current = sync

    // File > Open as the App wires it (index.tsx documentApplyActions).
    const open = (path: string): DocumentHandle => {
        const opened = openDocumentForEdit(path, getNodeRegistry())
        if (!opened.ok) throw new Error(`cannot open ${path}`)
        const handle = opened.value
        docHandleRef.current = handle
        let next: Graph | null = null
        const actions: ApplyOpenedDocumentActions = {
            updateGraphRef: (g) => { graphRef.current = g; next = g },
            setDocumentName: noop, setFilePath: noop, setIsDirty: noop,
            setInitialView: noop, openSubgraphPath: noop,
            bumpDocumentKey: () => setDoc(d => ({ key: d.key + 1, graph: next ?? d.graph })),
            purgeRemovedInstanceStates: () => pipe.purgeRemovedInstanceStates(),
            setPipelineGraph: (nodes, conns) => syncRef.current.setPipelineGraph(nodes, conns),
            restoreCanvasData: (md) => restoreCanvasData(md, pipe.setNodeInstanceState, (id) => pipe.engine.invalidateNodeOutput(id)),
            addRecentDocument: noop, setInitialBrushSlotIds: noop, seedActionBar: noop,
            get documentHandle() { return handle },
        }
        applyOpenedDocument(handle.document, path, actions)
        setDoc(d => ({ key: d.key, graph: next ?? d.graph }))
        return handle
    }

    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        sync.setPipelineGraph(toExecutableNodes(initial.nodes), initial.connections)
        onReady({ pipe, graphRef, bridge: () => bridgeRef.current!, log: logRef.current, open })
    })
    return <NodeGraphWithProviders key={doc.key} initialGraph={doc.graph} activeDesignTool={null}
        getNodeInstanceState={pipe.getNodeInstanceState}
        onAction={(a) => {
            // History first, then the App, as GraphContentArea does.
            graphRef.current = applyGraphAction(graphRef.current, a)
            logRef.current.push(a)
            syncRef.current.handleAction(a)
        }}
        onBridgeReady={(b) => { if (b) bridgeRef.current = b }} />
}

function mount(initial: Graph): Api {
    let api: Api | null = null
    mountTestHarness(<Board initial={initial} onReady={(a) => { api = a }} />)
    advanceFrames(3)
    flushAll()
    if (!api) throw new Error("harness")
    return api
}

/** A closed document on disk holding `nodes`. */
function writeDocument(nodes: GraphNode[]): string {
    const path = `${magerie.fs!.tempDir}/paste-across-${Date.now()}-${Math.floor(Math.random() * 1e6)}.mage`
    const created = createDocument(path, "Other")
    if (!created.ok) throw new Error(`cannot create ${path}`)
    created.value.updateGraph({ nodes: nodes as never, connections: [], annotations: [] } as never)
    expect(created.value.save().ok).toBe(true)
    created.value.close()
    return path
}

function rgbOf(textureId: string | undefined): string {
    if (!textureId) return "no texture"
    const rb = magerie.gpu!.readbackTexture(textureId)
    if (!rb) return "no readback"
    const p = (Math.floor(rb.height / 2) * rb.width + Math.floor(rb.width / 2)) * 4
    return `${rb.data[p]},${rb.data[p + 1]},${rb.data[p + 2]}`
}

const filled = (rgb: number[], size = SIZE) => magerie.gpu!.createBlankTexture(size, size, rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, 1)
const painted = () => filled(PAINT)

/** Paint a Flipbook frame one flat colour. */
function paintFrame(nodeId: string, frameId: string, rgb: number[], size: number): void {
    const entry = ensureFlipbookFrame(nodeId, frameId)
    if (!entry) throw new Error(`no canvas for ${nodeId}/${frameId}`)
    const tex = filled(rgb, size)
    entry.session.setActiveLayer(entry.layerId)
    entry.session.replaceCanvas(tex)
    magerie.gpu!.releaseTexture(tex)
}

/** A frame's pixels: its parked bytes if it has any (what its session gets
 *  when made), else its session's layer. */
function frameRgb(nodeId: string, frameId: string): string {
    const bytes = peekPendingFlipbookFrameBytes(nodeId, frameId)
    if (bytes) {
        const decoded = magerie.gpu!.loadImageFromBytes(bytes)
        if (!decoded) return "bytes that do not decode"
        const rgb = rgbOf(decoded.textureId)
        magerie.gpu!.releaseTexture(decoded.textureId)
        return rgb
    }
    const frame = getFlipbookFrame(nodeId, frameId)
    return frame ? rgbOf(frame.session.layerTextureId(frame.layerId)) : "no frame"
}

async function encodesLanded(): Promise<void> {
    const start = Date.now()
    while (clipboardPaintStats().encoding > 0 && Date.now() - start < 5000) {
        advanceFrames(1)
        await wallSleep(5)
    }
}
const pastedOfType = (api: Api, type: string, notId: string) =>
    api.log.filter((a): a is Extract<NodeGraphAction, { type: "addNode" }> => a.type === "addNode")
        .map(a => a.node).find(n => n.type === type && n.id !== notId)

/** Copy `id` on this board, open `other`, paste on the board that opens. */
function copyOpenPaste(api: Api, id: string, other: string, beforePaste?: () => void): DocumentHandle {
    expect(selectNode(id)).toBe(true)
    api.bridge().copy()
    const handle = api.open(other)
    flushAll()
    advanceFrames(3)
    flushAll()
    // Liveness: the other document is on the board, the source is gone.
    expect(api.graphRef.current.nodes.some(n => n.id === id) ? "source still open" : "other document open").toBe("other document open")
    beforePaste?.()
    api.bridge().paste()
    flushAll()
    advanceFrames(3)
    return handle
}

describe("a copy pasted into another document keeps its paint", () => {
    afterEach(() => {
        _setClipboardPaintGpuBudgetForTests(null)
        clearClipboardPaint()
        releaseAllFlipbookSessions()
        clearPendingFlipbookFrames()
    })

    test("a painted Image: the copy has the original's pixels", () => {
        if (!magerie.gpu || !magerie.fs) return skip(missing("gpu", "fs"))
        const img = createGraphNode({ type: "image", id: "img-a", x: 200, y: 150, params: { canvasWidth: SIZE, canvasHeight: SIZE } })
        const layer = (img.params as { layers: Array<{ id: string }> }).layers[0].id
        const api = mount({ nodes: [img], connections: [] })
        api.pipe.setNodeInstanceState("img-a", `paintCanvasTextureId:${layer}`, painted())
        expect("original " + rgbOf(api.pipe.getNodeInstanceState<string>("img-a", `paintCanvasTextureId:${layer}`))).toBe("original " + PAINT_RGB)

        const other = writeDocument([createGraphNode({ type: "image", id: "img-b", x: 0, y: 0 })])
        let handle: DocumentHandle | null = null
        try {
            handle = copyOpenPaste(api, "img-a", other)
            const copy = pastedOfType(api, "image", "img-a")
            expect(!!copy).toBe(true)
            const copyLayer = (copy!.params as { layers: Array<{ id: string }> }).layers[0].id
            expect("copy " + rgbOf(api.pipe.getNodeInstanceState<string>(copy!.id, `paintCanvasTextureId:${copyLayer}`))).toBe("copy " + PAINT_RGB)
        } finally {
            handle?.close()
            magerie.fs.delete(other)
        }
    })

    test("a painted Flipbook: each frame of the copy has the original's pixels", () => {
        if (!magerie.gpu?.encodeTextureToPng || !magerie.canvas || !magerie.fs) return skip(missing("gpu", "canvas", "fs"))
        const fb = createGraphNode({
            type: "flipbook", id: "fb-a", x: 200, y: 150,
            params: { ...createDefaultFlipbookParams(), width: SIZE, height: SIZE, frames: [{ id: "f-a", hold: 1 }] },
        })
        const api = mount({ nodes: [fb], connections: [] })
        const entry = getFlipbookFrame("fb-a", "f-a")
        if (!entry) throw new Error("no frame canvas")
        const tex = painted()
        entry.session.setActiveLayer(entry.layerId)
        entry.session.replaceCanvas(tex)
        magerie.gpu.releaseTexture(tex)
        expect("original " + rgbOf(entry.session.layerTextureId(entry.layerId))).toBe("original " + PAINT_RGB)

        const other = writeDocument([createGraphNode({ type: "image", id: "img-b", x: 0, y: 0 })])
        let handle: DocumentHandle | null = null
        try {
            handle = copyOpenPaste(api, "fb-a", other)
            const copy = pastedOfType(api, "flipbook", "fb-a")
            expect(!!copy).toBe(true)
            const frame = getFlipbookFrame(copy!.id, "f-a")
            expect("copy " + (frame ? rgbOf(frame.session.layerTextureId(frame.layerId)) : "no frame")).toBe("copy " + PAINT_RGB)
        } finally {
            handle?.close()
            magerie.fs.delete(other)
        }
    })

    test("a copy is a snapshot: paint after Cmd+C does not reach the paste", () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        const img = createGraphNode({ type: "image", id: "img-snap", x: 200, y: 150, params: { canvasWidth: SIZE, canvasHeight: SIZE } })
        const layer = (img.params as { layers: Array<{ id: string }> }).layers[0].id
        const key = `paintCanvasTextureId:${layer}`
        const api = mount({ nodes: [img], connections: [] })
        api.pipe.setNodeInstanceState("img-snap", key, painted())
        expect(selectNode("img-snap")).toBe(true)
        api.bridge().copy()
        const later = [200, 40, 90]
        api.pipe.setNodeInstanceState("img-snap", key, filled(later))
        // Liveness: the original now shows the later paint.
        expect("original " + rgbOf(api.pipe.getNodeInstanceState<string>("img-snap", key))).toBe("original " + later.join(","))

        api.bridge().paste()
        flushAll()
        advanceFrames(3)
        const copy = pastedOfType(api, "image", "img-snap")
        expect(!!copy).toBe(true)
        const copyLayer = (copy!.params as { layers: Array<{ id: string }> }).layers[0].id
        expect("copy " + rgbOf(api.pipe.getNodeInstanceState<string>(copy!.id, `paintCanvasTextureId:${copyLayer}`))).toBe("copy " + PAINT_RGB)
    })

    test("over the GPU budget: the rest are PNG bytes, Cmd+C stays quick; copy, open, paste at once: every frame", async () => {
        if (!magerie.gpu?.encodeTextureToPng || !magerie.canvas?.encodePngFromTexture || !magerie.fs) return skip(missing("gpu", "canvas-encode", "fs"))
        const FRAME = 512
        const frameBytes = FRAME * FRAME * 4
        const ids = ["f-0", "f-1", "f-2", "f-3", "f-4", "f-5"]
        const colours = ids.map((_, i) => [10 + 40 * i, 200 - 30 * i, 30 + 20 * i])
        const fb = createGraphNode({
            type: "flipbook", id: "fb-big", x: 200, y: 150,
            params: { ...createDefaultFlipbookParams(), width: FRAME, height: FRAME, frames: ids.map(id => ({ id, hold: 1 })) },
        })
        const api = mount({ nodes: [fb], connections: [] })
        ids.forEach((id, i) => paintFrame("fb-big", id, colours[i], FRAME))
        expect("original " + frameRgb("fb-big", "f-5")).toBe("original " + colours[5].join(","))

        // Two frames fit; four go to PNG.
        _setClipboardPaintGpuBudgetForTests(2 * frameBytes)
        expect(selectNode("fb-big")).toBe(true)
        const t0 = Date.now()
        api.bridge().copy()
        const copyMs = Date.now() - t0
        const atCopy = clipboardPaintStats()
        expect(`gpu ${atCopy.gpuBytes}, encoding ${atCopy.encoding}, frames ${atCopy.frames}`)
            .toBe(`gpu ${2 * frameBytes}, encoding 4, frames 6`)
        await encodesLanded()
        const landed = clipboardPaintStats()
        expect(`encoding ${landed.encoding}`).toBe("encoding 0")
        expect(landed.cpuBytes > 0 && landed.cpuBytes < 4 * frameBytes ? "PNG bytes held" : `cpu bytes ${landed.cpuBytes}`).toBe("PNG bytes held")
        // Cmd+C queues the work; it never waits for it.
        expect(copyMs < 100 ? "quick" : `Cmd+C took ${copyMs} ms`).toBe("quick")

        const other = writeDocument([createGraphNode({ type: "image", id: "img-b", x: 0, y: 0 })])
        let handle: DocumentHandle | null = null
        try {
            // A fresh copy, the open, and the paste with its encodes still
            // running: the paste waits for them, the source is gone.
            handle = copyOpenPaste(api, "fb-big", other, () => {
                expect(`encoding at the paste ${clipboardPaintStats().encoding}`).toBe("encoding at the paste 4")
                expect(getFlipbookFrame("fb-big", "f-5") ? "source frame alive" : "source released").toBe("source released")
            })
            expect(`encoding after the paste ${clipboardPaintStats().encoding}`).toBe("encoding after the paste 0")
            const copy = pastedOfType(api, "flipbook", "fb-big")
            expect(!!copy).toBe(true)
            const got = ids.map(id => frameRgb(copy!.id, id)).join(" | ")
            expect("copy " + got).toBe("copy " + colours.map(c => c.join(",")).join(" | "))
        } finally {
            handle?.close()
            magerie.fs.delete(other)
        }
    })

    test("a paste before the encodes land waits for them", () => {
        if (!magerie.gpu?.encodeTextureToPng || !magerie.canvas?.encodePngFromTexture) return skip(missing("gpu", "canvas-encode"))
        const fb = createGraphNode({
            type: "flipbook", id: "fb-soon", x: 200, y: 150,
            params: { ...createDefaultFlipbookParams(), width: SIZE, height: SIZE, frames: [{ id: "f-a", hold: 1 }] },
        })
        const api = mount({ nodes: [fb], connections: [] })
        paintFrame("fb-soon", "f-a", PAINT, SIZE)
        _setClipboardPaintGpuBudgetForTests(0)
        expect(selectNode("fb-soon")).toBe(true)
        api.bridge().copy()
        // Liveness: the frame's encode is still running at the paste.
        expect(`encoding ${clipboardPaintStats().encoding}`).toBe("encoding 1")
        api.bridge().paste()
        flushAll()
        advanceFrames(3)
        expect(`encoding after the paste ${clipboardPaintStats().encoding}`).toBe("encoding after the paste 0")
        const copy = pastedOfType(api, "flipbook", "fb-soon")
        expect(!!copy).toBe(true)
        expect("copy " + frameRgb(copy!.id, "f-a")).toBe("copy " + PAINT_RGB)
    })
})
