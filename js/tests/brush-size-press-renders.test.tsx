// A [ / ] press re-renders what shows the size, not the board (#912).
//
// The bracket keys commit the size into GraphContentArea's tool settings, and
// the board took those settings as a prop: every press re-rendered NodeGraph,
// about 28 ms a press round trip in the app on the Windows box, so a quick
// run of presses lagged. Only the ring and the toolbar's size readout show
// the size; the board reads it when a stroke starts. These pin a press
// through the app's own wiring (GraphContentArea under the app's command
// registry, the key through the native key path): the ring and the readout
// follow every press, the board does not render, and a stroke after the
// presses paints at the new size.

import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, advanceFrames, beforeEach, afterEach, stubNative, pointerSequence } from "./framework"
import { getRect, getText } from "./framework/utils"
import { GraphContentAreaBoard, hoverBoard, releaseBoard } from "./graph-content-area-harness"
import { createGraphNode, getNodeGraphRenderCount } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import { isGPUAvailable } from "../src/pipeline"
import { nextBrushSize, clearCursorImageCache } from "../src/brush"

// Square, as the 1024² canvas is, so a stroke across it lands on the canvas.
function graph(): Graph {
    return { nodes: [createGraphNode({ type: "image", id: "img1", x: 100, y: 100, width: 620, height: 620 })], connections: [] }
}

// The OS-cursor ring BrushCursor hands the OS (up to 128 px).
let ringWidth: number | null = null
function spyOnRing(): void {
    const realSet = magerie.setCustomCursor
    ringWidth = null
    stubNative(magerie, "setCustomCursor", (buf, w, h, hx, hy, scale) => {
        ringWidth = w
        realSet.call(magerie, buf, w, h, hx, hy, scale)
    })
}
function restoreRing(): void {
    magerie.clearCustomCursor()
    magerie.setCursorOverride("")
}

function press(key: "]" | "["): void {
    magerie.injectKey(key, key === "]" ? "BracketRight" : "BracketLeft")
    flushAll()
}

const boardRenders = () => getNodeGraphRenderCount()
const readout = () => getText("size-slider-value")
// The bitmap is in device px (BrushCursor's hardwareCursorPixelScale).
const ringFor = (size: number) => Math.round(size * 2 * magerie.getDevicePixelRatio())

function mountBoard(): void {
    clearCursorImageCache()
    spyOnRing()
    mountTestHarness(<GraphContentAreaBoard graph={graph()} />)
    advanceFrames(2)
    const node = getRect("node-img1")
    hoverBoard(node.x + node.width / 2, node.y + node.height / 2)
}

describe("a brush-size press re-renders the ring and the readout, not the board (#912)", () => {
    beforeEach(releaseBoard)
    afterEach(() => {
        restoreRing()
        releaseBoard()
    })

    test("] and [ move the ring and the readout at every press, and the board renders no more", () => {
        mountBoard()
        // Liveness: the brush tool's default size is on the ring and the readout.
        let size = 12
        expect(readout()).toBe(String(size))
        expect(ringWidth).toBe(ringFor(size))
        const before = boardRenders()
        const seen: string[] = []
        for (const key of ["]", "]", "]", "]", "[", "]", "[", "["] as const) {
            press(key)
            size = nextBrushSize(size, key === "]" ? 1 : -1)
            seen.push(`${key} ${readout()} ${ringWidth}`)
            expect(`${key} ${readout()} ${ringWidth}`).toBe(`${key} ${size} ${ringFor(size)}`)
        }
        expect(boardRenders() - before).toBe(0)
        console.log(`[#912] presses: ${seen.join(", ")}; board renders ${boardRenders() - before}`)
    })
})

// The painted band's thickness down the canvas's middle columns, in canvas
// px, for the stroke in rows [from, to) of its height.
function bandThickness(from: number, to: number): number {
    const ids = JSON.parse(getText("debug-native-canvas-ids") || "{}") as Record<string, string>
    const px = magerie.gpu!.readbackTexture(magerie.canvas!.get(ids["img1"])!.compositeTextureId())!
    const counts: number[] = []
    for (let x = Math.round(px.width * 0.4); x < Math.round(px.width * 0.6); x += 4) {
        let n = 0
        for (let y = Math.round(px.height * from); y < Math.round(px.height * to); y++) {
            const i = (y * px.width + x) * 4
            if (px.data[i] > 150 && px.data[i + 1] < 100) n++
        }
        counts.push(n)
    }
    counts.sort((a, b) => a - b)
    return counts[counts.length >> 1]
}

describeIf(isGPUAvailable(), "a stroke after a brush-size press (#912)", () => {
    beforeEach(releaseBoard)
    afterEach(() => {
        restoreRing()
        releaseBoard()
    })

    test("paints at the size the presses set", () => {
        mountBoard()
        const node = getRect("node-img1")
        const pen = { pressure: 1, tiltX: 0.0001 }
        const stroke = (y: number) => {
            pointerSequence([{ type: "down", x: node.x + 120, y, ...pen }])
            for (let x = node.x + 140; x <= node.x + node.width - 120; x += 20) {
                pointerSequence([{ type: "move", x, y, ...pen }])
            }
            pointerSequence([{ type: "up", x: node.x + node.width - 120, y, ...pen }])
            magerie.forceRender()
        }
        stroke(node.y + node.height * 0.25)
        const small = bandThickness(0, 0.5)
        for (let i = 0; i < 4; i++) press("]")   // 12 -> 32
        expect(readout()).toBe("32")
        stroke(node.y + node.height * 0.75)
        const large = bandThickness(0.5, 1)
        console.log(`[#912] stroke thickness at 12: ${small} px, at 32: ${large} px`)
        // Liveness: the first stroke painted.
        expect(small).toBeGreaterThan(4)
        expect(large / small).toBeGreaterThan(2)
        expect(large / small).toBeLessThan(3.4)
    })
})
