// Flipbook undo/redo regressions (flipbook redo review, 2026-07-27).
//
// Pins the fixes for "many Cmd+Z then Cmd+Shift+Z restores nothing":
//   1. A cancelled lasso Transform leaves the frame canvas's undo/redo
//      stacks EXACTLY as they were (the cancel used to push a history
//      entry, clearing the canvas redo stack while the ActionLog's redo
//      land survived — redo silently dead, strokes unrecoverable).
//   2. A committed Transform records ONE canvas entry per touched node
//      (cut is history-free; the install snapshots pre-gesture pixels).
//   3. Frame flips / frame ops / Cmd+D are blocked while pixels float
//      (`.` past the last frame used to silently ADD a frame mid-float,
//      appending to the log and wiping the redo land).
//   4. A zero-delta node drag (pick up, release at origin) does not
//      strand `interimGestureActiveRef` — undo keeps applying visually.
//   5. Flipbook `node:<id>` scopes have no step cap (#766), not the native
//      default of 20.
//   6. A parked frame evicted by the LRU downgrades to encoded bytes and
//      revives with pixels, not a blank canvas.
//
// Gotchas honored (#469/#474): flipbook sessions are created AFTER
// mountTestHarness; pixels asserted via readback, never data state.

import React, { useCallback, useMemo, useRef, useState } from "react"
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
    pressReceipt,
    missing,
    primaryModifier,
    pointerSequence,
} from "./framework"
import { View, Pressable } from "magerie-react"
import { ContextMenuProvider } from "../src/components"
import type { DesignTool } from "../src/components"
import { NodeGraph, createGraphNode, useGraphActions } from "../src/node-graph"
import type { Graph, ToolMode, NodeGraphAction } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import { PAINT_SCOPE_CAP } from "../src/document"
import {
    getFlipbookFrame, getFlipbookSessions, releaseAllFlipbookSessions,
    ensureFlipbookSessions, ensureFlipbookFrame, parkFlipbookFrame,
    takePendingFlipbookFrameBytes,
} from "../src/canvas"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { paintStrokeOnNode, paintStroke, selectNode, getNodeGraphDebugState } from "./node-graph-utils"

const emptyRegistry = new CommandRegistry<{}>()

// Harness (the flipbook-lasso shape + a cancel-transform exit)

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
                            <Pressable testID="cancel-transform" onPress={() => { exitIntentRef.current = "cancel"; setTransformActive(false) }}>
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

function nodeRect(): { x: number; y: number; width: number; height: number } {
    const el = magerie.findElementByTestId("node-fb1")
    if (!el) throw new Error("node-fb1 not found")
    return el.getScreenRect()
}

/** Default 280x368 node: paintable 280x280, canvas 1024^2 → local (x, y)
 *  maps to texture fraction (x/280, y/280). C1 = node-centre stroke spot
 *  (the #469 pin); C2 = a second dab far enough from C1 that neither
 *  stroke's radius reaches the other's readback spot. */
const C1 = { fx: 0.5, fy: 0.657 }
const C2_LOCAL = { x: 106, y: 150 }
const C2 = { fx: C2_LOCAL.x / 280, fy: C2_LOCAL.y / 280 }

function dragLasso(points: ReadonlyArray<[number, number]>): void {
    pointerSequence([{ type: "down", x: points[0][0], y: points[0][1] }])
    for (let i = 1; i < points.length; ++i) {
        pointerSequence([{ type: "move", x: points[i][0], y: points[i][1] }])
    }
    const last = points[points.length - 1]
    pointerSequence([{ type: "up", x: last[0], y: last[1] }])
    advanceFrames(2)
}

function paintCenterStroke(): void {
    click("set-tool-brush")
    flushAll()
    paintStrokeOnNode("fb1", 10, 0, { steps: 2 })
    advanceFrames(3)
    click("set-tool-select")
    flushAll()
}

/** Second, spatially separate dab (inside the wide lasso rect below). */
function paintSecondDab(): void {
    click("set-tool-brush")
    flushAll()
    const r = nodeRect()
    paintStroke(r.x + C2_LOCAL.x, r.y + C2_LOCAL.y, r.x + C2_LOCAL.x + 4, r.y + C2_LOCAL.y, { steps: 2 })
    advanceFrames(3)
    click("set-tool-select")
    flushAll()
}

/** Wide rect lasso containing BOTH C1 and C2: local (95..185, 138..228). */
function lassoWide(): void {
    click("set-design-lasso")
    flushAll()
    const r = nodeRect()
    dragLasso([
        [r.x + 95, r.y + 138],
        [r.x + 185, r.y + 138],
        [r.x + 185, r.y + 228],
        [r.x + 95, r.y + 228],
    ])
    click("set-design-none")
    flushAll()
}

function duplicateFirstFrame(): void {
    rightClick("flipbook-thumb-fb1-0")
    advanceFrames(2)
    click("context-menu-item-0") // Duplicate Frame
    advanceFrames(3)
}

function frameHistory(frameId: string): { size: number; cursor: number } {
    const entry = getFlipbookFrame("fb1", frameId)!
    return { size: entry.session.historySize(), cursor: entry.session.historyCursor() }
}

// Tests

describe("Flipbook undo/redo regressions", () => {
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
        actionLog = new ActionLog()
    })

    test("cancelled Transform preserves redo: undone stroke still redoable, zero canvas-history footprint", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        const [f1] = frameIds()

        // Selection FIRST (so the later undos leave redo land intact),
        // then two spatially separate strokes inside it.
        lassoWide()
        paintCenterStroke()
        expect(readFramePixel(f1, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
        expect(readFramePixel(f1, C2.fx, C2.fy)!.a).toBe(0)
        paintSecondDab()
        expect(readFramePixel(f1, C2.fx, C2.fy)!.a).toBeGreaterThan(0)

        // Undo the second dab — its action sits in redo land now.
        actionLog.undo()
        advanceFrames(2)
        expect(readFramePixel(f1, C2.fx, C2.fy)!.a).toBe(0)
        expect(actionLog.canRedo).toBe(true)

        // Enter + cancel a Transform. The cut and restore must be
        // history-free: the canvas undo/redo stacks come out EXACTLY as
        // they went in. Pre-fix, the restore pushed an entry that cleared
        // the canvas redo stack — the redo below then restored nothing.
        const before = frameHistory(f1)
        click("enter-transform")
        advanceFrames(3)
        expect(readFramePixel(f1, C1.fx, C1.fy)!.a).toBe(0) // pixels lifted off
        expect(frameHistory(f1)).toEqual(before)
        click("cancel-transform")
        advanceFrames(3)
        expect(readFramePixel(f1, C1.fx, C1.fy)!.a).toBeGreaterThan(0) // restored
        expect(frameHistory(f1)).toEqual(before)

        // THE regression: redo restores the undone dab.
        expect(actionLog.canRedo).toBe(true)
        actionLog.redo()
        advanceFrames(3)
        expect(readFramePixel(f1, C2.fx, C2.fy)!.a).toBeGreaterThan(0)

        // And the ledger stays aligned with the canvas: two undos walk
        // the two strokes back (no orphan entries re-applying the cut).
        actionLog.undo()
        advanceFrames(2)
        expect(readFramePixel(f1, C2.fx, C2.fy)!.a).toBe(0)
        actionLog.undo()
        advanceFrames(2)
        expect(readFramePixel(f1, C1.fx, C1.fy)!.a).toBe(0)
    })

    test("committed Transform = ONE canvas entry per node; undo/redo round-trips", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        const [f1] = frameIds()

        lassoWide()
        paintCenterStroke()
        const before = frameHistory(f1)

        click("enter-transform")
        advanceFrames(3)
        expect(frameHistory(f1)).toEqual(before) // history-free cut
        click("commit-transform")
        advanceFrames(3)
        // The whole gesture = one entry whose snapshot is pre-cut pixels.
        expect(frameHistory(f1)).toEqual({ size: before.size + 1, cursor: before.cursor + 1 })
        expect(readFramePixel(f1, C1.fx, C1.fy)!.a).toBeGreaterThan(0) // identity bake

        actionLog.undo()
        advanceFrames(3)
        expect(frameHistory(f1).cursor).toBe(before.cursor)
        expect(readFramePixel(f1, C1.fx, C1.fy)!.a).toBeGreaterThan(0) // pre-gesture

        actionLog.redo()
        advanceFrames(3)
        expect(frameHistory(f1).cursor).toBe(before.cursor + 1)
        expect(readFramePixel(f1, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
    })

    test("frame flips, frame ops, and Cmd+D are blocked while a Transform is open", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        const [f1] = frameIds()

        paintCenterStroke()
        duplicateFirstFrame()
        const f2 = frameIds().find(id => id !== f1)!
        expect(activeFrameId()).toBe(f2) // active = LAST frame (index 1)

        // Select the node BEFORE drawing the lasso (a body click with a
        // selection up clears the ants instead of selecting) — the design
        // tool's input layer keeps node selection intact while drawing.
        // (Probe via debug state: FlipbookNode signals selection with its
        // outline element, not the generic Node borderColor.)
        selectNode("fb1")
        advanceFrames(2)
        expect(getNodeGraphDebugState().selectedNodeIds).toContain("fb1")
        lassoWide()
        expect(getNodeGraphDebugState().selectedNodeIds).toContain("fb1")

        click("enter-transform")
        advanceFrames(3)

        // `.` on the LAST frame means ADD FRAME — pre-fix this appended
        // mid-float (wiping redo land) with zero visual feedback.
        magerie.injectKey(".", "Period")
        advanceFrames(2)
        expect(frameIds()).toHaveLength(2)
        expect(activeFrameId()).toBe(f2)

        magerie.injectKey("N", "KeyN")
        advanceFrames(2)
        expect(frameIds()).toHaveLength(2)

        // Thumb click (selectFrame) blocked too: the transform's input layer takes the press.
        expect(pressReceipt("flipbook-thumb-fb1-0").landedOn).toBe("lasso-transform-input-layer")
        click("flipbook-thumb-fb1-0", { allowMiss: true })
        advanceFrames(2)
        expect(activeFrameId()).toBe(f2)

        // Cmd+D during the transform must not deselect-and-append.
        const actionsBefore = actionLog.getActions().length
        magerie.setFocusByTestId("node-graph")
        magerie.injectKey("d", "KeyD", { modifiers: primaryModifier() })
        advanceFrames(2)
        expect(actionLog.getActions().length).toBe(actionsBefore)

        // Exit releases the gate: `.` now adds the frame (active is last).
        click("cancel-transform")
        advanceFrames(3)
        magerie.injectKey(".", "Period")
        advanceFrames(3)
        expect(frameIds()).toHaveLength(3)
    })

    test("implicit '.'-add past the last frame is suppressed while redo land is non-empty (#496)", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        const [f1] = frameIds()

        paintCenterStroke()
        selectNode("fb1")
        advanceFrames(2)
        expect(getNodeGraphDebugState().selectedNodeIds).toContain("fb1")

        // Build redo land, then inspect with `.` — the single frame IS the
        // last frame, so pre-#496 this silently ADDED a frame, appending
        // to the log and destroying the redo path.
        actionLog.undo()
        advanceFrames(2)
        expect(actionLog.canRedo).toBe(true)
        magerie.injectKey(".", "Period")
        advanceFrames(2)
        expect(frameIds()).toHaveLength(1)
        expect(actionLog.canRedo).toBe(true)
        actionLog.redo()
        advanceFrames(2)
        expect(readFramePixel(f1, C1.fx, C1.fy)!.a).toBeGreaterThan(0)

        // Redo land empty again: the RoughAnimator draw-next flow works.
        magerie.injectKey(".", "Period")
        advanceFrames(3)
        expect(frameIds()).toHaveLength(2)

        // Explicit adds are never suppressed (N appends like any edit).
        actionLog.undo() // back into redo land (undoes the '.' add)
        advanceFrames(2)
        expect(actionLog.canRedo).toBe(true)
        magerie.injectKey("N", "KeyN")
        advanceFrames(3)
        expect(frameIds()).toHaveLength(2)
        expect(actionLog.canRedo).toBe(false)
    })

    test("the flipbook node scope has no step cap (not stuck at the native default, #766)", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        expect(actionLog.getScopeCap("node:fb1")).toBe(20)
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        expect(actionLog.getScopeCap("node:fb1")).toBe(PAINT_SCOPE_CAP)
    })

    test("LRU-evicted parked frame downgrades to bytes and revives with pixels", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        releaseAllFlipbookSessions()
        ensureFlipbookSessions("fbP", 64, 64)
        const ids = Array.from({ length: 9 }, (_, i) => `pf${i}`)
        for (const id of ids) ensureFlipbookFrame("fbP", id)

        // Paint pf0 red.
        const f0 = getFlipbookFrame("fbP", "pf0")!
        const tex0 = f0.session.layerTextureId(f0.layerId)
        const red = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)!
        magerie.gpu.blitTexture(tex0, red, 0, 0, 0, 0, 64, 64, 0, 1.0)
        magerie.gpu.releaseTexture(red)

        // Park all 9 (cap is 8): pf0 is the oldest → evicted, and the
        // eviction must stash its pixels into the hydration seam.
        for (const id of ids) parkFlipbookFrame("fbP", id)

        // Revive pf0: a fresh (blank) session — pre-fix the pixels were
        // simply GONE. Now the parked bytes decode back onto it (this is
        // hydrateFramePixels' exact flow).
        const revived = ensureFlipbookFrame("fbP", "pf0")!
        const bytes = takePendingFlipbookFrameBytes("fbP", "pf0")
        expect(bytes).toBeTruthy()
        const decoded = magerie.gpu.loadImageFromBytes(bytes!)!
        const rtex = revived.session.layerTextureId(revived.layerId)
        magerie.gpu.blitTexture(rtex, decoded.textureId, 0, 0, 0, 0, 64, 64, 0, 1.0)
        magerie.gpu.releaseTexture(decoded.textureId)
        const rb = magerie.gpu.readbackTexture(rtex)!
        expect(rb.data[0]).toBeGreaterThan(200)
        expect(rb.data[3]).toBeGreaterThan(200)
        releaseAllFlipbookSessions()
    })
})

// Zero-delta node drag must not strand the interim-gesture flag

let graphApiUndo: (() => void) | null = null

function DragTestInner() {
    const { graph, handleAction, undo, actionLog } = useGraphActions(
        useMemo(() => ({
            nodes: [createGraphNode({ type: "noise", x: 100, y: 100, id: "n1" })],
            connections: [],
        }), []),
    )
    graphApiUndo = undo
    const onAction = useCallback((a: NodeGraphAction) => handleAction(a), [handleAction])
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            onAction={onAction}
            actionLog={actionLog}
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}

describe("interim-gesture flag (zero-delta drag)", () => {
    test("pick-up-and-put-back drag doesn't block the next undo from applying", () => {
        graphApiUndo = null
        mountTestHarness(<DragTestInner />)
        advanceFrames(3)

        const el = () => magerie.findElementByTestId("node-n1")!
        const r0 = el().getScreenRect()

        // Real move: +60 px (one history entry).
        const cx = r0.x + r0.width / 2
        const cy = r0.y + 12 // header area — a plain draggable spot
        pointerSequence([{ type: "down", x: cx, y: cy }])
        pointerSequence([{ type: "move", x: cx + 30, y: cy }])
        pointerSequence([{ type: "move", x: cx + 60, y: cy }])
        pointerSequence([{ type: "up", x: cx + 60, y: cy }])
        advanceFrames(3)
        const r1 = el().getScreenRect()
        expect(Math.round(r1.x - r0.x)).toBe(60)

        // Zero-delta drag: past the threshold and back to the origin.
        // Pre-fix this stranded interimGestureActiveRef (emitFinalMove
        // early-returns on zero delta), and the sync effect then dropped
        // every undo-restored graph — the undo below became a no-op.
        const cx1 = cx + 60
        pointerSequence([{ type: "down", x: cx1, y: cy }])
        pointerSequence([{ type: "move", x: cx1 + 20, y: cy }])
        pointerSequence([{ type: "move", x: cx1, y: cy }])
        pointerSequence([{ type: "up", x: cx1, y: cy }])
        advanceFrames(3)
        expect(Math.round(el().getScreenRect().x - r0.x)).toBe(60)

        // Undo the +60 move — the board must follow.
        graphApiUndo!()
        advanceFrames(3)
        expect(Math.round(el().getScreenRect().x - r0.x)).toBe(0)
    })
})
