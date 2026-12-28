// #922 lane7 "brush regen". A pad stroke's graph write and its thumbnail save
// each re-rendered the board: presets keyed on every brush param (preview
// fields too), recorded-path effect bumped thumbnailVersion unconditionally.
// Pinned via the board's own dispatch (presets = exported brushes), against
// the same write to a non-brush node:
//  - pad stroke write, thumbnail write: one board render (the graph's), no
//    extra; the non-brush write renders none (#960: a commit only its node
//    shows renders that node), while a brush stays a kind the board reads
//    (paramCommit.ts BOARD_READ_KINDS);
//  - a preview stroke nothing recorded yet (un-entered subgraph) still
//    recorded from the graph;
//  - presets' key ignores the preview fields, follows the rest.
//
// The pad's replay (auto-preview regen, 16 ms a frame on Windows): after a
// stroke the node shows its live composite, so no replay until it shows the
// replay again (an edit, leaving paint mode); the saved thumbnail is what it
// shows. Real pad strokes; their commit waits out the board's post-lift
// settle, a requestAnimationFrame loop only forceRender runs.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, beforeEach, afterEach, drag, pointerSequence } from "./framework"
import { getRect, getText } from "./framework/utils"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import { createGraphNode, setRecordedBrushPath, clearRecordedBrushPath, getThumbnailVersion, getNodeGraphRenderCount } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import { brushNodesPresetKey } from "../src/brush-library"
import { createDocument } from "../src/document"
import type { BrushNodeParams, DocumentHandle } from "../src/document"
import { DocumentProvider } from "../src/context"
import { assetIdFromRef } from "../src/assets"
import { getPaintSession } from "../src/canvas"
import type { GraphContentAreaProps } from "../src/app/testing"

type PreviewStroke = NonNullable<BrushNodeParams["previewStroke"]>
type Dispatch = (action: NodeGraphAction) => void

const stroke = (id: string, shift: number): PreviewStroke => ({
    points: [0.1, 0.3, 0.5, 0.7, 0.9].map((x, i) => ({ x, y: 0.4 + shift + (i % 2) * 0.1, pressure: 0.8 })),
    sizeRatio: 0.06, aspect: 2, opacity: 1, strokeId: id,
})

function brushGraph(): Graph {
    const b1 = { ...createGraphNode({ type: "brush", id: "b1", x: 120, y: 120 }), exported: true }
    ;(b1.params as unknown as BrushNodeParams).previewStroke = stroke("s1", 0)
    return { nodes: [b1, createGraphNode({ type: "noise", id: "n1", x: 600, y: 120, params: { seed: 1 } })], connections: [] }
}

// Every NodeGraph call, a bailed-out one too (the probe text misses those).
const boardRenders = () => getNodeGraphRenderCount()

describe("a brush pad stroke and its thumbnail render the board once, no more (#922, #960)", () => {
    const dispatchRef: React.MutableRefObject<Dispatch | null> = { current: null }
    const appliedRef: React.MutableRefObject<Graph | null> = { current: null }

    beforeEach(() => {
        releaseBoard()
        mountTestHarness(<GraphContentAreaBoard graph={brushGraph()} activeTool="pointer" dispatchRef={dispatchRef} appliedRef={appliedRef} />)
        advanceFrames(3)
        flushAll()
    })
    afterEach(() => {
        clearRecordedBrushPath("b1")
        releaseBoard()
    })

    const appliedParams = (id = "b1") => appliedRef.current?.nodes.find(n => n.id === id)?.params as BrushNodeParams | undefined

    /** The board renders an action of its own takes, once every effect it
     *  set off ran. */
    function rendersOf(action: NodeGraphAction): number {
        const before = boardRenders()
        dispatchRef.current!(action)
        flushAll()
        advanceFrames(3)
        flushAll()
        return boardRenders() - before
    }

    /** A content write as the pad's pen-up and the thumbnail capture send it. */
    const write = (paramKey: string, value: unknown, nodeId = "b1"): NodeGraphAction =>
        ({ type: "paramChange", nodeId, paramKey, value, interim: false, transient: true, dirties: true })

    /** The same write to the noise node: what it costs the board when no
     *  brush is involved (none since #960), and the brush's write: the one
     *  render its graph takes, never the preset re-render #922 removed. */
    const BRUSH_WRITE_RENDERS = 1
    function baselineRenders(): number {
        const n = rendersOf(write("seed", 2, "n1"))
        // Liveness: the board applied it.
        expect((appliedParams("n1") as Record<string, unknown> | undefined)?.seed).toBe(2)
        expect(n).toBe(0)
        return BRUSH_WRITE_RENDERS
    }

    test("a pad stroke's graph write renders the board once, and a write to another node not at all", () => {
        const baseline = baselineRenders()
        // The pad records the path at pen-up, then writes it to the graph.
        const s2 = stroke("s2", 0.05)
        setRecordedBrushPath("b1", s2.points, s2.aspect, s2.sizeRatio, s2.opacity, s2.strokeId)
        const renders = rendersOf(write("previewStroke", s2))
        expect({ applied: appliedParams()?.previewStroke?.strokeId, renders }).toEqual({ applied: "s2", renders: baseline })
    })

    test("a thumbnail write renders the board once, and a write to another node not at all", () => {
        const baseline = baselineRenders()
        const renders = rendersOf(write("previewThumbnail", "assets/brush-thumb-b1.png"))
        expect({ applied: appliedParams()?.previewThumbnail, renders }).toEqual({ applied: "assets/brush-thumb-b1.png", renders: baseline })
    })

    test("a preview stroke nothing recorded yet is recorded from the graph", () => {
        const s3 = stroke("s3", 0.1)
        const before = getThumbnailVersion()
        rendersOf(write("previewStroke", s3))
        const recorded = getThumbnailVersion()
        // Recorded already: recording it again changes nothing.
        setRecordedBrushPath("b1", s3.points, s3.aspect, s3.sizeRatio, s3.opacity, s3.strokeId)
        expect({ applied: appliedParams()?.previewStroke?.strokeId, recorded: recorded > before, again: getThumbnailVersion() - recorded })
            .toEqual({ applied: "s3", recorded: true, again: 0 })
    })
})

describe("a pad stroke shows and saves what it painted (#922)", () => {
    const handles: DocumentHandle[] = []
    const files: string[] = []
    beforeEach(releaseBoard)
    afterEach(() => {
        clearRecordedBrushPath("pad")
        releaseBoard()
        for (const h of handles.splice(0)) h.close()
        for (const f of files.splice(0)) if (magerie.fs.exists(f)) magerie.fs.delete(f)
    })

    const replays = () => Number(getText("debug-brush-preview-version-pad"))
    // Advanced: its Size slider is the edit.
    const padGraph = (): Graph => ({ nodes: [createGraphNode({ type: "brush", id: "pad", x: 120, y: 120, params: { uiMode: "advanced" } })], connections: [] })
    const written = (actions: NodeGraphAction[], key: string): unknown[] =>
        actions.flatMap(a => a.type === "paramChange" && a.paramKey === key ? [a.value] : [])

    /** One frame as the app runs it: requestAnimationFrame callbacks fire
     *  only inside App::Update. */
    function frame(): void {
        magerie.forceRender()
        advanceFrames(1)
        flushAll()
    }

    /** The regen throttle reads wall time: let its 33 ms pass, then the
     *  timers it set. */
    function settle(): void {
        for (let i = 0; i < 4; i++) {
            const t0 = Date.now()
            while (Date.now() - t0 < 40) { /* wall time for the throttle */ }
            for (let f = 0; f < 4; f++) frame()
        }
    }

    function padPainted(): boolean {
        const tex = getPaintSession("pad")?.compositeTextureId
        const data = tex ? magerie.gpu?.readbackTexture(tex)?.data : undefined
        if (!data) return false
        const px = new Uint8Array(data)
        for (let i = 3; i < px.length; i += 4) if (px[i] !== 0) return true
        return false
    }

    /** A pen stroke across the pad, as the other board suites press, until
     *  its commit writes the graph (the settle ages on wall time), and how far
     *  it got: pixels on the pad, its path recorded at pen-up, the write. */
    function paintPad(actions: NodeGraphAction[]): { painted: boolean; recorded: boolean; wrote: boolean } {
        const r = getRect("playback-image-pad")
        const y = r.y + r.height / 2
        const x0 = r.x + r.width * 0.25, x1 = r.x + r.width * 0.75
        const pen = { pressure: 1, tiltX: 0.0001 }
        const v0 = getThumbnailVersion()
        pointerSequence([{ type: "down", x: x0, y, ...pen }])
        for (let i = 1; i <= 10; i++) {
            pointerSequence([{ type: "move", x: x0 + (x1 - x0) * i / 10, y, ...pen }])
        }
        pointerSequence([{ type: "up", x: x1, y, ...pen }])
        const writes = written(actions, "previewStroke").length
        const t0 = Date.now()
        while (written(actions, "previewStroke").length === writes && Date.now() - t0 < 2000) frame()
        const wrote = written(actions, "previewStroke").length > writes
        settle()
        return { painted: padPainted(), recorded: getThumbnailVersion() > v0, wrote }
    }

    const landed = { painted: true, recorded: true, wrote: true }

    test("the stroke replays nothing", () => {
        const actions: NodeGraphAction[] = []
        mountTestHarness(<GraphContentAreaBoard graph={padGraph()} onAction={a => actions.push(a)} />)
        settle()
        const before = replays()
        const stages = paintPad(actions)
        expect({ ...stages, replays: replays() - before }).toEqual({ ...landed, replays: 0 })
    })

    test("leaving paint mode replays it once", () => {
        const toolRef: React.MutableRefObject<((tool: GraphContentAreaProps["activeTool"]) => void) | null> = { current: null }
        const actions: NodeGraphAction[] = []
        mountTestHarness(<GraphContentAreaBoard graph={padGraph()} toolRef={toolRef} onAction={a => actions.push(a)} />)
        settle()
        const stages = paintPad(actions)
        const before = replays()
        toolRef.current!("pointer")
        settle()
        expect({ ...stages, replays: replays() - before }).toEqual({ ...landed, replays: 1 })
    })

    test("an edit after the stroke replays it", () => {
        const actions: NodeGraphAction[] = []
        mountTestHarness(<GraphContentAreaBoard graph={padGraph()} onAction={a => actions.push(a)} />)
        settle()
        const stages = paintPad(actions)
        const before = replays()
        const dragged = drag("brush-slider-size-pad", 60, 0)
        settle()
        expect({ ...stages, dragged, replayed: replays() > before }).toEqual({ ...landed, dragged: true, replayed: true })
    })

    test("the thumbnail it saves is the composite the node shows", () => {
        const path = magerie.fs.join(magerie.fs.tempDir, `magerie-pad-thumb-${Date.now()}.mage`)
        files.push(path)
        const doc = createDocument(path, "pad-thumb")
        if (!doc.ok) throw new Error(doc.error.message)
        handles.push(doc.value)
        const actions: NodeGraphAction[] = []
        mountTestHarness(
            <DocumentProvider handle={doc.value}>
                <GraphContentAreaBoard graph={padGraph()} onAction={a => actions.push(a)} />
            </DocumentProvider>,
        )
        settle()
        const stages = paintPad(actions)
        advanceFrames(50)   // the capture fires 600 ms after the stroke
        flushAll()
        const thumbs = written(actions, "previewThumbnail")
        const saved = thumbs.length > 0 ? doc.value.readAsset(assetIdFromRef(String(thumbs[thumbs.length - 1]))!) : null
        const shown = magerie.gpu!.encodeTextureToPng(getPaintSession("pad")!.compositeTextureId)
        // Liveness: the capture ran.
        expect({
            ...stages, captured: thumbs.length > 0,
            shown: !!saved && !!shown && saved.byteLength === shown.byteLength && new Uint8Array(saved).every((b, i) => b === shown[i]),
        }).toEqual({ ...landed, captured: true, shown: true })
    })
})

describe("the brush presets' key", () => {
    const params = (patch: Partial<BrushNodeParams>) => ({ ...(createGraphNode({ type: "brush", id: "k", x: 0, y: 0 }).params as unknown as BrushNodeParams), ...patch })
    const key = (patch: Partial<BrushNodeParams>) => brushNodesPresetKey([{ id: "k", params: params(patch), label: "Brush" }])

    test("ignores the preview fields and follows the rest", () => {
        const base = key({ previewStroke: stroke("a", 0) })
        expect({
            previewStroke: key({ previewStroke: stroke("b", 0.1) }) === base,
            previewThumbnail: key({ previewStroke: stroke("a", 0), previewThumbnail: "assets/t.png" }) === base,
            rotation: key({ previewStroke: stroke("a", 0), rotation: 77 }) === base,
        }).toEqual({ previewStroke: true, previewThumbnail: true, rotation: false })
    })
})
