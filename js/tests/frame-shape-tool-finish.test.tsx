// A shape tool's drag in a Frame ends as in Figma (#1024): the new shape is
// selected and the tool goes back to Move, so the next drag moves or selects
// instead of drawing again. Rectangle, Ellipse, Line, Polygon and Star, and
// the Pen when its path is done (Enter). Shift still constrains the drag. The
// freehand Path tool keeps drawing, as Figma's Pencil does.

import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, elementExists, pointerSequence, pressKey } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { DesignTool } from "../src/components"
import { vectorPathBounds } from "../src/vector"

const SHIFT = magerie.Modifier.Shift

function frame(): GraphNode {
    return { id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false } }
}

const host: { tool: DesignTool; graph: () => Graph } = { tool: "pointer", graph: () => ({ nodes: [], connections: [] }) }

function Board({ initialTool }: { initialTool: DesignTool }) {
    const { graph, handleAction, actionLog } = useGraphActions({ nodes: [frame()], connections: [], annotations: { strokes: [], paths: [] } })
    const [tool, setTool] = useState<DesignTool>(initialTool)
    host.tool = tool
    host.graph = () => graph
    return (
        <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => handleAction(a)}
            activeDesignTool={tool} onActivatePointerTool={() => setTool("pointer")} initialViewport={{ x: 0, y: 0, scale: 1 }} />
    )
}

function mount(tool: DesignTool) {
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<Board initialTool={tool} />)
    advanceFrames(2)
    flushAll()
}
function drag(from: { x: number; y: number }, to: { x: number; y: number }, modifiers?: number) {
    const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }
    pointerSequence([
        { type: "down", ...from, modifiers },
        { type: "move", ...mid, modifiers },
        { type: "move", ...to, modifiers },
        { type: "up", ...to, modifiers },
    ])
    magerie.forceRender(); flushAll()
}
function tap(x: number, y: number) {
    pointerSequence([{ type: "down", x, y }, { type: "up", x, y }])
    advanceFrames(1)
}
const paths = (): VectorPath[] => host.graph().annotations?.paths ?? []
const selected = (id: string) => elementExists(`vector-path-selection-${id}`)

describe("Frame shape tools end as in Figma (#1024)", () => {
    for (const tool of ["rect", "ellipse", "line", "polygon", "star"] as const) {
        test(`${tool}: the new shape is selected and the tool is back to Move`, () => {
            mount(tool)
            drag({ x: 200, y: 200 }, { x: 300, y: 260 })
            // Liveness: the drag drew one shape, in the Frame.
            expect(paths().map(p => p.frameId)).toEqual(["vf1"])
            const id = paths()[0].id
            expect([host.tool, selected(id)]).toEqual(["pointer", true])
            // The next drag on empty board draws nothing.
            drag({ x: 700, y: 600 }, { x: 800, y: 700 })
            expect(paths().length).toBe(1)
        })
    }

    test("Shift still constrains: an ellipse dragged with Shift is a circle", () => {
        mount("ellipse")
        drag({ x: 200, y: 200 }, { x: 300, y: 240 }, SHIFT)
        expect(paths().length).toBe(1)
        const b = vectorPathBounds(paths()[0])!
        expect(Math.round(b.maxX - b.minX)).toBe(Math.round(b.maxY - b.minY))
        expect([host.tool, selected(paths()[0].id)]).toEqual(["pointer", true])
    })

    test("the Pen: Enter ends the path, which is selected, and the tool is back to Move", () => {
        mount("pen-path")
        tap(200, 200)
        tap(300, 200)
        tap(300, 260)
        pressKey("Enter", "Enter")
        advanceFrames(1)
        magerie.forceRender(); flushAll()
        expect(paths().map(p => p.frameId)).toEqual(["vf1"])
        expect([host.tool, selected(paths()[0].id)]).toEqual(["pointer", true])
    })

    test("the freehand Path tool keeps drawing, as Figma's Pencil", () => {
        mount("path")
        drag({ x: 200, y: 200 }, { x: 300, y: 260 })
        expect(paths().length).toBe(1)
        expect(host.tool).toBe("path")
        drag({ x: 220, y: 300 }, { x: 320, y: 340 })
        expect(paths().length).toBe(2)
    })
})
