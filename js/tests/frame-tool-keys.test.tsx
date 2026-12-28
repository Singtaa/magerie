// Inside a Frame (the Frame selected, a member selected, or points open),
// Figma's tool keys: P is the Pen, L the Line, Shift+L the Arrow, a Line
// with an arrow end. On the board P stays Marker and L stays Lasso. They are
// Frame keys, so a remap moves them; the board's keep their chords.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300; p1 inside it.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, clickAt, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { scopesForTests } from "../src/keybindings/testing"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, Graph, GraphNode } from "../src/node-graph"
import type { DesignTool } from "../src/components"
import type { UserKeybinding } from "../src/keybindings"
import type { VectorPath } from "../src/graph-model"
import { TOOL_DEFS, TOOL_COMMANDS, TOOL_SLOTS } from "../src/panels/toolSlots"
import { CMD } from "../src/commands"
import { registerUiIcons, hasIcon } from "magerie-react"
import { getRegisteredTooltip } from "../src/tooltip"

const SHIFT = magerie.Modifier.Shift

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true, order: 0,
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
    }
}

let tools: string[] = []
let board: Graph = { nodes: [], connections: [] }
let pointerCalls = 0

function Board({ tool, overrides }: { tool: DesignTool; overrides?: UserKeybinding[] }) {
    const initial: Graph = { nodes: [frame()], connections: [], annotations: { strokes: [], paths: [rect("p1", 130, 140, 60, 60)] } }
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    board = graph
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            activeDesignTool={tool}
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            onSetTool={t => { tools.push(t) }}
            onActivatePointerTool={() => { pointerCalls++ }}
            userKeybindings={overrides}
        />
    )
}

function mount(tool: DesignTool = "pointer", overrides?: UserKeybinding[]) {
    tools = []
    pointerCalls = 0
    magerie.setWindowSize(1200, 900)
    mountTestHarness(<Board tool={tool} overrides={overrides} />)
    flushAll()
    advanceFrames(3)
}

function selectFrame() {
    const r = magerie.findElementByTestId("node-vf1")!.getScreenRect()
    pointerSequence([{ type: "down", x: r.x + 20, y: r.y + 20 }, { type: "up", x: r.x + 20, y: r.y + 20 }])
    flushAll()
    advanceFrames(2)
}

function tap(x: number, y: number) {
    clickAt(x, y)
    advanceFrames(1)
}

function key(k: string, code: string, modifiers = 0) {
    magerie.injectKey(k, code, modifiers ? { modifiers } : undefined)
    flushAll()
    advanceFrames(2)
}

describe("Frame tool keys: P Pen, L Line, Shift+L Arrow", () => {
    test("with the Frame selected", () => {
        mount()
        selectFrame()
        expect(scopesForTests()).toContain("node:vectorFrame")
        key("p", "KeyP")
        key("l", "KeyL")
        key("L", "KeyL", SHIFT)
        expect(tools).toEqual(["pen-path", "line", "arrow"])
    })

    test("with a member selected", () => {
        mount()
        tap(160, 170)
        expect(scopesForTests()).toContain("members")
        key("p", "KeyP")
        key("L", "KeyL", SHIFT)
        expect(tools).toEqual(["pen-path", "arrow"])
    })

    test("with a shape's points open", () => {
        mount()
        tap(160, 170)
        key("Enter", "Enter")
        expect(scopesForTests()).toContain("edit:path")
        key("l", "KeyL")
        expect(tools).toEqual(["line"])
    })

    test("on the board P stays Marker and L stays Lasso", () => {
        mount()
        expect(scopesForTests()).not.toContain("node:vectorFrame")
        key("p", "KeyP")
        key("l", "KeyL")
        expect(tools).toEqual(["pen", "lasso"])
    })

    test("Marker's and Lasso's tooltips say what P and L are in a Frame", () => {
        expect(String(getRegisteredTooltip("titlebar.tool.pen")?.details)).toContain("In a Frame, P is the Pen")
        expect(getRegisteredTooltip("titlebar.tool.lasso")?.details).toContain("In a Frame, L is the Line")
    })

    test("a remap moves the Frame's Pen; P is Marker again", () => {
        mount("pointer", [{ commandType: "vectorFrame.toolPen", shortcut: "K" }])
        selectFrame()
        key("k", "KeyK")
        key("p", "KeyP")
        expect(tools).toEqual(["pen-path", "pen"])
    })
})

describe("the Arrow tool", () => {
    test("is listed beside Line in the Vector tools, with its command and icon", () => {
        expect(`${TOOL_DEFS.arrow.label} ${TOOL_DEFS.arrow.icon} ${TOOL_COMMANDS.arrow === CMD.TOOL_ARROW}`).toBe("Arrow ui-shape-arrow true")
        const vector = TOOL_SLOTS.find(s => s.kind === "group" && s.group.groupId === "vector")
        const members = vector?.kind === "group" ? vector.group.members : []
        expect(members.indexOf("arrow")).toBe(members.indexOf("line") + 1)
        registerUiIcons()
        expect(hasIcon("ui-shape-arrow")).toBe(true)
    })

    test("draws a line with an arrow end, then selects it and goes back to Pointer", () => {
        mount("arrow")
        pointerSequence([
            { type: "down", x: 200, y: 200 },
            { type: "move", x: 260, y: 230 },
            { type: "move", x: 320, y: 260 },
            { type: "up", x: 320, y: 260 },
        ])
        magerie.forceRender()
        flushAll()
        advanceFrames(2)
        const made = board.annotations?.paths?.find(p => p.id !== "p1")
        expect(`${made ? "made" : "none"} ${made?.closed} ${made?.style.endMarker} ${made?.style.startMarker}`).toBe("made false arrow undefined")
        expect(pointerCalls).toBe(1)
    })
})
