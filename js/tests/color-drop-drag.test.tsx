// Color Drop end to end on a real board (audit M11), driven like the swatch
// (ColorDropApi, window coords): off the node, onto an Image node, dwell, slide
// (threshold), release fills the active layer. Kernels alone: color-drop-gpu.

import React from "react"
import {
    describeIf,
    test,
    expect,
    beforeEach,
    afterEach,
    settle,
    mountTestHarness,
    flushAll,
    advanceFrames,
    getRect,
    getText,
    elementExists,
    installMockTimers,
    uninstallMockTimers,
    type MockTimerHandle,
} from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode, type ColorDropApi } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { isGPUAvailable } from "../src/pipeline"

const CANVAS_W = 64
const CANVAS_H = 48

describeIf(isGPUAvailable() && !!magerie.canvas, "Color Drop: the swatch drag on a board (M11)", () => {
    let timers: MockTimerHandle
    let log: ActionLog
    const apiRef: { current: ColorDropApi | null } = { current: null }

    beforeEach(() => {
        log = new ActionLog()
        apiRef.current = null
        const img = createGraphNode({
            type: "image", id: "img", x: 100, y: 100, width: 400, height: 300,
            params: { canvasWidth: CANVAS_W, canvasHeight: CANVAS_H },
        })
        mountTestHarness(
            <NodeGraphTestWrapper initialGraph={{ nodes: [img], connections: [] }} actionLog={log} colorDropApiRef={apiRef} />,
        )
        flushAll()
        // The dwell is a setTimeout: mocked.
        timers = installMockTimers()
    })
    afterEach(() => {
        apiRef.current?.cancel()
        uninstallMockTimers()
    })

    /** The bubble is pointerEvents "none" (hit tests see the board): read its painted centre. */
    function bubbleIsRed(): boolean {
        const b = getRect("color-drop-bubble")
        magerie.forceRender()
        const px = magerie.readPixel(Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2))
        return !!px && px.r > 200 && px.g < 60 && px.b < 60
    }

    /** The red channel and alpha at the canvas centre of the node's layer. */
    function centrePixel(): { r: number; a: number } {
        const ids = magerie.canvas!.list()
        if (ids.length !== 1) throw new Error(`expected the node's one paint canvas, found ${ids.length}`)
        const canvas = magerie.canvas!.get(ids[0])!
        const px = magerie.gpu!.readbackTexture(canvas.compositeTextureId())!
        const i = (Math.round(px.height / 2) * px.width + Math.round(px.width / 2)) * 4
        return { r: px.data[i], a: px.data[i + 3] }
    }

    test("begin, dwell on the node, slide, release: the chip tracks the threshold and the fill lands as one undo step", async () => {
        const api = apiRef.current
        if (!api) throw new Error("NodeGraph never published its Color Drop api")
        const node = getRect("node-img")
        const cx = node.x + node.width / 2
        const cy = node.y + node.height / 2

        // Off the node: the bubble follows the cursor, no target, no chip.
        api.begin({ r: 1, g: 0, b: 0 }, node.x - 40, cy)
        flushAll()
        expect(bubbleIsRed()).toBe(true)
        expect(elementExists("color-drop-chip")).toBe(false)

        // Onto the node: hovering arms the dwell, the preview waits for it.
        api.move(cx, cy)
        flushAll()
        expect(elementExists("color-drop-chip")).toBe(false)
        expect(timers.pending).toBeGreaterThan(0)

        // The dwell fires: tuning, at the default threshold. The preview joins
        // the chip when the map lands from its worker (#1392).
        timers.fireUpTo(600)
        flushAll()
        expect(elementExists("color-drop-chip")).toBe(true)
        expect(getText("color-drop-chip-text")).toBe("ColorDrop · 15%")
        await settle("the preview shows", () => elementExists("color-drop-preview"))

        // A slide right raises the threshold, 1.0 per 400 px.
        api.move(cx + 100, cy)
        flushAll()
        expect(getText("color-drop-chip-text")).toBe("ColorDrop · 40%")

        // Release: the overlay goes, the layer is filled, one undo step.
        const before = centrePixel()
        api.end()
        flushAll()
        advanceFrames(2)
        expect(elementExists("color-drop-chrome")).toBe(false)
        expect(log.peekUndo()?.label).toBe("Color Drop")
        const after = centrePixel()
        expect(`${before.r},${before.a} -> ${after.r},${after.a}`).toBe("0,0 -> 255,255")
    })

    test("a release without a dwell fills nothing it was not aimed at: off the node, nothing at all", () => {
        const api = apiRef.current
        if (!api) throw new Error("NodeGraph never published its Color Drop api")
        const node = getRect("node-img")
        api.begin({ r: 1, g: 0, b: 0 }, node.x - 40, node.y + node.height / 2)
        flushAll()
        // Liveness: the gesture is up.
        expect(bubbleIsRed()).toBe(true)
        api.end()
        flushAll()
        expect(elementExists("color-drop-chrome")).toBe(false)
        expect(log.peekUndo()).toBe(null)
    })
})
