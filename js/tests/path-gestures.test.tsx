// clickPath / dragPath / pathScreenPoint (#922 L1): a gesture on a Path aims
// at a point of its own geometry, under every ancestor transform.
//
// L1 asked whether pointer dispatch skips the board's vector-layer transform
// while bounds queries apply it (frame-states-e2e drove its drags at an
// identity viewport for that). It does not: a press at the path's screen
// point reaches it at every pan and zoom. What had no transform is
// getPathBounds, whose bounds are element-local; pathScreenPoint maps them.

import React from "react"
import { View, Path } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, pressReceipt, pathScreenPoint, clickPath, dragPath } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { FrameState } from "../src/node-types"

function Shapes({ downs, covered = false }: { downs: string[]; covered?: boolean }) {
    return (
        <View testID="root" style={{ width: 800, height: 600 }}>
            <View style={{ position: "absolute", left: 200, top: 150, width: 200, height: 200, transform: [{ rotate: "30deg" }, { scale: 1.5 }] }}>
                {/* Off the layout box's centre, so click() at that centre misses it. */}
                <Path testID="square" d="M 130 130 L 190 130 L 190 190 L 130 190 Z"
                    style={{ position: "absolute", left: 0, top: 0, width: 200, height: 200, fill: "#ff0000" }}
                    onPointerDown={() => downs.push("square")} />
            </View>
            {/* An open stroke: its bounds centre is off the shape. */}
            <Path testID="ell" d="M 520 100 L 520 260 L 680 260"
                style={{ position: "absolute", left: 0, top: 0, width: 800, height: 600, fill: "none", stroke: "#00ff00", strokeWidth: 4 }}
                onPointerDown={() => downs.push("ell")} />
            {covered && <View testID="cover" style={{ position: "absolute", left: 500, top: 80, width: 200, height: 200, backgroundColor: "#202020" }} onPointerDown={() => downs.push("cover")} />}
        </View>
    )
}

describe("clickPath aims at the path's own geometry (#922 L1)", () => {
    test("a path in a rotated, scaled parent: clickPath reaches it, click() at the layout centre does not", () => {
        const downs: string[] = []
        mountTestHarness(<Shapes downs={downs} />)
        flushAll()
        // The premise: the layout rect's centre is not on the shape.
        expect(pressReceipt("square").reachedTarget).toBe(false)
        const p = clickPath("square")
        expect(downs).toEqual(["square"])
        expect(magerie.hitTestAt(p.x, p.y)).toBe("square")
    })

    test("an open stroke whose bounds centre is off the shape", () => {
        const downs: string[] = []
        mountTestHarness(<Shapes downs={downs} />)
        flushAll()
        expect(magerie.hitTestPath(600, 180).includes("ell")).toBe(false)
        clickPath("ell")
        expect(downs).toEqual(["ell"])
    })

    test("a covered path throws, naming what takes the press", () => {
        const downs: string[] = []
        mountTestHarness(<Shapes downs={downs} covered />)
        flushAll()
        expect(() => pathScreenPoint("ell")).toThrow("cover")
        expect(downs).toEqual([])
        // Liveness: the uncovered path in the same mount still resolves.
        clickPath("square")
        expect(downs).toEqual(["square"])
    })
})

function frame(id: string, x: number, y: number, w: number, h: number, extraParams: Record<string, unknown>): GraphNode {
    return {
        id, type: "vectorFrame", x, y, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: w, height: h, params: { width: w, height: h, ...extraParams },
    }
}

function memberRect(id: string, x: number, y: number, size: number, frameId: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + size, y), a(x + size, y + size), a(x, y + size)], closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId,
    }
}

describe("dragPath on a Frame member follows the board's pan and zoom (#922 L1)", () => {
    for (const vp of [{ x: 0, y: 0, scale: 1 }, { x: 120, y: 60, scale: 2 }, { x: -40, y: 30, scale: 0.5 }]) {
        test(`at viewport ${vp.x},${vp.y} x${vp.scale}, the drag moves the member by its screen delta over the scale`, () => {
            const log: NodeGraphAction[] = []
            const states: FrameState[] = [
                { id: "s0", holdSec: 0.5, overrides: {} },
                { id: "s1", holdSec: 0.5, overrides: {} },
            ]
            const graph: Graph = {
                nodes: [frame("vf1", 100, 100, 300, 300, { states, activeState: 1 })],
                connections: [],
                annotations: { strokes: [], paths: [memberRect("m1", 150, 150, 100, "vf1")] },
            }
            mountTestHarness(
                <NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)}
                    activeDesignTool="pointer" initialViewport={vp} />,
            )
            flushAll()
            // The member's world centre (200, 200), through the viewport.
            const p = pathScreenPoint("vector-path-m1")
            expect(Math.abs(p.x - (200 * vp.scale + vp.x)) <= 1).toBe(true)
            expect(Math.abs(p.y - (200 * vp.scale + vp.y)) <= 1).toBe(true)

            // 30 x -25 board units keeps every edge and the centre clear of the
            // frame's guides (their snap reach grows as the zoom falls).
            dragPath("vector-path-m1", 30 * vp.scale, -25 * vp.scale)
            const write = [...log].reverse().find(a => a.type === "paramChange" && a.paramKey === "states" && !a.interim)
            expect(write).toBeTruthy()
            const t = write!.type === "paramChange" ? (write!.value as FrameState[])[1].overrides.m1?.transform?.translate : undefined
            expect(t).toBeTruthy()
            expect(Math.abs(t!.x - 30) < 0.5).toBe(true)
            expect(Math.abs(t!.y + 25) < 0.5).toBe(true)
        })
    }
})
