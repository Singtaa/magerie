// Stamp Stroke — bake a brush stroke that follows a vector path's contour onto
// an image node's active layer.
//
//  A. Stamp panel  — the vector style bar's Stamp popover (host-supplied
//                    pressure curve, target readout, enabled/disabled button
//                    + hint).
//  B. Target pick  — resolveStampTargetNode (top-most overlap, skip instance /
//                    upstream-driven, empty board) and the looser
//                    resolveBakeTargetNode.
//  C. Native bake  — stampPathStroke lays brush pixels along the contour, leaves
//                    away regions clear, strokes a closed loop's perimeter (not
//                    its interior), rejects a degenerate path.

import React from "react"
import { describe, test, expect, mountTestHarness, getText, elementExists, click, flushAll } from "./framework"
import { withAppProviders } from "./framework/providers"
import { Text } from "magerie-react"
import { VectorStampPanel } from "../src/node-graph"
import { stampPathStroke, resolveStampTargetNode, resolveBakeTargetNode } from "../src/node-graph/stampPathStroke"
import { rectAnchors } from "../src/vector"
import type { VectorPath, VectorPathStyle } from "../src/graph-model"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { BrushSettings } from "../src/brush"

interface Readback { data: Uint8Array; width: number; height: number }

const STYLE: VectorPathStyle = { fill: "none", stroke: "#ffffff", strokeWidth: 2 }

const linePath = (x0: number, y0: number, x1: number, y1: number): VectorPath => ({
    id: "line",
    anchors: [
        { x: x0, y: y0, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
        { x: x1, y: y1, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
    ],
    closed: false,
    style: STYLE,
})

const closedRect = (x: number, y: number, w: number, h: number): VectorPath => ({
    id: "rect", anchors: rectAnchors(x, y, w, h), closed: true, style: STYLE,
})

const imageNode = (id: string, x: number, y: number, w: number, h: number, extra: Partial<GraphNode> = {}): GraphNode => ({
    id, type: "image", x, y, width: w, height: h, label: id, inputs: [], outputs: [], params: {}, ...extra,
})

// A. The Stamp popover panel

describe("VectorStampPanel", () => {
    const noop = () => {}
    const mountPanel = (targetLabel: string | null, onStamp: () => void = noop) => {
        mountTestHarness(withAppProviders(
            <VectorStampPanel
                renderPressureCurve={() => <Text testID="my-pressure-widget">curve</Text>}
                targetLabel={targetLabel}
                onStamp={onStamp}
            />,
        ))
        flushAll()
    }

    test("renders the host-supplied pressure widget (the escape hatch)", () => {
        mountPanel("Image 1")
        expect(elementExists("my-pressure-widget")).toBe(true)
    })

    test("with a target: readout names the node, button fires, no hint", () => {
        let clicks = 0
        mountPanel("Image 3", () => { clicks++ })
        expect(getText("vector-stamp-target")).toBe("Image 3")
        expect(elementExists("vector-stamp-hint")).toBe(false)
        click("vector-stamp-button")
        expect(clicks).toBe(1)
    })

    test("no target: readout 'None', button disabled with an explanatory hint", () => {
        let clicks = 0
        mountPanel(null, () => { clicks++ })
        expect(getText("vector-stamp-target")).toBe("None")
        expect(getText("vector-stamp-hint")).toBe("No image node under path")
        click("vector-stamp-button")
        expect(clicks).toBe(0)
    })
})

// B. Target resolution

describe("resolveStampTargetNode", () => {
    const path = linePath(20, 20, 44, 44) // world bounds ~[20,44]

    test("picks the top-most (last in array) overlapping image node", () => {
        const under = imageNode("under", 0, 0, 64, 64)
        const over = imageNode("over", 0, 0, 64, 64)
        expect(resolveStampTargetNode(path, [under, over], [])?.id).toBe("over")
    })

    test("null when the path sits over empty board", () => {
        const far = imageNode("far", 500, 500, 64, 64)
        expect(resolveStampTargetNode(path, [far], [])).toBe(null)
    })

    test("skips image instances", () => {
        const inst = imageNode("inst", 0, 0, 64, 64, { instanceOf: "src" })
        expect(resolveStampTargetNode(path, [inst], [])).toBe(null)
    })

    test("skips upstream-driven image nodes (can't be painted)", () => {
        const driven = imageNode("driven", 0, 0, 64, 64)
        const conn: Connection = { id: "c", fromNodeId: "x", fromPortId: "out", toNodeId: "driven", toPortId: "in-image" }
        expect(resolveStampTargetNode(path, [driven], [conn])).toBe(null)
    })
})

describe("resolveBakeTargetNode", () => {
    const path = linePath(20, 20, 44, 44)

    test("accepts an upstream-driven node a stamp would skip (bake writes via Color Drop)", () => {
        const driven = imageNode("driven", 0, 0, 64, 64)
        const conn: Connection = { id: "c", fromNodeId: "x", fromPortId: "out", toNodeId: "driven", toPortId: "in-image" }
        expect(resolveStampTargetNode(path, [driven], [conn])).toBe(null)
        expect(resolveBakeTargetNode(path, [driven])?.id).toBe("driven")
    })

    test("still skips instances and empty board", () => {
        expect(resolveBakeTargetNode(path, [imageNode("inst", 0, 0, 64, 64, { instanceOf: "src" })])).toBe(null)
        expect(resolveBakeTargetNode(path, [imageNode("far", 500, 500, 64, 64)])).toBe(null)
    })
})

// C. Native bake (pixel level)

describe("stampPathStroke - native bake", () => {
    const gpu = magerie?.gpu
    const canvas = magerie?.canvas
    const available = !!(gpu?.createBlankTexture && gpu.readbackTexture && gpu.hasTexture && canvas?.create)
    const redBrush: BrushSettings = { size: 6, color: { r: 1, g: 0, b: 0 }, opacity: 1, spacing: 0.1, blendMode: "normal" }
    const node = { x: 0, y: 0, width: 64, height: 64 }
    const px = (tex: Readback, x: number, y: number) => {
        const i = (y * tex.width + x) * 4
        return { r: tex.data[i], g: tex.data[i + 1], b: tex.data[i + 2], a: tex.data[i + 3] }
    }

    test("lays brush pixels along an open contour, clear away from it", () => {
        expect(available).toBe(true)
        const base = gpu!.createBlankTexture(64, 64, 0, 0, 0, 0)!
        const res = stampPathStroke({
            path: linePath(12, 32, 52, 32), brushSettings: redBrush, node,
            canvasW: 64, canvasH: 64, baseLayerTextureId: base,
        })
        expect(res).not.toBe(null)
        const tex = gpu!.readbackTexture(res!.finalTextureId)! as Readback
        const on = px(tex, 32, 32)
        expect(on.a).toBeGreaterThan(150)
        expect(on.r).toBeGreaterThan(150)
        expect(px(tex, 32, 6).a).toBeLessThan(60) // far above the line
        res!.release()
        if (gpu!.hasTexture(base)) gpu!.releaseTexture(base)
    })

    test("a closed path strokes the perimeter, not the interior", () => {
        expect(available).toBe(true)
        const base = gpu!.createBlankTexture(64, 64, 0, 0, 0, 0)!
        const res = stampPathStroke({
            path: closedRect(16, 16, 32, 32), brushSettings: redBrush, node, // rect [16,48]
            canvasW: 64, canvasH: 64, baseLayerTextureId: base,
        })
        expect(res).not.toBe(null)
        const tex = gpu!.readbackTexture(res!.finalTextureId)! as Readback
        expect(px(tex, 32, 16).a).toBeGreaterThan(120) // on the top edge
        expect(px(tex, 32, 32).a).toBeLessThan(60)     // interior stays clear
        res!.release()
        if (gpu!.hasTexture(base)) gpu!.releaseTexture(base)
    })

    test("a degenerate single-anchor path stamps nothing", () => {
        expect(available).toBe(true)
        const base = gpu!.createBlankTexture(64, 64, 0, 0, 0, 0)!
        const degenerate: VectorPath = {
            id: "d", anchors: [{ x: 5, y: 5, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }], closed: false, style: STYLE,
        }
        const res = stampPathStroke({
            path: degenerate, brushSettings: redBrush, node, canvasW: 64, canvasH: 64, baseLayerTextureId: base,
        })
        expect(res).toBe(null)
        if (gpu!.hasTexture(base)) gpu!.releaseTexture(base)
    })
})
