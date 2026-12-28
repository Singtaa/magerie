// Node drag modifiers:
//   - Shift + drag snaps a node to the grid, for move AND resize. With the
//     Snap to Grid setting on, Shift un-snaps. (Was Ctrl, which on the Mac
//     is the Control key, not the Cmd the shortcuts page means.)
//   - Cmd (Mac) / Ctrl (Windows) + drag on an Image node moves the CONTENT
//     of the topmost layer with a visible pixel under the pointer, looking
//     through transparent parts of the layers above. The node stays put,
//     and one undo puts the pixels back.
//   - Cmd/Ctrl + click with no drag still adds the node to the selection.

import React, { useState } from "react"
import { View, Pressable } from "magerie-react"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, ToolMode, NodeGraphAction } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import { getPaintSession } from "../src/canvas"
import { createDefaultLayer } from "../src/nodes"
import {
    NodeGraphWithProviders, createBasicTestGraph, paintStroke, selectNode, getNodeGraphDebugState,
} from "./node-graph-utils"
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
    drag,
    missing,
    primaryModifier,
    primaryKeyFlag,
    pointerSequence,
} from "./framework"

// Grid snap moved to Shift

/** The last committed node move (a node-only drag emits moveNodes). */
function lastMove(log: NodeGraphAction[]): { nodeIds: string[]; dx: number; dy: number } | undefined {
    for (let i = log.length - 1; i >= 0; i--) {
        const a = log[i]
        if ((a.type === "moveNodes" || a.type === "moveSelection") && !a.interim) return a
    }
    return undefined
}

function lastResizeEnd(log: NodeGraphAction[]): Extract<NodeGraphAction, { type: "resizeNode" }> | undefined {
    for (let i = log.length - 1; i >= 0; i--) {
        const a = log[i]
        if (a.type === "resizeNode" && !a.interim) return a
    }
    return undefined
}

// "source" sits at (50, 100) on a 20 px grid; a 33 px drag lands it at 83
// unsnapped, 80 snapped.
function dragSource(modifiers: number, gridSnapEnabled = false): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    mountTestHarness(
        <NodeGraphWithProviders
            initialGraph={createBasicTestGraph()}
            onAction={(a) => log.push(a)}
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            gridSnapEnabled={gridSnapEnabled}
        />,
    )
    flushAll()
    expect(drag("node-source", 33, 33, { steps: 4, modifiers })).toBe(true)
    return log
}

describe("grid snap modifier is Shift", () => {
    test("Shift + drag snaps the node to the grid", () => {
        const move = lastMove(dragSource(magerie.Modifier.Shift))
        expect(move).toBeTruthy()
        expect(move!.nodeIds).toContain("source")
        expect(50 + move!.dx).toBe(80)
        expect(100 + move!.dy).toBe(140)
    })

    test("a plain drag does not snap", () => {
        const move = lastMove(dragSource(0))
        expect(move).toBeTruthy()
        expect(50 + move!.dx).toBe(83)
        expect(100 + move!.dy).toBe(133)
    })

    test("Ctrl + drag no longer snaps", () => {
        const move = lastMove(dragSource(magerie.Modifier.Ctrl))
        expect(move).toBeTruthy()
        expect(50 + move!.dx).toBe(83)
    })

    test("with Snap to Grid on, Shift + drag un-snaps", () => {
        const snapped = lastMove(dragSource(0, true))
        expect(snapped).toBeTruthy()
        expect(50 + snapped!.dx).toBe(80)
        const free = lastMove(dragSource(magerie.Modifier.Shift, true))
        expect(free).toBeTruthy()
        expect(50 + free!.dx).toBe(83)
    })

    test("Shift + resize snaps the size to the grid", () => {
        const log: NodeGraphAction[] = []
        const graph: Graph = {
            nodes: [{ ...createGraphNode({ type: "markdown", id: "md1", x: 100, y: 100 }), width: 400, height: 160 }],
            connections: [],
        }
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={graph} onAction={(a) => log.push(a)} initialViewport={{ x: 0, y: 0, scale: 1 }} />,
        )
        flushAll()
        expect(selectNode("md1")).toBe(true)
        expect(drag("resize-handle-md1", 37, 37, { steps: 4 })).toBe(true)
        // 400 x 160 at (100, 100) on a 20 px grid: a 37 px corner drag
        // lands both edges off the grid unsnapped, on it with Shift.
        const free = lastResizeEnd(log)
        expect(free).toBeTruthy()
        expect(free!.width).toBe(437)
        expect(free!.height).toBe(197)

        log.length = 0
        expect(drag("resize-handle-md1", 37, 37, { steps: 4, modifiers: magerie.Modifier.Shift })).toBe(true)
        const snapped = lastResizeEnd(log)
        expect(snapped).toBeTruthy()
        expect((100 + snapped!.width) % 20).toBe(0)
        expect((100 + snapped!.height) % 20).toBe(0)
        expect(snapped!.height).toBeGreaterThan(free!.height)
    })
})

// Cmd/Ctrl + drag moves the layer under the pointer

const emptyRegistry = new CommandRegistry<{}>()

function Harness({ initialGraph, actionLog, onAction }: { initialGraph: Graph; actionLog: ActionLog; onAction: (a: NodeGraphAction) => void }) {
    const [tool, setTool] = useState<ToolMode>("select")
    const button = (testID: string, onPress: () => void) => (
        <Pressable testID={testID} onPress={onPress}>
            <View style={{ width: 1, height: 1 }} />
        </Pressable>
    )
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 800 }}>
                        {button("set-tool-select", () => setTool("select"))}
                        {button("set-tool-brush", () => setTool("brush"))}
                        <View style={{ flex: 1 }}>
                            <NodeGraph
                                initialGraph={initialGraph}
                                actionLog={actionLog}
                                toolMode={tool}
                                onAction={onAction}
                                initialViewport={{ x: 0, y: 0, scale: 1 }}
                            />
                        </View>
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function twoLayerImageGraph(): Graph {
    const node = createGraphNode({ type: "image", id: "img1", x: 300, y: 120 })
    const bottom = { ...createDefaultLayer("Bottom"), id: "L-bottom" }
    const top = { ...createDefaultLayer("Top"), id: "L-top" }
    node.params = { ...(node.params ?? {}), layers: [bottom, top], activeLayerId: top.id }
    return { nodes: [node], connections: [] }
}

interface Layers {
    width: number
    height: number
    bottom: string
    top: string
}

/** The image node's two native layer textures, bottom first. */
function nativeLayers(): Layers {
    const session = getPaintSession("img1")
    if (!session) throw new Error("no paint session for img1")
    const handle = magerie.canvas!.get(session.canvasId)!
    const ids = handle.listLayers()
    expect(ids.length).toBe(2)
    return {
        width: handle.width,
        height: handle.height,
        bottom: handle.layerTextureId(ids[0]),
        top: handle.layerTextureId(ids[1]),
    }
}

interface Ink { count: number; minX: number; minY: number; maxX: number; maxY: number }

function ink(textureId: string): Ink {
    const rb = magerie.gpu!.readbackTexture(textureId)
    if (!rb) throw new Error("readback failed")
    let count = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (let y = 0; y < rb.height; y++) {
        for (let x = 0; x < rb.width; x++) {
            if (rb.data[(y * rb.width + x) * 4 + 3] > 0) {
                count++
                if (x < minX) minX = x
                if (x > maxX) maxX = x
                if (y < minY) minY = y
                if (y > maxY) maxY = y
            }
        }
    }
    return { count, minX, minY, maxX, maxY }
}

/** Fill a canvas-space rect of a layer with opaque ink (raw, no history). */
function fillRect(textureId: string, x: number, y: number, w: number, h: number): void {
    const gpu = magerie.gpu!
    const solid = gpu.createBlankTexture(w, h, 0.9, 0.2, 0.1, 1)
    gpu.blitTexture(textureId, solid, x, y, 0, 0, w, h, 0, 1.0)
    gpu.releaseTexture(solid)
}

/**
 * Mount the two-layer Image node, open its paint session with a brush dab
 * (then wipe it), and lay out known content:
 *   - bottom layer: a block in the LEFT quarter of the canvas
 *   - top layer:    a block in the RIGHT quarter (transparent elsewhere)
 * Returns the node's screen rect and the native layers.
 */
function setUpLayers(log: NodeGraphAction[], actionLog: ActionLog): { rect: { x: number; y: number; width: number; height: number }; layers: Layers } {
    mountTestHarness(<Harness initialGraph={twoLayerImageGraph()} actionLog={actionLog} onAction={(a) => log.push(a)} />)
    advanceFrames(3)
    const rect = magerie.findElementByTestId("node-img1")!.getScreenRect()
    click("set-tool-brush")
    flushAll()
    paintStroke(rect.x + rect.width / 2 - 3, rect.y + rect.height / 2, rect.x + rect.width / 2 + 3, rect.y + rect.height / 2, { steps: 2 })
    advanceFrames(3)
    click("set-tool-select")
    flushAll()

    const layers = nativeLayers()
    const gpu = magerie.gpu!
    gpu.clearTexture(layers.bottom, 0, 0, 0, 0)
    gpu.clearTexture(layers.top, 0, 0, 0, 0)
    const qw = Math.floor(layers.width / 4)
    const qh = Math.floor(layers.height / 4)
    fillRect(layers.bottom, qw / 2, qh, qw, qh * 2)
    fillRect(layers.top, layers.width - qw - qw / 2, qh, qw, qh * 2)
    // Raw writes: refresh the composite and hand it to the node's image.
    const handle = magerie.canvas!.get(getPaintSession("img1")!.canvasId)!
    handle.markCompositeDirty()
    const composite = handle.compositeTextureId()
    const img = magerie.findElementByTestId("playback-image-img1") as unknown as { setTextureId(id: string): void }
    img.setTextureId(composite)
    advanceFrames(2)
    log.length = 0
    return { rect, layers }
}

/** Screen point of a canvas-space point on the (unrotated) image node: the
 *  canvas shows letterboxed ("contain") inside the playback image. */
function screenOf(layers: Layers, cx: number, cy: number): { x: number; y: number } {
    const body = magerie.findElementByTestId("playback-image-img1")!.getScreenRect()
    const scale = Math.min(body.width / layers.width, body.height / layers.height)
    const offX = body.x + (body.width - layers.width * scale) / 2
    const offY = body.y + (body.height - layers.height * scale) / 2
    return { x: offX + cx * scale, y: offY + cy * scale }
}

const CMD = { modifiers: primaryModifier() }

/** Cmd + press and move, without releasing. */
function cmdPressAndMove(from: { x: number; y: number }, dx: number, dy: number): void {
    pointerSequence([{ type: "down", x: from.x, y: from.y, ...CMD }])
    for (let i = 1; i <= 4; i++) {
        pointerSequence([{ type: "move", x: from.x + dx * i / 4, y: from.y + dy * i / 4, ...CMD }])
    }
}

function cmdDrag(from: { x: number; y: number }, dx: number, dy: number): void {
    cmdPressAndMove(from, dx, dy)
    pointerSequence([{ type: "up", x: from.x + dx, y: from.y + dy, ...CMD }])
    // Let go of Cmd too, as a person does after the gesture.
    magerie.injectModifierState(0)
    flushAll()
    advanceFrames(2)
}

function screenLum(p: { x: number; y: number }): number {
    magerie.forceRender()
    const px = magerie.readPixel(Math.round(p.x), Math.round(p.y))
    if (!px) throw new Error(`readPixel(${p.x}, ${p.y}) failed`)
    return (px.r + px.g + px.b) / 3
}

describe("Cmd/Ctrl + drag moves the layer under the pointer", () => {
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        actionLog = new ActionLog()
    })

    test("a press where the top layer is transparent moves the BOTTOM layer, not the node", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        const log: NodeGraphAction[] = []
        const { rect, layers } = setUpLayers(log, actionLog)
        const bottomBefore = ink(layers.bottom)
        const topBefore = ink(layers.top)
        expect(bottomBefore.count).toBeGreaterThan(0)
        expect(topBefore.count).toBeGreaterThan(0)

        // Centre of the bottom block: the top layer has no ink there.
        const from = screenOf(layers, (bottomBefore.minX + bottomBefore.maxX) / 2, (bottomBefore.minY + bottomBefore.maxY) / 2)
        cmdDrag(from, 40, 24)

        const bottomAfter = ink(layers.bottom)
        const topAfter = ink(layers.top)
        // The bottom block moved right and down, whole.
        expect(bottomAfter.minX).toBeGreaterThan(bottomBefore.minX)
        expect(bottomAfter.minY).toBeGreaterThan(bottomBefore.minY)
        expect(bottomAfter.maxX - bottomAfter.minX).toBe(bottomBefore.maxX - bottomBefore.minX)
        expect(bottomAfter.count).toBe(bottomBefore.count)
        // The top layer and the node did not move.
        expect(topAfter).toEqual(topBefore)
        expect(lastMove(log)).toBeUndefined()
        const rectAfter = magerie.findElementByTestId("node-img1")!.getScreenRect()
        expect(rectAfter.x).toBe(rect.x)
        expect(rectAfter.y).toBe(rect.y)
    })

    test("the node shows the layer moving while the pointer is still down", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        const log: NodeGraphAction[] = []
        const { layers } = setUpLayers(log, actionLog)
        const b = ink(layers.bottom)
        const midY = (b.minY + b.maxY) / 2
        const from = screenOf(layers, (b.minX + b.maxX) / 2, midY)
        // Just right of the bottom block: bare board before the move, inside
        // the block once it has moved 40 px right.
        const probe = { x: screenOf(layers, b.maxX, midY).x + 10, y: from.y }
        const inkLum = screenLum(from)
        const bareLum = screenLum(probe)
        expect(Math.abs(bareLum - inkLum)).toBeGreaterThan(20)

        cmdPressAndMove(from, 40, 0)
        advanceFrames(2)
        expect(Math.abs(screenLum(probe) - inkLum)).toBeLessThan(10)

        pointerSequence([{ type: "up", x: from.x + 40, y: from.y, ...CMD }])
        advanceFrames(2)
        expect(Math.abs(screenLum(probe) - inkLum)).toBeLessThan(10)
    })

    test("a press on the top layer's ink moves the TOP layer", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        const log: NodeGraphAction[] = []
        const { rect, layers } = setUpLayers(log, actionLog)
        const bottomBefore = ink(layers.bottom)
        const topBefore = ink(layers.top)

        const from = screenOf(layers, (topBefore.minX + topBefore.maxX) / 2, (topBefore.minY + topBefore.maxY) / 2)
        cmdDrag(from, -40, 24)

        const topAfter = ink(layers.top)
        expect(topAfter.minX).toBeLessThan(topBefore.minX)
        expect(topAfter.minY).toBeGreaterThan(topBefore.minY)
        expect(topAfter.count).toBe(topBefore.count)
        expect(ink(layers.bottom)).toEqual(bottomBefore)
    })

    test("one undo puts the moved layer back exactly, and redo moves it again", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        const log: NodeGraphAction[] = []
        const { rect, layers } = setUpLayers(log, actionLog)
        const bottomBefore = ink(layers.bottom)
        const entriesBefore = actionLog.getActions().length

        const from = screenOf(layers, (bottomBefore.minX + bottomBefore.maxX) / 2, (bottomBefore.minY + bottomBefore.maxY) / 2)
        cmdDrag(from, 40, 24)
        const moved = ink(layers.bottom)
        expect(moved.minX).toBeGreaterThan(bottomBefore.minX)
        // ONE undo step for the whole gesture.
        expect(actionLog.getActions().length).toBe(entriesBefore + 1)

        actionLog.undo()
        advanceFrames(2)
        expect(ink(layers.bottom)).toEqual(bottomBefore)

        actionLog.redo()
        advanceFrames(2)
        expect(ink(layers.bottom)).toEqual(moved)
    })

    test("a press on no ink at all moves the node instead", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        const log: NodeGraphAction[] = []
        const { rect, layers } = setUpLayers(log, actionLog)
        const bottomBefore = ink(layers.bottom)
        const topBefore = ink(layers.top)

        // Canvas centre: between the two blocks, transparent on both layers.
        const from = screenOf(layers, layers.width / 2, layers.height / 2)
        cmdDrag(from, 40, 24)

        const move = lastMove(log)
        expect(move).toBeTruthy()
        expect(move!.nodeIds).toContain("img1")
        expect(ink(layers.bottom)).toEqual(bottomBefore)
        expect(ink(layers.top)).toEqual(topBefore)
    })

    test("Cmd/Ctrl + click with no drag still adds the node to the selection", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        const log: NodeGraphAction[] = []
        const { rect, layers } = setUpLayers(log, actionLog)
        const bottomBefore = ink(layers.bottom)
        // The paint dab selected nothing; start from an empty selection.
        magerie.injectClick(rect.x + rect.width + 200, rect.y + rect.height + 100)
        flushAll()
        expect(getNodeGraphDebugState().selectedNodeIds).not.toContain("img1")

        const at = screenOf(layers, (bottomBefore.minX + bottomBefore.maxX) / 2, (bottomBefore.minY + bottomBefore.maxY) / 2)
        magerie.injectClick(at.x, at.y, primaryKeyFlag())
        flushAll()
        expect(getNodeGraphDebugState().selectedNodeIds).toContain("img1")
        expect(ink(layers.bottom)).toEqual(bottomBefore)
        expect(actionLog.getActions().filter(a => a.kind === "layer-move")).toHaveLength(0)
    })
})

// The moved layer becomes the selected layer, and its thumbnail follows the
// move

/** A coarse screen signature of a layer row's thumbnail (8 x 8 samples). */
function thumbSignature(layerId: string): number[] {
    const el = magerie.findElementByTestId(`layer-thumb-${layerId}`)
    if (!el) throw new Error(`no thumbnail for ${layerId}`)
    const r = el.getScreenRect()
    magerie.forceRender()
    const out: number[] = []
    for (let j = 0; j < 8; j++) {
        for (let i = 0; i < 8; i++) {
            const p = magerie.readPixel(Math.round(r.x + (i + 0.5) * r.width / 8), Math.round(r.y + (j + 0.5) * r.height / 8))
            out.push(p ? p.r + p.g * 256 + p.b * 65536 : -1)
        }
    }
    return out
}

describe("Cmd/Ctrl + drag selects the layer it moves", () => {
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        actionLog = new ActionLog()
    })

    test("the moved layer becomes the selected layer: the next stroke paints on it", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        const log: NodeGraphAction[] = []
        const { rect, layers } = setUpLayers(log, actionLog)
        const b = ink(layers.bottom)
        // The top layer is the selected one going in.
        const session = getPaintSession("img1")!
        const ids = magerie.canvas!.get(session.canvasId)!.listLayers()
        expect(session.activeLayerId).toBe(ids[1])
        const strokeAt = (x: number, y: number) => {
            click("set-tool-brush")
            flushAll()
            paintStroke(x - 4, y, x + 4, y, { steps: 2 })
            advanceFrames(6)
            click("set-tool-select")
            flushAll()
        }
        // Liveness: before the move a stroke lands on the top layer.
        const topCount0 = ink(layers.top).count
        strokeAt(rect.x + rect.width / 2, rect.y + rect.height * 0.3)
        expect(ink(layers.top).count).toBeGreaterThan(topCount0)

        cmdDrag(screenOf(layers, (b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2), 40, 24)
        expect(ink(layers.bottom).minX).toBeGreaterThan(b.minX)
        expect(session.activeLayerId).toBe(ids[0])

        // A stroke in the top-right corner, clear on both layers, lands on
        // the bottom layer.
        const bottomBefore = ink(layers.bottom).count
        const topBefore = ink(layers.top)
        const corner = screenOf(layers, layers.width * 0.94, layers.height * 0.08)
        strokeAt(corner.x, corner.y)
        expect(ink(layers.bottom).count).toBeGreaterThan(bottomBefore)
        expect(ink(layers.top)).toEqual(topBefore)
    })

    test("undo puts the pixels back and keeps the moved layer selected", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        const log: NodeGraphAction[] = []
        const { layers } = setUpLayers(log, actionLog)
        const b = ink(layers.bottom)
        const session = getPaintSession("img1")!
        const ids = magerie.canvas!.get(session.canvasId)!.listLayers()

        cmdDrag(screenOf(layers, (b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2), 40, 24)
        expect(session.activeLayerId).toBe(ids[0])
        actionLog.undo()
        advanceFrames(2)
        expect(ink(layers.bottom)).toEqual(b)
        // Selecting a layer is UI state and records no undo entry anywhere in
        // Magerie (the Layers panel's select); undoing the move leaves the
        // moved layer selected, as Photoshop's auto-select does.
        expect(session.activeLayerId).toBe(ids[0])
    })

    test("a press with no drag does not change the selected layer", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        const log: NodeGraphAction[] = []
        const { layers } = setUpLayers(log, actionLog)
        const b = ink(layers.bottom)
        const session = getPaintSession("img1")!
        const ids = magerie.canvas!.get(session.canvasId)!.listLayers()
        const at = screenOf(layers, (b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2)
        magerie.injectClick(at.x, at.y, primaryKeyFlag())
        flushAll()
        expect(getNodeGraphDebugState().selectedNodeIds).toContain("img1")
        expect(session.activeLayerId).toBe(ids[1])
    })

    test("moving a new node's opaque white Layer 1 shows the uncovered area as transparent in its thumbnail", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        const log: NodeGraphAction[] = []
        const { layers } = setUpLayers(log, actionLog)
        // The usual case: the bottom layer is the opaque white page a new
        // Image node starts with.
        const gpu = magerie.gpu!
        const white = gpu.createBlankTexture(layers.width, layers.height, 1, 1, 1, 1)
        gpu.blitTexture(layers.bottom, white, 0, 0, 0, 0, layers.width, layers.height, 0, 1.0)
        gpu.releaseTexture(white)
        const handle = magerie.canvas!.get(getPaintSession("img1")!.canvasId)!
        handle.markCompositeDirty()
        const img = magerie.findElementByTestId("playback-image-img1") as unknown as { setTextureId(id: string): void }
        img.setTextureId(handle.compositeTextureId())
        advanceFrames(2)
        expect(selectNode("img1")).toBe(true)
        click("node-layers-badge-img1")
        advanceFrames(2)
        expect(magerie.findElementByTestId("layers-popover-img1")).toBeTruthy()
        const before = thumbSignature("L-bottom")

        // Press on the white where the top layer is clear, drag a third of
        // the node to the right and down.
        const body = magerie.findElementByTestId("playback-image-img1")!.getScreenRect()
        cmdDrag(screenOf(layers, layers.width * 0.5, layers.height * 0.85), body.width / 3, body.height / 3)
        expect(ink(layers.bottom).minX).toBeGreaterThan(0)
        advanceFrames(2)
        // The uncovered top-left third now shows what the node shows there,
        // the transparency checker (its dark squares are #cccccc), where it
        // showed the white page before. The bottom-right is still white.
        const CHECKER_DARK = 0xcccccc
        const leftThird = (sig: number[]) => sig.filter((_, k) => k % 8 < 2 || k < 16)
        expect(leftThird(before).filter(v => v === CHECKER_DARK)).toHaveLength(0)
        const after = thumbSignature("L-bottom")
        expect(leftThird(after).filter(v => v === CHECKER_DARK).length).toBeGreaterThan(0)
        expect(after[63]).toBe(before[63])
    })

    for (const which of ["bottom", "top"] as const) {
        test(`the Layers panel thumbnail follows a move of the ${which} layer, and only that one`, () => {
            if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
            const log: NodeGraphAction[] = []
            const { layers } = setUpLayers(log, actionLog)
            expect(selectNode("img1")).toBe(true)
            click("node-layers-badge-img1")
            advanceFrames(2)
            expect(magerie.findElementByTestId("layers-popover-img1")).toBeTruthy()
            const moved = which === "bottom" ? "L-bottom" : "L-top"
            const other = which === "bottom" ? "L-top" : "L-bottom"
            const movedBefore = thumbSignature(moved)
            const otherBefore = thumbSignature(other)
            const box = ink(which === "bottom" ? layers.bottom : layers.top)
            cmdDrag(screenOf(layers, (box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2), which === "bottom" ? 40 : -40, 24)
            expect(ink(which === "bottom" ? layers.bottom : layers.top).minY).toBeGreaterThan(box.minY)
            advanceFrames(2)
            expect(thumbSignature(moved)).not.toEqual(movedBefore)
            expect(thumbSignature(other)).toEqual(otherBefore)
        })
    }
})
