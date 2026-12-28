// Vector Frame Auto-Capture Tests (Phase 3)
// Pure capture geometry (point-in-frame, top-most selection, bbox-center
// capture) plus an end-to-end draw-over-a-frame that confirms the committed
// path is tagged with the frame's id.

import React, { useCallback, useState } from "react"
import { describe, test, expect, mountTestHarness, pointerSequence } from "./framework"
import { View } from "magerie-react"
import { NodeGraph, pointInNodeRect, findFrameAtPoint, findCapturingFrameForPath } from "../src/node-graph"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"
import type { Graph, GraphNode, VectorPath, NodeGraphAction } from "../src/node-graph/types"

// Fixtures

function frame(id: string, x: number, y: number, w: number, h: number, rotation = 0): GraphNode {
    return {
        id, type: "vectorFrame", x, y, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: w, height: h, rotation,
        params: { width: w, height: h },
    }
}

function imageNode(id: string, x: number, y: number, w: number, h: number): GraphNode {
    return {
        id, type: "image", x, y, label: id,
        inputs: [], outputs: [], width: w, height: h,
    }
}

/** A 1-anchor path whose bbox center is (cx, cy). */
function pathAt(id: string, cx: number, cy: number): VectorPath {
    return {
        id,
        anchors: [{ x: cx, y: cy, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }],
        closed: false,
        style: { fill: "none", stroke: "#fff", strokeWidth: 1 },
    }
}

// pointInNodeRect

describe("vectorFrame capture - pointInNodeRect", () => {
    const f = frame("vf1", 100, 100, 200, 200)
    test("inside is true", () => expect(pointInNodeRect(f, 150, 150)).toBe(true))
    test("outside is false", () => expect(pointInNodeRect(f, 50, 150)).toBe(false))
    test("edge is inclusive", () => expect(pointInNodeRect(f, 100, 300)).toBe(true))
    test("rotated rect respects rotation", () => {
        const r = frame("vf2", 0, 0, 100, 20, Math.PI / 2) // tall after 90deg about center (50,10)
        // Center (50,10) always inside.
        expect(pointInNodeRect(r, 50, 10)).toBe(true)
        // A point far along the original (unrotated) long axis but off the
        // rotated footprint is outside.
        expect(pointInNodeRect(r, 95, 10)).toBe(false)
    })
})

// findFrameAtPoint

describe("vectorFrame capture - findFrameAtPoint", () => {
    test("returns the frame containing the point", () => {
        const nodes = [imageNode("img", 0, 0, 50, 50), frame("vf1", 100, 100, 200, 200)]
        expect(findFrameAtPoint(nodes, 150, 150)).toBe("vf1")
    })
    test("ignores non-frame nodes", () => {
        const nodes = [imageNode("img", 0, 0, 200, 200)]
        expect(findFrameAtPoint(nodes, 50, 50)).toBe(null)
    })
    test("null when over no frame", () => {
        const nodes = [frame("vf1", 100, 100, 100, 100)]
        expect(findFrameAtPoint(nodes, 500, 500)).toBe(null)
    })
    test("overlapping frames: top-most (last in array) wins", () => {
        const nodes = [frame("under", 0, 0, 300, 300), frame("over", 0, 0, 300, 300)]
        expect(findFrameAtPoint(nodes, 150, 150)).toBe("over")
    })
})

// findCapturingFrameForPath (bbox-center rule)

describe("vectorFrame capture - findCapturingFrameForPath", () => {
    const nodes = [frame("vf1", 100, 100, 200, 200)] // rect [100..300]^2

    test("captures when bbox center is inside", () => {
        expect(findCapturingFrameForPath(nodes, pathAt("p", 200, 200))).toBe("vf1")
    })
    test("does NOT capture when bbox center is outside (grazing the edge)", () => {
        // Path centered at (350,350) - outside the frame even if a tail grazed it.
        expect(findCapturingFrameForPath(nodes, pathAt("p", 350, 350))).toBe(null)
    })
    test("null for a path with no anchors", () => {
        const empty: VectorPath = { id: "e", anchors: [], closed: false, style: { fill: "none", stroke: "#fff", strokeWidth: 1 } }
        expect(findCapturingFrameForPath(nodes, empty)).toBe(null)
    })
})

// End-to-end: drawing over a frame captures the committed path

function CaptureHarness({ seedFrame, log }: { seedFrame: boolean; log: NodeGraphAction[] }) {
    const [graph] = useState<Graph>(() => ({
        // A frame large enough to contain wherever the draw maps in world space.
        nodes: seedFrame ? [frame("vf1", -5000, -5000, 10000, 10000)] : [],
        connections: [],
    }))
    const handleAction = useCallback((a: NodeGraphAction) => { log.push(a) }, [log])
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View testID="capture-root" style={{ width: 800, height: 600, backgroundColor: "#101020" }}>
                        <NodeGraph initialGraph={graph} onAction={handleAction} activeDesignTool="path" />
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

function draw(points: Array<[number, number]>): void {
    pointerSequence([{ type: "down", x: points[0][0], y: points[0][1] }], { flush: "none" })
    for (let i = 1; i < points.length; i++) magerie.injectPointerEvent("move", points[i][0], points[i][1])
    const last = points[points.length - 1]
    pointerSequence([{ type: "up", x: last[0], y: last[1] }])
}

function lastAddVectorPath(log: NodeGraphAction[]): Extract<NodeGraphAction, { type: "addVectorPath" }> | undefined {
    for (let i = log.length - 1; i >= 0; i--) {
        const a = log[i]
        if (a.type === "addVectorPath") return a
    }
    return undefined
}

describe("vectorFrame capture - draw-over (e2e)", () => {
    test("a path drawn over a frame is tagged with the frame id", () => {
        const log: NodeGraphAction[] = []
        mountTestHarness(<CaptureHarness seedFrame={true} log={log} />)
        draw([[300, 300], [340, 320], [380, 360]])
        const add = lastAddVectorPath(log)
        expect(add).toBeTruthy()
        expect(add?.path.frameId).toBe("vf1")
    })

    test("a path drawn with no frame present stays wild", () => {
        const log: NodeGraphAction[] = []
        mountTestHarness(<CaptureHarness seedFrame={false} log={log} />)
        draw([[300, 300], [340, 320], [380, 360]])
        const add = lastAddVectorPath(log)
        expect(add).toBeTruthy()
        expect(add?.path.frameId).toBe(undefined)
    })
})
