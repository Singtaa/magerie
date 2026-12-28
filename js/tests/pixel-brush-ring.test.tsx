// The Pixel brush's ring (docs/brush-pixel.md). A Pixel brush's size is its
// width in canvas pixels, at any zoom, so the ring is that many pixels of the
// canvas under the pointer: size x (board units per canvas pixel) x zoom
// screen px across. It drew the size as a board-unit radius instead
// (on feat/pixel-brush 5799635d5): twice too wide on a canvas shown 1:1, and a
// 1 px brush on a 1024 canvas in a 220-wide node showed about 9 canvas pixels.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, advanceFrames, stubNative, pointerSequence } from "./framework"
import { getRect } from "./framework/utils"
import { NodeGraph, createGraphNode, NODE_WIDTH, NODE_HEIGHT } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import type { BrushSettings } from "../src/brush"
import { clearCursorImageCache } from "../src/brush"
import { computeContainTransform, nodePaintableSize } from "../src/graph-model"

const ONE_TO_ONE = { id: "small", canvas: 100, x: 60 }    // shown 1:1 in its node
const FINE = { id: "fine", canvas: 1024, x: 360 }         // about 0.2 board units a pixel

function graph(): Graph {
    return {
        nodes: [ONE_TO_ONE, FINE].map(c => {
            const n = createGraphNode({ type: "image", id: c.id, x: c.x, y: 80 })
            n.params = { ...n.params, canvasWidth: c.canvas, canvasHeight: c.canvas }
            return n
        }),
        connections: [],
    }
}

function brush(size: number, pixel: boolean): BrushSettings {
    return {
        size, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.1, blendMode: "normal",
        ...(pixel ? { pixelShape: "round" as const } : {}),
    }
}

/** The OS bitmap's scale: device px on both platforms (BrushCursor's
 *  hardwareCursorPixelScale). */
const hardwareScale = () => magerie.getDevicePixelRatio()

let lastCustom: { width: number } | null = null

function mount(settings: BrushSettings, zoom: number): void {
    clearCursorImageCache()
    const realSet = magerie.setCustomCursor
    const realClear = magerie.clearCustomCursor
    lastCustom = null
    stubNative(magerie, "setCustomCursor", (buf, w, h, hx, hy, scale) => {
        lastCustom = { width: w }
        realSet.call(magerie, buf, w, h, hx, hy, scale)
    })
    stubNative(magerie, "clearCustomCursor", () => {
        lastCustom = null
        realClear.call(magerie)
    })
    mountTestHarness(
        <View style={{ width: 1200, height: 760 }}>
            <NodeGraph initialGraph={graph()} toolMode="brush" brushSettings={settings}
                initialViewport={{ x: 0, y: 0, scale: zoom }} />
        </View>,
    )
    advanceFrames(2)
}

/** The mouse over the middle of a node's picture. */
function over(id: string): void {
    const r = getRect(`node-${id}`)
    pointerSequence([{ type: "move", x: r.x + r.width / 2, y: r.y + r.height / 2 }])
}

/** The ring's diameter in screen px, from whichever of its two paths shows. */
function ring(): number {
    if (magerie.findElementByTestId("brush-cursor")) return Math.round(getRect("brush-cursor").width)
    if (!lastCustom) throw new Error("no ring: neither in the frame nor an OS bitmap")
    return Math.round(lastCustom.width / hardwareScale())
}

/** Board units per canvas pixel of a node, as painting fits its canvas. */
function boardUnitsPerPixel(id: string, canvas: number): number {
    const n = graph().nodes.find(node => node.id === id)!
    const box = nodePaintableSize("image", n.width ?? NODE_WIDTH, n.height ?? NODE_HEIGHT)
    return computeContainTransform(box.w, box.h, canvas, canvas).scale
}

describe("the Pixel brush's ring counts canvas pixels", () => {
    beforeEach(() => magerie.setCursorOverride(""))
    afterEach(() => {
        mountTestHarness(<View />)
        magerie.clearCustomCursor()
        magerie.setCursorOverride("")
    })

    test("on a canvas shown 1:1 the ring is size x zoom across, at zoom 1, 2 and 4; any other brush keeps 2 x size", () => {
        const seen: string[] = []
        for (const zoom of [1, 2, 4]) {
            for (const size of [6, 10, 40]) {
                mount(brush(size, true), zoom)
                over(ONE_TO_ONE.id)
                // Liveness: the canvas is shown 1:1, and the node at this zoom.
                expect(boardUnitsPerPixel(ONE_TO_ONE.id, ONE_TO_ONE.canvas)).toBe(1)
                expect(Math.round(getRect(`node-${ONE_TO_ONE.id}`).width / zoom)).toBe(graph().nodes[0].width ?? NODE_WIDTH)
                const pixel = ring()
                mount(brush(size, false), zoom)
                over(ONE_TO_ONE.id)
                seen.push(`zoom ${zoom} size ${size}: pixel ${pixel}, soft ${ring()}`)
            }
        }
        const want: string[] = []
        for (const zoom of [1, 2, 4]) {
            for (const size of [6, 10, 40]) want.push(`zoom ${zoom} size ${size}: pixel ${size * zoom}, soft ${size * 2}`)
        }
        expect(seen).toEqual(want)
    })

    test("on a fine canvas the ring is that canvas's pixels, and it follows the canvas under the pointer", () => {
        mount(brush(40, true), 2)
        over(FINE.id)
        const fine = ring()
        over(ONE_TO_ONE.id)
        const small = ring()
        const unit = boardUnitsPerPixel(FINE.id, FINE.canvas)
        // Liveness: the fine canvas is finer than the board.
        expect(unit).toBeLessThan(0.5)
        expect(`fine ${fine}, 1:1 ${small}`).toBe(`fine ${Math.round(40 * unit * 2)}, 1:1 ${40 * 2}`)
    })

    test("a zoom with the pointer still resizes the ring", () => {
        mount(brush(10, true), 1)
        over(ONE_TO_ONE.id)
        const before = ring()
        const nodeBefore = getRect(`node-${ONE_TO_ONE.id}`).width
        magerie.injectMagnifyOnElement("node-graph", 1.0)
        advanceFrames(2)
        const zoom = getRect(`node-${ONE_TO_ONE.id}`).width / nodeBefore
        // Liveness: the board zoomed.
        expect(zoom).toBeGreaterThan(1.5)
        expect(`${before} then ${ring()}`).toBe(`10 then ${Math.round(10 * zoom)}`)
    })
})
