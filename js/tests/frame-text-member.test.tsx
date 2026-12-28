// A text placed with the Text tool inside a Frame joins it at its first
// commit, as a drawn path does: the one addTextObject carries the Frame, the
// Frame's pill counts it and its Contents list it. Placed beside the Frame it
// stays on the board. The selection's W x H label shows with the Pointer's
// box handles only, so it does not stay under a member once another tool is up.
// A placed text is the only selection, as a drawn shape is.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, elementExists, getElement, getText, pointerSequence } from "./framework"
import { showFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, Graph, GraphNode } from "../src/node-graph"
import type { DesignTool } from "../src/components"
import type { VectorPath } from "../src/graph-model"

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true,
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        style: { fill: "#4a7bd0", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
    }
}

let actions: NodeGraphAction[] = []
let board: Graph = { nodes: [], connections: [] }
let setTool: (t: DesignTool) => void = () => {}

function Board({ initialTool, paths }: { initialTool: DesignTool; paths: VectorPath[] }) {
    const [initial] = React.useState<Graph>(() => ({ nodes: [frame()], connections: [], annotations: { strokes: [], paths } }))
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    const [tool, setToolState] = React.useState<DesignTool>(initialTool)
    setTool = setToolState
    board = graph
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => { actions.push(a); handleAction(a) }}
            activeDesignTool={tool}
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            withTooltips
        />
    )
}

function mount(tool: DesignTool, paths: VectorPath[] = []) {
    actions = []
    magerie.injectModifierState(0)
    magerie.setWindowSize(1200, 900)
    mountTestHarness(<Board initialTool={tool} paths={paths} />)
    flushAll()
    advanceFrames(2)
}

const tap = (x: number, y: number) => {
    pointerSequence([{ type: "down", x, y }, { type: "up", x, y }])
    flushAll()
    advanceFrames(2)
}

/** Click, type, Escape: Escape commits the text. */
function placeText(x: number, y: number, text: string) {
    tap(x, y)
    magerie.injectType(text)
    flushAll()
    magerie.injectKey("Escape", "Escape")
    flushAll()
    advanceFrames(2)
}

function added(): Extract<NodeGraphAction, { type: "addTextObject" }>[] {
    return actions.filter((a): a is Extract<NodeGraphAction, { type: "addTextObject" }> => a.type === "addTextObject")
}

describe("frame text member: the Text tool", () => {
    test("placed in a Frame: one addTextObject that carries the Frame; the pill counts it", () => {
        mount("text")
        expect(getText("vector-frame-badge-count-vf1")).toBe("0")
        placeText(200, 200, "Hi")
        expect(elementExists("text-edit-input")).toBe(false)
        const adds = added()
        expect(adds.length).toBe(1)
        expect(adds[0].text.frameId).toBe("vf1")
        expect(actions.filter(a => a.type === "updateTextObject" || a.type === "reparentVectorItem")).toHaveLength(0)
        expect(board.annotations?.texts?.map(t => t.frameId)).toEqual(["vf1"])
        expect(getText("vector-frame-badge-count-vf1")).toBe("1")
    })

    test("placed in a Frame: its Contents list it", () => {
        mount("text")
        placeText(200, 200, "Hi")
        const id = added()[0].text.id
        // V first: the Text tool's placement layer covers the pill.
        setTool("pointer")
        flushAll()
        advanceFrames(2)
        showFrameContents()
        expect(elementExists(`vfrow-${id}`)).toBe(true)
    })

    test("placed beside the Frame: a board text, the pill unchanged", () => {
        mount("text")
        placeText(700, 600, "Hi")
        const adds = added()
        expect(adds.length).toBe(1)
        expect(adds[0].text.frameId).toBeUndefined()
        expect(getText("vector-frame-badge-count-vf1")).toBe("0")
    })
})

describe("frame text member: the W x H label goes with the box handles", () => {
    test("a member selected, then the Text tool: no label; the Pointer brings it back", () => {
        mount("pointer", [rect("p1", 130, 140, 60, 60)])
        tap(160, 170)
        expect(getText("frame-size-label-text")).toBe("60 × 60")
        setTool("text")
        flushAll()
        advanceFrames(2)
        expect(elementExists("frame-size-label")).toBe(false)
        setTool("pointer")
        flushAll()
        advanceFrames(2)
        expect(getText("frame-size-label-text")).toBe("60 × 60")
    })

    test("a text just placed in a Frame: no label under it while the Text tool is up", () => {
        mount("text")
        placeText(200, 200, "Hi")
        expect(added()[0].text.frameId).toBe("vf1")
        expect(elementExists("frame-size-label")).toBe(false)
    })
})

describe("frame text member: a placed text is the only selection", () => {
    test("a shape picked, then a text placed: the text is selected, the shape let go", () => {
        mount("pointer", [rect("p1", 130, 140, 60, 60)])
        tap(160, 170)
        expect(elementExists("vector-path-selection-p1")).toBe(true)
        setTool("text")
        flushAll()
        advanceFrames(2)
        placeText(300, 300, "Hi")
        const id = added()[0].text.id
        setTool("pointer")
        flushAll()
        advanceFrames(2)
        // The Pointer's W x H label is the selection's: centred under the text
        // alone, not under the shape and the text together.
        const t = getElement(`text-object-${id}`)!.getScreenRect()
        const l = getElement("frame-size-label")!.getScreenRect()
        expect({ shape: elementExists("vector-path-selection-p1"), underText: Math.abs(l.x + l.width / 2 - (t.x + t.width / 2)) < 1 })
            .toEqual({ shape: false, underText: true })
    })
})
