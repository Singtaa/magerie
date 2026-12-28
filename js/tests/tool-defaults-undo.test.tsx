// #992: a committed style edit writes the next shape's (or text's) default
// (#516); undoing the edit puts that default back, redo writes it again.
// Driven through GraphContentArea, where App's defaults are written.

import React, { useMemo, useState } from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, pointerSequence, click, getElement, beforeEach, afterEach } from "./framework"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import { DEFAULT_TEXT_TOOL_DEFAULTS } from "../src/node-graph"
import type { Graph, NodeGraphAction, TextToolDefaults } from "../src/node-graph"
import type { VectorPath, VectorPathStyle } from "../src/graph-model"
import type { GraphContentAreaProps } from "../src/app/testing"

const INK: VectorPathStyle = { fill: "none", stroke: "#f5f5f5", strokeWidth: 2 } // eslint-disable-line magerie/no-raw-hex-colors -- the app's vector ink default
const GREY = "#555555" // eslint-disable-line magerie/no-raw-hex-colors -- the issue's fill

interface Board {
    log: NodeGraphAction[]
    vector: VectorPathStyle
    text: TextToolDefaults
    dispatch: React.MutableRefObject<((a: NodeGraphAction) => void) | null>
    undo: React.MutableRefObject<(() => void) | null>
    redo: React.MutableRefObject<(() => void) | null>
    /** A write outside history, as the swatch's stroke is. */
    setVector: (style: VectorPathStyle) => void
}

function mount(graph: Graph, tool: GraphContentAreaProps["activeTool"]): Board {
    const b: Board = { log: [], vector: INK, text: DEFAULT_TEXT_TOOL_DEFAULTS, dispatch: { current: null }, undo: { current: null }, redo: { current: null }, setVector: () => {} }
    // App's default state (App.tsx).
    function WithDefaults() {
        const [vectorStyle, setVectorStyle] = useState(INK)
        const [text, setText] = useState(DEFAULT_TEXT_TOOL_DEFAULTS)
        b.vector = vectorStyle
        b.text = text
        b.setVector = setVectorStyle
        const toolDefaults = useMemo(() => ({
            vectorStyle,
            onVectorStyleChange: setVectorStyle,
            textToolDefaults: text,
            onTextToolDefaultsChange: (patch: Partial<TextToolDefaults>) => setText(prev => ({ ...prev, ...patch })),
        }), [vectorStyle, text])
        return (
            <GraphContentAreaBoard
                graph={graph} activeTool={tool} onAction={(a) => b.log.push(a)}
                dispatchRef={b.dispatch} undoRef={b.undo} redoRef={b.redo} toolDefaults={toolDefaults}
            />
        )
    }
    mountTestHarness(<WithDefaults />)
    advanceFrames(2)
    return b
}

const empty = (): Graph => ({ nodes: [], connections: [], annotations: { strokes: [], paths: [], texts: [] } })

function drawCircle(b: Board, x: number, y: number): VectorPath {
    const before = b.log.length
    pointerSequence([
        { type: "down", x, y },
        { type: "move", x: x + 30, y: y + 30 },
        { type: "move", x: x + 60, y: y + 60 },
        { type: "up", x: x + 60, y: y + 60 },
    ])
    flushAll()
    const add = b.log.slice(before).find((a): a is Extract<NodeGraphAction, { type: "addVectorPath" }> => a.type === "addVectorPath")
    if (!add) throw new Error("no circle drawn")
    return add.path
}

function step(ref: React.MutableRefObject<(() => void) | null>): void {
    ref.current!()
    flushAll()
}

describe("undo restores the next-shape style an edit wrote (#992)", () => {
    beforeEach(releaseBoard)
    afterEach(releaseBoard)

    test("fill none, restyle to 555555, Cmd+Z: the next circle is unfilled", () => {
        const b = mount(empty(), "ellipse")
        const first = drawCircle(b, 300, 300)
        expect(first.style.fill).toBe("none")

        b.dispatch.current!({ type: "setVectorPathStyle", pathId: first.id, style: { ...first.style, fill: GREY } })
        flushAll()
        expect(b.vector.fill).toBe(GREY)

        step(b.undo)
        expect(b.vector.fill).toBe("none")
        step(b.redo)
        expect(b.vector.fill).toBe(GREY)
        step(b.undo)

        expect(drawCircle(b, 500, 300).style.fill).toBe("none")
    })

    test("a multi-path edit's patch: undo puts the default back", () => {
        const b = mount(empty(), "ellipse")
        const ids = [drawCircle(b, 300, 300).id, drawCircle(b, 500, 300).id]
        b.dispatch.current!({ type: "setVectorPathStyles", pathIds: ids, patch: { fill: GREY } })
        flushAll()
        expect(b.vector.fill).toBe(GREY)

        step(b.undo)
        expect(b.vector.fill).toBe("none")
    })

    test("a field written since (the swatch's stroke) stays through the undo", () => {
        const b = mount(empty(), "ellipse")
        const first = drawCircle(b, 300, 300)
        b.dispatch.current!({ type: "setVectorPathStyle", pathId: first.id, style: { ...first.style, fill: GREY, stroke: "#00ff00" } }) // eslint-disable-line magerie/no-raw-hex-colors -- a stroke the test reads back
        flushAll()
        b.setVector({ ...b.vector, stroke: "#ff0000" }) // eslint-disable-line magerie/no-raw-hex-colors -- the swatch's colour
        flushAll()

        step(b.undo)
        expect(b.vector.fill).toBe("none")
        expect(b.vector.stroke).toBe("#ff0000") // eslint-disable-line magerie/no-raw-hex-colors -- the swatch's colour
    })
})

describe("undo restores the text defaults an edit wrote (#992)", () => {
    beforeEach(releaseBoard)
    afterEach(releaseBoard)

    test("Bold on a text, Cmd+Z: the next text is regular", () => {
        const seed = { id: "t1", x: 300, y: 300, text: "Hello", fontFamily: DEFAULT_TEXT_TOOL_DEFAULTS.fontFamily, fontSize: 24, color: "#7c3aed" } // eslint-disable-line magerie/no-raw-hex-colors -- object ink, not theme chrome
        const b = mount({ ...empty(), annotations: { strokes: [], paths: [], texts: [seed] } }, "pointer")
        const r = getElement("text-object-t1")!.getScreenRect()
        pointerSequence([{ type: "down", x: r.x + r.width / 2, y: r.y + r.height / 2 }, { type: "up", x: r.x + r.width / 2, y: r.y + r.height / 2 }])
        flushAll()
        click("text-fmt-bold")
        flushAll()
        expect(b.log.some(a => a.type === "setTextObjectStyle")).toBe(true)
        expect(b.text.fontWeight).toBe(700)

        step(b.undo)
        expect(b.text.fontWeight).toBe(400)
        step(b.redo)
        expect(b.text.fontWeight).toBe(700)
    })
})
