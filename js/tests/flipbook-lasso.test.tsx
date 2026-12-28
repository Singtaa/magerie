// Flipbook lasso integration (#474): lasso select / V-move / Transform /
// Delete operate on the ACTIVE frame's canvas, geometry pinned to the
// paper letterbox (node minus chrome, contain-fit), undo reactivates the
// edited frame before replaying the texture swaps.
//
// Gotchas honored (from #469): flipbook sessions are created AFTER
// mountTestHarness (world reset); pixels asserted via readback, never
// data state.

import React, { useCallback, useRef, useState } from "react"
import {
    skip,
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    flushAll,
    advanceFrames,
    click,
    rightClick,
    elementExists,
    missing,
    pointerSequence,
} from "./framework"
import { View, Pressable } from "magerie-react"
import { ContextMenuProvider } from "../src/components"
import type { DesignTool } from "../src/components"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, ToolMode, NodeGraphAction } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import { getFlipbookFrame, getFlipbookSessions, releaseAllFlipbookSessions } from "../src/canvas"
import {
    makeNodeTransform,
    buildCanvasClipPolygon,
    buildPerNodeMasks,
    getClipPolygonsForSelection,
    isLassoPixelNodeType,
    type Selection,
} from "../src/lasso"
import type { GraphNode } from "../src/graph-model"
import { paintStrokeOnNode, paintStroke } from "./node-graph-utils"

// Geometry — the paper letterbox is the ONE box everything agrees on

function makeFlipbookNode(props: Partial<GraphNode> & { id: string; x: number; y: number }): GraphNode {
    return {
        id: props.id,
        type: "flipbook",
        x: props.x,
        y: props.y,
        label: "Flipbook",
        inputs: [],
        outputs: [],
        width: props.width ?? 280,
        height: props.height ?? 368,
        rotation: props.rotation,
        params: props.params ?? { width: 1024, height: 1024 },
        hidden: props.hidden,
        instanceOf: props.instanceOf,
    }
}

function rectSelection(x0: number, y0: number, x1: number, y1: number): Selection {
    return {
        version: 1,
        ops: [{
            type: "replace",
            polygon: [
                { x: x0, y: y0 },
                { x: x1, y: y0 },
                { x: x1, y: y1 },
                { x: x0, y: y1 },
            ],
        }],
    }
}

describe("Flipbook lasso geometry (#474)", () => {
    test("isLassoPixelNodeType accepts image + flipbook only", () => {
        expect(isLassoPixelNodeType("image")).toBe(true)
        expect(isLassoPixelNodeType("flipbook")).toBe(true)
        expect(isLassoPixelNodeType("brush")).toBe(false)
        expect(isLassoPixelNodeType("videoTimeline")).toBe(false)
        expect(isLassoPixelNodeType(undefined)).toBe(false)
    })

    test("makeNodeTransform contain-fits the canvas into the node MINUS chrome (non-default size)", () => {
        // 400x368 node, 1024^2 canvas: paintable area = 400x280, so the
        // contain scale is 280/1024 and the paper letterbox is centered
        // horizontally with 60px bars — NOT the full-rect fit an Image
        // node would get.
        const node = makeFlipbookNode({ id: "fb", x: 100, y: 50, width: 400, height: 368 })
        const t = makeNodeTransform(node, { w: 1024, h: 1024 })
        expect(t.scale).toBe(0.2734375) // 280/1024, exact
        expect(t.offsetX).toBe(60)
        expect(t.offsetY).toBe(0)
        // Rotation still pivots on the FULL display rect's centre.
        expect(t.centerX).toBe(200)
        expect(t.centerY).toBe(184)
    })

    test("clip polygon equals the paper letterbox in world coords", () => {
        const node = makeFlipbookNode({ id: "fb", x: 100, y: 50, width: 400, height: 368 })
        const poly = buildCanvasClipPolygon(node, { w: 1024, h: 1024 })
        expect(poly).toHaveLength(4)
        expect(poly[0]).toEqual({ x: 160, y: 50 })
        expect(poly[1]).toEqual({ x: 440, y: 50 })
        expect(poly[2]).toEqual({ x: 440, y: 330 })
        expect(poly[3]).toEqual({ x: 160, y: 330 })
    })

    test("getClipPolygonsForSelection includes flipbook, skips hidden + instances", () => {
        const sel = rectSelection(160, 50, 260, 150)
        const fb = makeFlipbookNode({ id: "fb", x: 100, y: 50, width: 400, height: 368 })
        const dims = () => ({ w: 1024, h: 1024 })
        expect(getClipPolygonsForSelection(sel, [fb], dims)).toHaveLength(1)
        const hidden = makeFlipbookNode({ id: "fbh", x: 100, y: 50, width: 400, height: 368, hidden: true })
        expect(getClipPolygonsForSelection(sel, [hidden], dims)).toHaveLength(0)
        const inst = makeFlipbookNode({ id: "fbi", x: 100, y: 50, width: 400, height: 368, instanceOf: "fb" })
        expect(getClipPolygonsForSelection(sel, [inst], dims)).toHaveLength(0)
    })

    test("buildPerNodeMasks maps a world rect through the paper letterbox into canvas pixels", () => {
        if (typeof magerie === "undefined" || !magerie.lasso?.rasterizeOpsToMask) return skip(missing("lasso"))
        const node = makeFlipbookNode({ id: "fb", x: 100, y: 50, width: 400, height: 368 })
        // World rect = top-left 100x100 of the paper (paper starts at
        // world (160, 50)) -> canvas [0..365.7]^2 at scale 280/1024.
        const sel = rectSelection(160, 50, 260, 150)
        const masks = buildPerNodeMasks(sel, [node], () => ({ w: 1024, h: 1024 }))
        expect(masks).toHaveLength(1)
        expect(masks[0].nodeId).toBe("fb")
        expect(masks[0].canvasW).toBe(1024)
        expect(masks[0].canvasH).toBe(1024)
        const at = (x: number, y: number) => masks[0].mask[y * 1024 + x]
        expect(at(100, 100)).toBe(255)  // deep inside the selection
        expect(at(300, 300)).toBe(255)  // still inside (< 365)
        expect(at(500, 500)).toBe(0)    // outside
        expect(at(100, 800)).toBe(0)    // outside (below)
    })
})

// End-to-end through NodeGraph

const emptyRegistry = new CommandRegistry<{}>()

function Harness({
    initialGraph, actionLog,
}: {
    initialGraph: Graph
    actionLog: ActionLog
}) {
    const [tool, setTool] = useState<ToolMode>("select")
    const [designTool, setDesignTool] = useState<DesignTool | null>(null)
    const [transformActive, setTransformActive] = useState(false)
    const exitIntentRef = useRef<"cancel" | "commit">("cancel")
    const handleAction = useCallback((_a: NodeGraphAction) => {}, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                            <Pressable testID="set-tool-select" onPress={() => setTool("select")}>
                                <View style={{ width: 1, height: 1 }} />
                            </Pressable>
                            <Pressable testID="set-tool-brush" onPress={() => setTool("brush")}>
                                <View style={{ width: 1, height: 1 }} />
                            </Pressable>
                            <Pressable testID="set-design-lasso" onPress={() => setDesignTool("lasso")}>
                                <View style={{ width: 1, height: 1 }} />
                            </Pressable>
                            <Pressable testID="set-design-none" onPress={() => setDesignTool(null)}>
                                <View style={{ width: 1, height: 1 }} />
                            </Pressable>
                            <Pressable testID="enter-transform" onPress={() => { exitIntentRef.current = "cancel"; setTransformActive(true) }}>
                                <View style={{ width: 1, height: 1 }} />
                            </Pressable>
                            <Pressable testID="commit-transform" onPress={() => { exitIntentRef.current = "commit"; setTransformActive(false) }}>
                                <View style={{ width: 1, height: 1 }} />
                            </Pressable>
                            <View style={{ flex: 1 }}>
                                <NodeGraph
                                    initialGraph={initialGraph}
                                    actionLog={actionLog}
                                    toolMode={tool}
                                    activeDesignTool={designTool}
                                    lassoTransformActive={transformActive}
                                    getLassoTransformExitIntent={() => exitIntentRef.current}
                                    onAction={handleAction}
                                />
                            </View>
                        </View>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function makeFlipbookGraph(): Graph {
    const node = createGraphNode({ type: "flipbook", id: "fb1", x: 300, y: 150 })
    return { nodes: [node], connections: [] }
}

function frameIds(): string[] {
    const store = getFlipbookSessions("fb1")
    return store ? [...store.frames.keys()] : []
}

function activeFrameId(): string | null {
    return getFlipbookSessions("fb1")?.activeFrameId ?? null
}

function readFramePixel(frameId: string, fx: number, fy: number): { r: number; g: number; b: number; a: number } | null {
    const entry = getFlipbookFrame("fb1", frameId)
    if (!entry || !magerie.gpu?.readbackTexture) return null
    const tex = entry.session.layerTextureId(entry.layerId)
    if (!tex || !magerie.gpu.hasTexture(tex)) return null
    const rb = magerie.gpu.readbackTexture(tex)
    if (!rb) return null
    const x = Math.min(rb.width - 1, Math.max(0, Math.floor(fx * rb.width)))
    const y = Math.min(rb.height - 1, Math.max(0, Math.floor(fy * rb.height)))
    const i = (y * rb.width + x) * 4
    return { r: rb.data[i], g: rb.data[i + 1], b: rb.data[i + 2], a: rb.data[i + 3] }
}

/** Where on a frame anything is painted: the count of pixels with alpha and
 *  their bounding box in canvas px, or why it could not be read. For a red's
 *  message: "nothing anywhere" and "painted, but elsewhere" are different bugs. */
function paintedSummary(frameId: string): string {
    const entry = getFlipbookFrame("fb1", frameId)
    if (!entry) return `no frame ${frameId}`
    const tex = entry.session.layerTextureId(entry.layerId)
    const rb = tex && magerie.gpu?.hasTexture(tex) ? magerie.gpu.readbackTexture(tex) : null
    if (!rb) return "no readback"
    let n = 0, x0 = rb.width, y0 = rb.height, x1 = -1, y1 = -1
    for (let y = 0; y < rb.height; y++) {
        for (let x = 0; x < rb.width; x++) {
            if (rb.data[(y * rb.width + x) * 4 + 3] === 0) continue
            n++
            if (x < x0) x0 = x
            if (y < y0) y0 = y
            if (x > x1) x1 = x
            if (y > y1) y1 = y
        }
    }
    return n === 0 ? "nothing painted anywhere" : `${n} px painted in [${x0},${y0}]-[${x1},${y1}]`
}

function nodeRect(): { x: number; y: number; width: number; height: number } {
    const el = magerie.findElementByTestId("node-fb1")
    if (!el) throw new Error("node-fb1 not found")
    return el.getScreenRect()
}

/** Default 280x368 node: paintable area 280x280, canvas 1024^2, scale
 *  280/1024, letterbox offsets (0, 0). Node-centre stroke lands at
 *  texture (0.5, 0.657) — the C1 spot the #469 tests pinned. */
const SCALE = 280 / 1024
const C1 = { fx: 0.5, fy: 0.657 }

function dragLasso(points: ReadonlyArray<[number, number]>): void {
    pointerSequence([{ type: "down", x: points[0][0], y: points[0][1] }])
    for (let i = 1; i < points.length; ++i) {
        pointerSequence([{ type: "move", x: points[i][0], y: points[i][1] }])
    }
    const last = points[points.length - 1]
    pointerSequence([{ type: "up", x: last[0], y: last[1] }])
    advanceFrames(2)
}

/** Paint the pinned centre stroke on the active frame (brush mode). */
function paintCenterStroke(): void {
    click("set-tool-brush")
    flushAll()
    paintStrokeOnNode("fb1", 10, 0, { steps: 2 })
    advanceFrames(3)
    click("set-tool-select")
    flushAll()
}

/** Duplicate the active (first) frame via the thumb context menu — the
 *  new frame becomes active with the same pixels. */
function duplicateFirstFrame(): void {
    rightClick("flipbook-thumb-fb1-0")
    advanceFrames(2)
    click("context-menu-item-0") // Duplicate Frame
    advanceFrames(3)
}

/** Draw a rect lasso around the centre stroke: node-local
 *  (110, 154)..(170, 214), fully containing the C1 stroke's extent. */
function lassoAroundCenter(): void {
    click("set-design-lasso")
    flushAll()
    const r = nodeRect()
    dragLasso([
        [r.x + 110, r.y + 154],
        [r.x + 170, r.y + 154],
        [r.x + 170, r.y + 214],
        [r.x + 110, r.y + 214],
    ])
    click("set-design-none")
    flushAll()
}

describe("Flipbook lasso e2e (#474)", () => {
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
        actionLog = new ActionLog()
    })

    test("Delete erases the selection on the ACTIVE frame only; undo reactivates + restores it", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)

        const [frame1] = frameIds()
        paintCenterStroke()
        expect(readFramePixel(frame1, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
        duplicateFirstFrame()
        const frame2 = frameIds().find(id => id !== frame1)!
        expect(activeFrameId()).toBe(frame2)
        expect(readFramePixel(frame2, C1.fx, C1.fy)!.a).toBeGreaterThan(0)

        lassoAroundCenter()
        const revBefore = getFlipbookSessions("fb1")!.contentRevision

        magerie.injectKey("Backspace", "Backspace")
        flushAll()
        advanceFrames(2)

        // Active frame (2) erased; frame 1 untouched; content revision
        // moved (the bake-stale signal for lasso mutations).
        expect(readFramePixel(frame2, C1.fx, C1.fy)!.a).toBe(0)
        expect(readFramePixel(frame1, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
        expect(getFlipbookSessions("fb1")!.contentRevision).toBeGreaterThan(revBefore)

        // Flip away, then undo: the v-drag action must reactivate frame 2
        // BEFORE walking the swaps (the buildPaintAction frame-capture
        // contract), so the pixels land back on the right canvas.
        click("flipbook-thumb-fb1-0")
        advanceFrames(2)
        expect(activeFrameId()).toBe(frame1)

        actionLog.undo()
        advanceFrames(3)
        expect(activeFrameId()).toBe(frame2)
        expect(readFramePixel(frame2, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
        expect(readFramePixel(frame1, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
    })

    test("V-drag moves the selected pixels on the active frame; other frame untouched; undo round-trips", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)

        const [frame1] = frameIds()
        paintCenterStroke()
        duplicateFirstFrame()
        const frame2 = frameIds().find(id => id !== frame1)!

        lassoAroundCenter()

        // Drag from the stroke centre by +60 world px. 60 world px is
        // ~219 canvas px at scale 280/1024 -> the moved stroke's centre
        // sits near fx 0.714.
        const r = nodeRect()
        const start = { x: r.x + 140, y: r.y + 184 }
        pointerSequence([{ type: "down", x: start.x, y: start.y }])
        pointerSequence([{ type: "move", x: start.x + 30, y: start.y }])
        advanceFrames(1)
        // Mid-drag: the floating piece renders on the flipbook body,
        // clipped to the paper rect.
        expect(elementExists("floating-overlay-clip-fb1")).toBe(true)
        pointerSequence([{ type: "move", x: start.x + 60, y: start.y }])
        pointerSequence([{ type: "up", x: start.x + 60, y: start.y }])
        advanceFrames(3)

        const movedFx = C1.fx + (60 / SCALE) / 1024
        expect(readFramePixel(frame2, C1.fx, C1.fy)!.a).toBe(0)
        expect(readFramePixel(frame2, movedFx, C1.fy)!.a).toBeGreaterThan(0)
        // Frame 1 untouched at both spots.
        expect(readFramePixel(frame1, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
        expect(readFramePixel(frame1, movedFx, C1.fy)!.a).toBe(0)

        // Flip away, undo: frame 2 reactivates, pixels return to the
        // original spot (single v-drag action restores pixels + selection).
        click("flipbook-thumb-fb1-0")
        advanceFrames(2)
        actionLog.undo()
        advanceFrames(3)
        expect(activeFrameId()).toBe(frame2)
        expect(readFramePixel(frame2, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
        expect(readFramePixel(frame2, movedFx, C1.fy)!.a).toBe(0)
    })

    test("Transform enter cuts the frame pixels, commit restores them (identity round-trip)", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)

        const [frame1] = frameIds()
        paintCenterStroke()
        lassoAroundCenter()

        click("enter-transform")
        advanceFrames(3)
        expect(elementExists("lasso-transform-overlay")).toBe(true)
        // Pixels lifted OFF the frame (cut) and shown as a floating piece
        // clipped to the paper rect.
        expect(elementExists("floating-overlay-clip-fb1")).toBe(true)
        expect(readFramePixel(frame1, C1.fx, C1.fy)!.a).toBe(0)

        click("commit-transform")
        advanceFrames(3)
        // Identity transform: the piece bakes back where it was lifted.
        expect(readFramePixel(frame1, C1.fx, C1.fy)!.a).toBeGreaterThan(0)

        // Undo walks the gesture's single history-carrying install entry.
        actionLog.undo()
        advanceFrames(3)
        expect(readFramePixel(frame1, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
    })

    test("brush strokes clip to the lasso selection on a flipbook frame", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)

        const [frame1] = frameIds()

        // Selection = left band of the paper, node-local (20..140, 154..214).
        click("set-design-lasso")
        flushAll()
        const r = nodeRect()
        dragLasso([
            [r.x + 20, r.y + 154],
            [r.x + 140, r.y + 154],
            [r.x + 140, r.y + 214],
            [r.x + 20, r.y + 214],
        ])
        click("set-design-none")
        flushAll()

        // Stroke crosses the selection's right edge (local x 140): from
        // (80, 184) to (200, 184).
        click("set-tool-brush")
        flushAll()
        paintStroke(r.x + 80, r.y + 184, r.x + 200, r.y + 184, { steps: 6 })
        advanceFrames(3)

        // Inside the selection: painted. Past the edge: clipped.
        const insideFx = 100 / SCALE / 1024   // local x 100 -> canvas ~366
        const outsideFx = 190 / SCALE / 1024  // local x 190 -> canvas ~695
        // A red here has been seen only off this machine's runs (a bare
        // "Expected 0 to be greater than 0"), so it names what state it met.
        const inside = readFramePixel(frame1, insideFx, C1.fy)
        expect(inside !== null && inside.a > 0 ? "painted inside"
            : `nothing inside the selection: inside ${JSON.stringify(inside)}; ${paintedSummary(frame1)}; `
              + `frames ${frameIds().length}, active ${activeFrameId() === frame1 ? "frame1" : String(activeFrameId())}; `
              + `node ${JSON.stringify(nodeRect())} vs mount ${JSON.stringify(r)}; `
              + `actions [${actionLog.getActions().map(a => a.kind).join(", ")}]`).toBe("painted inside")
        expect(readFramePixel(frame1, outsideFx, C1.fy)!.a).toBe(0)
    })
})
