// MCP paint on a Flipbook (agent plan item 12): an agent draws a Flipbook
// frame by frame through the one paint tool. `frame: "new"` adds a blank
// frame after the active one and paints it; `frame: <index>` switches to that
// frame and paints it; no `frame` paints the active frame. Frame ops stay in
// the node (useFlipbookFrames.handleFlipbookAction) - paint asks it for them,
// so undo, the float gate and the frame activator behave as for a user.
// read_output on the Flipbook's Frames port returns every frame as one
// contact sheet, so the agent can see what it drew.
//
// Real board (NodeGraph + the flipbook session store), pixels read back from
// each frame's own canvas, never from the screen.

import React, { useCallback, useRef } from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll, advanceFrames, skip, missing } from "./framework"
import { View } from "../src/magerie-react"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, GraphCommandBridge, NodeGraphAction } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider, saveSettings, getDefaultSettings } from "../src/settings"
import { ContextMenuProvider } from "../src/components"
import { getFlipbookFrame, getFlipbookSessions, releaseAllFlipbookSessions, flipbookAssetId } from "../src/canvas"
import { executePaintRequest } from "../src/mcp/paint"
import type { PaintPacing } from "../src/mcp/paint"
import { createMCPContext, createMCPPipelineRefs } from "../src/mcp"
import { paintTool } from "../src/mcp/tools"
import type { PaintRequest, PaintResult, MCPAppRefs } from "../src/mcp/types"
import type { ImageArrayDesc } from "../src/image-array"
import { composeImageArraySheet } from "../src/image-array"
import { createGPUContext } from "../src/pipeline"

const emptyRegistry = new CommandRegistry<{}>()

let bridge: GraphCommandBridge | null = null
let graph: Graph | null = null
/** The Flipbook's frame list + active index as the node last published them
 *  (the flipbookOp action NodeGraph emits upward). */
let published: { frames: Array<{ id: string }>; activeFrame: number } | null = null

function Board({ actionLog, withImage }: { actionLog: ActionLog; withImage?: boolean }) {
    const initial = useRef<Graph>((() => {
        const fb = createGraphNode({ type: "flipbook", id: "fb1", x: 60, y: 40 })
        const nodes = [fb]
        if (withImage) nodes.push(createGraphNode({ type: "image", id: "img1", x: 420, y: 40 }))
        return { nodes, connections: [] }
    })()).current
    graph = initial
    const onAction = useCallback((a: NodeGraphAction) => {
        if (a.type === "flipbookOp" && a.nodeId === "fb1") published = { frames: a.frames, activeFrame: a.activeFrame }
    }, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <View style={{ width: 1200, height: 900 }}>
                            <NodeGraph initialGraph={initial} actionLog={actionLog} onAction={onAction} onBridgeReady={b => { if (b) bridge = b }} />
                        </View>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function mount(actionLog: ActionLog, withImage = false): GraphCommandBridge {
    bridge = null
    published = null
    mountTestHarness(<Board actionLog={actionLog} withImage={withImage} />)
    advanceFrames(3)
    flushAll()
    if (!bridge) throw new Error("board bridge not ready")
    return bridge
}

/** The frame ids in order: the node's published list, else its initial one. */
function frameIds(): string[] {
    if (published) return published.frames.map(f => f.id)
    const params = graph!.nodes.find(n => n.id === "fb1")!.params as { frames?: Array<{ id: string }> }
    return (params.frames ?? []).map(f => f.id)
}

/** Red pixels in a horizontal band [y0, y1) (fractions of the canvas) of a frame. */
function redInBand(frameId: string, y0: number, y1: number): number {
    const entry = getFlipbookFrame("fb1", frameId)
    if (!entry || !magerie.gpu?.readbackTexture) return -1
    const tex = entry.session.layerTextureId(entry.layerId)
    const rb = tex ? magerie.gpu.readbackTexture(tex) : null
    if (!rb) return -1
    let n = 0
    const r0 = Math.floor(y0 * rb.height)
    const r1 = Math.floor(y1 * rb.height)
    for (let y = r0; y < r1; y += 2) {
        for (let x = 0; x < rb.width; x += 2) {
            const i = (y * rb.width + x) * 4
            if (rb.data[i + 3] > 128 && rb.data[i] > 150 && rb.data[i + 1] < 90 && rb.data[i + 2] < 90) n++
        }
    }
    return n
}

/** A horizontal line across the canvas at fraction `fy` of its height. */
function lineAt(b: GraphCommandBridge, fy: number) {
    const t = b.getPaintTarget("fb1")!
    const y = t.texH * fy
    return { points: Array.from({ length: 20 }, (_, i) => ({ x: t.texW * (0.1 + 0.8 * i / 19), y })) }
}

/** A filled circle (a ball) centred at fractions (fx, fy). */
function ballAt(b: GraphCommandBridge, fx: number, fy: number) {
    const t = b.getPaintTarget("fb1")!
    const r = t.texW * 0.08
    return {
        fill: true,
        points: Array.from({ length: 24 }, (_, i) => ({
            x: t.texW * fx + r * Math.cos(i / 24 * Math.PI * 2),
            y: t.texH * fy + r * Math.sin(i / 24 * Math.PI * 2),
        })),
    }
}

function paint(b: GraphCommandBridge, req: Omit<PaintRequest, "nodeId"> & { nodeId?: string }): PaintResult {
    const out = executePaintRequest(graph!, b, { nodeId: "fb1", color: "#ff0000", size: 12, thumbnailSize: 0, ...req } as PaintRequest)
    if (out instanceof Promise) throw new Error("expected an instant call")
    advanceFrames(2)
    flushAll()
    return out
}

const ready = () => typeof magerie !== "undefined" && !!magerie.gpu && !!magerie.canvas

describe("MCP paint on a Flipbook (agent plan item 12)", () => {
    let actionLog: ActionLog
    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
        actionLog = new ActionLog()
    })

    test("no frame: the stroke lands on the active frame", () => {
        if (!ready()) return skip(missing("gpu", "canvas"))
        const b = mount(actionLog)
        const [f0] = frameIds()
        const r = paint(b, { strokes: [lineAt(b, 0.3)] })
        expect(`paint: ${r.ok ? "ok" : r.error}`).toBe("paint: ok")
        expect(r.frame).toEqual({ index: 0, count: 1, added: false })
        expect(redInBand(f0, 0.25, 0.35)).toBeGreaterThan(20)
    })

    test("frame \"new\" adds a blank frame after the active one and draws there; undo takes both back", () => {
        if (!ready()) return skip(missing("gpu", "canvas"))
        const b = mount(actionLog)
        paint(b, { strokes: [lineAt(b, 0.3)] })
        const r = paint(b, { frame: "new", strokes: [lineAt(b, 0.7)] })
        expect(`paint: ${r.ok ? "ok" : r.error}`).toBe("paint: ok")
        expect(r.frame).toEqual({ index: 1, count: 2, added: true })
        // One undo step for the frame, one for the stroke.
        expect(r.undoEntries).toBe(2)
        const [f0, f1] = frameIds()
        expect(published?.activeFrame).toBe(1)
        // The new frame is blank but for its own stroke; frame 0 is untouched.
        expect(redInBand(f1, 0.65, 0.75)).toBeGreaterThan(20)
        expect(redInBand(f1, 0.25, 0.35)).toBe(0)
        expect(redInBand(f0, 0.25, 0.35)).toBeGreaterThan(20)
        expect(redInBand(f0, 0.65, 0.75)).toBe(0)

        // undo_redo steps = undoEntries reverts the call: the frame goes away.
        for (let i = 0; i < (r.undoEntries ?? 0); i++) actionLog.undo()
        advanceFrames(2)
        flushAll()
        expect(frameIds().length).toBe(1)
        expect(redInBand(frameIds()[0], 0.25, 0.35)).toBeGreaterThan(20)
    })

    test("frame <index> switches to that frame and draws on it", () => {
        if (!ready()) return skip(missing("gpu", "canvas"))
        const b = mount(actionLog)
        paint(b, { strokes: [lineAt(b, 0.3)] })
        paint(b, { frame: "new", strokes: [lineAt(b, 0.5)] })
        const r = paint(b, { frame: 0, strokes: [lineAt(b, 0.8)] })
        expect(`paint: ${r.ok ? "ok" : r.error}`).toBe("paint: ok")
        expect(r.frame).toEqual({ index: 0, count: 2, added: false })
        // Switching frames is not an undo step.
        expect(r.undoEntries).toBe(1)
        expect(published?.activeFrame).toBe(0)
        const [f0, f1] = frameIds()
        expect(redInBand(f0, 0.75, 0.85)).toBeGreaterThan(20)
        expect(redInBand(f1, 0.75, 0.85)).toBe(0)
    })

    test("a bouncing ball: four frames, one ball each, lower then higher", () => {
        if (!ready()) return skip(missing("gpu", "canvas"))
        const b = mount(actionLog)
        const heights = [0.2, 0.45, 0.75, 0.45]
        heights.forEach((fy, i) => {
            const r = paint(b, { ...(i === 0 ? {} : { frame: "new" as const }), strokes: [ballAt(b, 0.5, fy)] })
            expect(`frame ${i}: ${r.ok ? "ok" : r.error}`).toBe(`frame ${i}: ok`)
        })
        const ids = frameIds()
        expect(ids.length).toBe(4)
        heights.forEach((fy, i) => {
            expect(`frame ${i} has its ball: ${redInBand(ids[i], fy - 0.04, fy + 0.04) > 20}`).toBe(`frame ${i} has its ball: true`)
            const others = heights.filter((h, j) => j !== i && Math.abs(h - fy) > 0.1)
            for (const h of others) {
                expect(`frame ${i} is clear at ${h}: ${redInBand(ids[i], h - 0.03, h + 0.03) === 0}`).toBe(`frame ${i} is clear at ${h}: true`)
            }
        })
    })

    test("a paced call adds its frame first, then draws over frames", async () => {
        if (!ready()) return skip(missing("gpu", "canvas"))
        const b = mount(actionLog)
        const queue: Array<() => void> = []
        let clock = 0
        const pacing: PaintPacing = { schedule: cb => { queue.push(cb) }, now: () => clock, speed: 1200 }
        const out = executePaintRequest(graph!, b, { nodeId: "fb1", color: "#ff0000", size: 12, thumbnailSize: 0, frame: "new", strokes: [lineAt(b, 0.5)] }, undefined, pacing)
        expect(out instanceof Promise).toBe(true)
        // The frame exists before the first dab.
        flushAll()
        expect(frameIds().length).toBe(2)
        let result: PaintResult | null = null
        void (out as Promise<PaintResult>).then(r => { result = r })
        for (let i = 0; i < 200 && !result; i++) {
            clock += 16
            for (const cb of queue.splice(0)) cb()
            advanceFrames(1)
            await Promise.resolve()
        }
        const r = result as PaintResult | null
        expect(r?.ok).toBe(true)
        expect(r?.paced).toBe(true)
        expect(r?.frame).toEqual({ index: 1, count: 2, added: true })
        expect(redInBand(frameIds()[1], 0.45, 0.55)).toBeGreaterThan(20)
    })

    test("refused before anything lands: a frame out of range, a flood, a frame on an Image node", () => {
        if (!ready()) return skip(missing("gpu", "canvas"))
        const b = mount(actionLog, true)
        const bad = paint(b, { frame: 3, strokes: [lineAt(b, 0.3)] })
        expect(bad.ok).toBe(false)
        expect(`${bad.error}`.includes("0..0")).toBe(true)
        const flood = paint(b, { strokes: [{ flood: { x: 10, y: 10 } }] })
        expect(flood.ok).toBe(false)
        expect(`${flood.error}`.includes("fill")).toBe(true)
        const onImage = executePaintRequest(graph!, b, { nodeId: "img1", frame: "new", strokes: [{ points: [{ x: 1, y: 1 }, { x: 5, y: 5 }] }] }) as PaintResult
        expect(onImage.ok).toBe(false)
        expect(`${onImage.error}`.includes("Flipbook")).toBe(true)
        // The refused calls left nothing: no frame, no undo entry...
        expect(frameIds().length).toBe(1)
        expect(actionLog.canUndo).toBe(false)
        // ...and that is not because the board is dead: a real paint lands.
        expect(paint(b, { strokes: [lineAt(b, 0.3)] }).ok).toBe(true)
        expect(actionLog.canUndo).toBe(true)
    })

    test("the paint TOOL (what an agent calls) takes frame and reports it", () => {
        if (!ready()) return skip(missing("gpu", "canvas"))
        const b = mount(actionLog)
        const refs: MCPAppRefs = {
            getGraph: () => graph!,
            getDocumentName: () => "t.mage", getFilePath: () => null, getIsDirty: () => false,
            dispatchAction: () => {},
            getBridge: () => b,
            pipeline: { getNodeOutput: () => null, execute: () => {} },
            undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
        }
        const ctx = createMCPContext(refs)
        const out = paintTool.handle({ nodeId: "fb1", frame: "new", color: "#ff0000", size: 12, strokes: [lineAt(b, 0.4)] }, ctx)
        if (out instanceof Promise) throw new Error("expected an instant call (no scheduler wired)")
        advanceFrames(2)
        flushAll()
        const sc = out.structuredContent as { ok?: boolean; frame?: unknown } | undefined
        expect(out.isError ?? false).toBe(false)
        expect(sc?.frame).toEqual({ index: 1, count: 2, added: true })
        expect(frameIds().length).toBe(2)
    })

    test("read_output on the Frames port returns every frame, as one contact sheet", () => {
        if (!ready()) return skip(missing("gpu", "canvas"))
        const b = mount(actionLog)
        const heights = [0.2, 0.5, 0.8]
        heights.forEach((fy, i) => paint(b, { ...(i === 0 ? {} : { frame: "new" as const }), strokes: [ballAt(b, 0.5, fy)] }))
        const ids = frameIds()
        const t = b.getPaintTarget("fb1")!
        const desc: ImageArrayDesc = { width: t.texW, height: t.texH, revision: 1, frames: ids.map(id => ({ canvas: { nodeId: "fb1", frameId: id } })) }
        // The sheet is released right after encoding, so read its pixels then.
        let sheet: { textureId: string; width: number; height: number; pixels: { width: number; height: number; data: Uint8Array } } | null = null
        const refs: MCPAppRefs = {
            getGraph: () => graph!,
            getDocumentName: () => "t.mage", getFilePath: () => null, getIsDirty: () => false,
            dispatchAction: () => {},
            getBridge: () => b,
            pipeline: {
                getNodeOutput: () => ({ type: "imageArray", descriptor: desc }),
                execute: () => {},
                // Record what read_output hands the encoder: the sheet texture.
                encodeThumbnail: (textureId, width, height) => {
                    sheet = { textureId, width, height, pixels: magerie.gpu!.readbackTexture(textureId)! }
                    return { base64: "x", mime: "image/jpeg" }
                },
                // The app's wiring (mcp/pipelineRefs.ts), verbatim.
                composeFrameSheet: (d, cell) => {
                    const gpu = createGPUContext()
                    return gpu ? composeImageArraySheet(d, { readAsset: () => null, gpu }, cell) : null
                },
                releaseTexture: (id) => { magerie.gpu!.releaseTexture(id) },
            },
            undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
        }
        const ctx = createMCPContext(refs)
        const snap = ctx.getNodeOutput("main", "fb1", "out-frames") as Record<string, unknown> | null
        expect(snap?.type).toBe("imageArray")
        const arr = snap?.imageArray as { frameCount: number; width: number; height: number; columns: number } | undefined
        expect(arr?.frameCount).toBe(3)
        expect((snap?.image as { thumbnail?: string } | undefined)?.thumbnail).toBe("x")
        // The sheet shows each frame's ball in its own cell (row-major).
        expect(sheet).not.toBe(null)
        const rb = (sheet as unknown as { pixels: { width: number; height: number; data: Uint8Array } }).pixels
        const cols = arr!.columns
        const cellW = rb.width / cols
        const cellH = cellW * t.texH / t.texW
        heights.forEach((fy, i) => {
            const cx = (i % cols) * cellW + cellW * 0.5
            const cy = Math.floor(i / cols) * cellH + cellH * fy
            const px = (Math.floor(cy) * rb.width + Math.floor(cx)) * 4
            expect(`cell ${i} ball red: ${rb.data[px] > 150 && rb.data[px + 1] < 90}`).toBe(`cell ${i} ball red: true`)
        })
    })
})

// A Flipbook's frame canvases exist only once its board has been shown; after
// an open, its frames are the document's assets until then (a Flipbook inside
// a Subgraph nobody entered).
describe("MCP read_output on a Flipbook whose board was never shown", () => {
    test("the contact sheet shows the saved frames, through the App's own refs", () => {
        const gpu = magerie.gpu
        if (!gpu?.encodeTextureToPng || !gpu.readbackTexture) return skip(missing("gpu-png-export", "readback"))
        releaseAllFlipbookSessions()
        const colors = [[1, 0, 0], [0, 0, 1]] as const
        const saved = new Map<string, ArrayBuffer>()
        colors.forEach(([r, g, b], i) => {
            const tex = gpu.createBlankTexture(32, 32, r, g, b, 1)
            const png = gpu.encodeTextureToPng(tex)
            gpu.releaseTexture(tex)
            if (png) saved.set(flipbookAssetId("fbN", `frame-${i}`), png.slice().buffer)
        })
        expect(saved.size).toBe(2)
        // Liveness for the gap: no canvas store for the node.
        expect(getFlipbookSessions("fbN") ? "store" : "no store").toBe("no store")
        // The document handle reads an asset by its id or its assets/ ref.
        const refs = createMCPPipelineRefs({} as never, () => null, () => {}, ref => saved.get(ref.startsWith("assets/") ? ref.slice("assets/".length) : ref) ?? null)
        const desc: ImageArrayDesc = { width: 32, height: 32, revision: 0, frames: [0, 1].map(i => ({ canvas: { nodeId: "fbN", frameId: `frame-${i}` } })) }
        const sheet = refs.composeFrameSheet!(desc, 32)
        expect(sheet ? "sheet" : "no sheet").toBe("sheet")
        const rb = gpu.readbackTexture(sheet!.textureId)!
        refs.releaseTexture!(sheet!.textureId)
        // Row-major cells, each its frame's colour (blank paper is white).
        const cellW = rb.width / sheet!.columns
        const at = (i: number) => {
            const x = Math.floor((i % sheet!.columns) * cellW + cellW / 2)
            const y = Math.floor(Math.floor(i / sheet!.columns) * cellW + cellW / 2)
            const p = (y * rb.width + x) * 4
            return [rb.data[p], rb.data[p + 1], rb.data[p + 2]]
        }
        expect(at(0)[0] > 200 && at(0)[2] < 60 ? "cell 0 red" : `cell 0 ${at(0).join(",")}`).toBe("cell 0 red")
        expect(at(1)[2] > 200 && at(1)[0] < 60 ? "cell 1 blue" : `cell 1 ${at(1).join(",")}`).toBe("cell 1 blue")
    })
})
