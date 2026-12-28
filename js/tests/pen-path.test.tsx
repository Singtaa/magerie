// The Pen tool on the board (PenPathOverlay): click for a corner, drag for a
// curve, Alt to break the handles, Shift for 45°, a press on the first point
// closes, Enter or Escape keeps an open path, Backspace or Cmd+Z steps one
// point back while drawing. A path is one addVectorPath when it is done. The
// draft's geometry is pinned in vector-pen-draft.test.tsx.

import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, flushAll, elementExists, pointerSequence, pressKey, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { TooltipProvider } from "../src/tooltip"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { VectorPath, GraphNode } from "../src/graph-model"
import type { DesignTool } from "../src/components"
import { CMD, CommandRegistry, registerAppCommands } from "../src/commands"
import type { AppCommandContext } from "../src/commands"
import { TOOL_DEFS } from "../src/panels/toolSlots"
import { getRegisteredTooltip } from "../src/tooltip"

const SHIFT = magerie.Modifier.Shift
const ALT = magerie.Modifier.Alt

interface Board {
    log: NodeGraphAction[]
    undos: number
    setTool: (t: DesignTool) => void
}

function mount(opts: { nodes?: GraphNode[]; viewport?: { x: number; y: number; scale: number } } = {}): Board {
    magerie.setWindowSize?.(800, 600)
    const board: Board = { log: [], undos: 0, setTool: () => {} }
    function Harness() {
        const [tool, setTool] = useState<DesignTool>("pen-path")
        board.setTool = setTool
        return (
            <TooltipProvider>
                <NodeGraphTestWrapper
                    initialGraph={{ nodes: opts.nodes ?? [], connections: [] }}
                    onAction={(a: NodeGraphAction) => board.log.push(a)}
                    graphUndo={() => { board.undos++ }}
                    activeDesignTool={tool}
                    initialViewport={opts.viewport}
                />
            </TooltipProvider>
        )
    }
    mountTestHarness(<Harness />)
    advanceFrames(2)
    return board
}

function tap(x: number, y: number, modifiers?: number) {
    pointerSequence([
        { type: "down", x, y, modifiers },
        { type: "up", x, y, modifiers },
    ])
    advanceFrames(1)
}

/** Press at `from`, pull to `to`, lift there. `late` is held from the
 *  second move on, as a key pressed mid-drag. */
function pull(from: [number, number], to: [number, number], modifiers?: number, late?: number) {
    const mid: [number, number] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]
    const lateMods = late !== undefined ? (modifiers ?? 0) | late : modifiers
    pointerSequence([
        { type: "down", x: from[0], y: from[1], modifiers },
        { type: "move", x: mid[0], y: mid[1], modifiers },
        { type: "move", x: to[0], y: to[1], modifiers: lateMods },
        { type: "up", x: to[0], y: to[1], modifiers: lateMods },
    ])
    advanceFrames(1)
}

function hoverAt(x: number, y: number) {
    pointerSequence([{ type: "move", x, y }])
    advanceFrames(1)
}

const enter = () => { pressKey("Enter", "Enter"); advanceFrames(1) }

function adds(b: Board): VectorPath[] {
    return b.log
        .filter((a): a is Extract<NodeGraphAction, { type: "addVectorPath" }> => a.type === "addVectorPath")
        .map(a => a.path)
}

function added(b: Board): VectorPath {
    const all = adds(b)
    expect(all).toHaveLength(1)
    return all[0]
}

const r = (v: number) => Math.round(v * 1000) / 1000
const at = (p: VectorPath) => p.anchors.map(a => [r(a.x), r(a.y)])
const handles = (a: VectorPath["anchors"][number]) => [a.inDx, a.inDy, a.outDx, a.outDy].map(r)

describe("pen path - corners", () => {
    test("three clicks and Enter make one open path of three corners", () => {
        const b = mount()
        tap(100, 100)
        tap(300, 100)
        tap(300, 250)
        // Liveness: the draft is on screen and nothing is committed yet.
        expect(elementExists("pen-path-preview")).toBe(true)
        expect(adds(b)).toHaveLength(0)
        enter()
        const p = added(b)
        expect(p.closed).toBe(false)
        expect(at(p)).toEqual([[100, 100], [300, 100], [300, 250]])
        expect(p.anchors.every(a => a.corner === true)).toBe(true)
        expect(elementExists("pen-path-preview")).toBe(false)
    })

    test("after Enter the next click starts a new path", () => {
        const b = mount()
        tap(100, 100)
        tap(200, 100)
        enter()
        tap(100, 300)
        tap(200, 300)
        enter()
        const all = adds(b)
        expect(all).toHaveLength(2)
        expect(at(all[1])).toEqual([[100, 300], [200, 300]])
        expect(all[0].id === all[1].id).toBe(false)
    })

    test("the rubber band follows the pointer from the last point", () => {
        mount()
        tap(100, 100)
        hoverAt(250, 180)
        expect(elementExists("pen-path-rubber-band")).toBe(true)
    })

    test("a zoomed view places the points where the pointer is in the world", () => {
        const b = mount({ viewport: { x: 0, y: 0, scale: 2 } })
        tap(200, 200)
        tap(400, 200)
        enter()
        expect(at(added(b))).toEqual([[100, 100], [200, 100]])
    })
})

describe("pen path - curves", () => {
    test("a drag after the press pulls mirrored handles", () => {
        const b = mount()
        tap(100, 100)
        pull([300, 100], [340, 140])
        enter()
        const a = added(b).anchors[1]
        expect([r(a.x), r(a.y)]).toEqual([300, 100])
        expect(handles(a)).toEqual([-40, -40, 40, 40])
        expect(a.corner).toBe(undefined)
    })

    test("Alt during the drag moves the out handle alone", () => {
        const b = mount()
        tap(100, 100)
        pointerSequence([
            { type: "down", x: 300, y: 100 },
            { type: "move", x: 320, y: 100 },
            { type: "move", x: 340, y: 100 },
            { type: "move", x: 300, y: 140, modifiers: ALT },
            { type: "up", x: 300, y: 140, modifiers: ALT },
        ])
        advanceFrames(1)
        enter()
        const a = added(b).anchors[1]
        expect(handles(a)).toEqual([-40, 0, 0, 40])
        expect(a.corner).toBe(true)
    })

    test("a press that barely moves is a click: no handles", () => {
        const b = mount()
        tap(100, 100)
        pull([300, 100], [301, 101])
        enter()
        expect(handles(added(b).anchors[1])).toEqual([0, 0, 0, 0])
    })
})

describe("pen path - Shift", () => {
    test("Shift steps the new point to 45° from the last one", () => {
        const b = mount()
        tap(100, 100)
        tap(300, 112, SHIFT)
        enter()
        const p = added(b)
        expect(r(p.anchors[1].y)).toBe(100)
        expect(r(p.anchors[1].x)).toBe(r(100 + Math.hypot(200, 12)))
    })

    test("Shift steps a pulled handle to 45°", () => {
        const b = mount()
        tap(100, 100)
        pull([300, 100], [303, 160], SHIFT)
        enter()
        const a = added(b).anchors[1]
        expect(r(a.outDx)).toBe(0)
    })
})

describe("pen path - closing", () => {
    test("a click on the first point closes the path and commits it", () => {
        const b = mount()
        tap(100, 100)
        tap(300, 100)
        tap(200, 250)
        tap(103, 102)
        const p = added(b)
        expect(p.closed).toBe(true)
        expect(at(p)).toEqual([[100, 100], [300, 100], [200, 250]])
        expect(elementExists("pen-path-preview")).toBe(false)
    })

    test("the first point rings when a click there would close", () => {
        mount()
        tap(100, 100)
        tap(300, 100)
        hoverAt(250, 250)
        // Liveness: the hover reaches the overlay, and far away there is no ring.
        expect(elementExists("pen-path-rubber-band")).toBe(true)
        expect(elementExists("pen-path-close-ring")).toBe(false)
        hoverAt(104, 103)
        expect(elementExists("pen-path-close-ring")).toBe(true)
    })

    test("a drag from the first point shapes the closing curve", () => {
        const b = mount()
        tap(100, 100)
        tap(300, 100)
        tap(200, 250)
        pull([100, 100], [80, 140])
        const p = added(b)
        expect(p.closed).toBe(true)
        expect(handles(p.anchors[0])).toEqual([20, -40, -20, 40])
    })
})

describe("pen path - finishing and stepping back", () => {
    test("Escape keeps an open path, as Enter does", () => {
        const b = mount()
        tap(100, 100)
        tap(300, 100)
        pressKey("Escape", "Escape")
        advanceFrames(1)
        expect(at(added(b))).toEqual([[100, 100], [300, 100]])
    })

    test("one point and Escape leave nothing", () => {
        const b = mount()
        tap(100, 100)
        expect(elementExists("pen-path-preview")).toBe(true)
        pressKey("Escape", "Escape")
        advanceFrames(1)
        expect(adds(b)).toHaveLength(0)
        expect(elementExists("pen-path-preview")).toBe(false)
    })

    test("Backspace removes the last point", () => {
        const b = mount()
        tap(100, 100)
        tap(300, 100)
        tap(300, 250)
        pressKey("Backspace", "Backspace")
        advanceFrames(1)
        enter()
        expect(at(added(b))).toEqual([[100, 100], [300, 100]])
    })

    test("Cmd+Z while drawing removes the last point, not the step before the draft", () => {
        const b = mount()
        // Liveness: with no draft, Cmd+Z reaches the board's undo.
        pressKey("z", "KeyZ", primaryModifier())
        advanceFrames(1)
        expect(b.undos).toBe(1)
        tap(100, 100)
        tap(300, 100)
        tap(300, 250)
        pressKey("z", "KeyZ", primaryModifier())
        advanceFrames(1)
        expect(b.undos).toBe(1)
        enter()
        expect(at(added(b))).toEqual([[100, 100], [300, 100]])
    })

    test("switching tools keeps what was drawn", () => {
        const b = mount()
        tap(100, 100)
        tap(300, 100)
        b.setTool("pointer")
        flushAll()
        advanceFrames(2)
        expect(at(added(b))).toEqual([[100, 100], [300, 100]])
    })
})

describe("pen path - in a Frame", () => {
    // A Frame at (100, 100), 400 x 300; world = screen.
    const vf: GraphNode = {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    }

    test("a click snaps to the Frame's edge and the path joins the Frame", () => {
        const b = mount({ nodes: [vf] })
        tap(103, 200)
        tap(300, 220)
        enter()
        const p = added(b)
        expect(r(p.anchors[0].x)).toBe(100)
        expect(p.frameId).toBe("vf1")
    })

    test("held out: off the Frame, the same click stays where it is", () => {
        const b = mount({ nodes: [vf] })
        tap(603, 450)
        tap(700, 470)
        enter()
        const p = added(b)
        expect(r(p.anchors[0].x)).toBe(603)
        expect(p.frameId).toBe(undefined)
    })
})

describe("pen path - the command", () => {
    test("the Pen is a Tools command with no key, so the palette lists it", () => {
        const registry = new CommandRegistry<AppCommandContext>()
        registerAppCommands(registry)
        // Liveness: its neighbour registers the same way.
        expect(registry.get(CMD.TOOL_STAR)?.category).toBe("Tools")
        const cmd = registry.get(CMD.TOOL_PEN_PATH)
        expect(cmd?.category).toBe("Tools")
        expect(cmd?.shortcut).toBe(undefined)
    })
})

describe("pen path - the names", () => {
    // The new tool is "Pen", as in Figma; the Annotate ink is "Marker". The
    // ids stay: "pen-path" and "pen".
    test("the rail, the tooltips and the commands say Pen and Marker", () => {
        const registry = new CommandRegistry<AppCommandContext>()
        registerAppCommands(registry)
        expect(TOOL_DEFS["pen-path"].label).toBe("Pen")
        expect(getRegisteredTooltip("titlebar.tool.pen-path")?.title).toBe("Pen")
        expect(registry.get(CMD.TOOL_PEN_PATH)?.label).toBe("Pen Tool")
        expect(TOOL_DEFS.pen.label).toBe("Marker")
        expect(getRegisteredTooltip("titlebar.tool.pen")?.title).toBe("Marker")
        expect(registry.get(CMD.TOOL_PEN)?.label).toBe("Marker Tool")
    })
})
