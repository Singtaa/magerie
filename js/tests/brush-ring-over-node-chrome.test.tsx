// The brush cursor over a node's own chrome tells what a press there does (#912).
//
// A paint tool stands every node's body down so the stroke reaches what is
// under the pointer, but a node's controls, ports and title pill keep their
// press: under the Brush a slider drag still sets the value and a port drag
// still makes a wire. The ring showed over all of them, as if a press there
// painted. It shows only where a press reaches the board's stroke; over
// anything that takes the press itself the cursor is the arrow the Pointer
// tool shows there. No list decides it: the press target under the pointer
// does, so a control added later is covered too.

import React from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, flushAll, beforeEach, afterEach, pressKey, type, getText, pointerSequence } from "./framework"
import { getRect } from "./framework/utils"
import { GraphContentAreaBoard, hoverBoard, releaseBoard } from "./graph-content-area-harness"
import { createGraphNode } from "../src/node-graph"
import { getNodeRegistry } from "../src/nodes"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import { SPAWN_STEP } from "../src/node-graph/spawnPlacement"
import type { GraphContentAreaProps } from "../src/app/testing"

function graph(): Graph {
    return {
        nodes: [
            createGraphNode({ type: "noise", id: "n1", x: 100, y: 100 }),
            createGraphNode({ type: "image", id: "img1", x: 400, y: 100, width: 240, height: 240 }),
            // Its transport's Slider stops every move from bubbling.
            createGraphNode({ type: "videoMonitor", id: "vm1", x: 700, y: 100 }),
        ],
        connections: [],
    }
}

/** What the window shows at the centre of `testId`, reached in one move
 *  straight from the board: "ring", or a cursor style. A control that stops
 *  its moves from bubbling (a title's text, a Slider) hid that arrival from
 *  the board, and the ring stayed. `hit` false: the element is
 *  pointer-transparent under a paint tool (an Image node's body), so it is
 *  never on the hit path. */
function cursorOver(testId: string, from: { x: number; y: number }, hit = true): string {
    hoverBoard(from.x, from.y)
    // Liveness: the ring shows where the move starts.
    expect(magerie._cursorStateForTests!()!.cursor).toBe("custom")
    const r = getRect(testId)
    const x = r.x + r.width / 2, y = r.y + r.height / 2
    hoverBoard(x, y)
    // Liveness: the pointer is on it.
    if (hit) expect(`${testId} ${magerie.hitTestPath(x, y).includes(testId) ? "under the pointer" : magerie.hitTestPath(x, y).slice(-3).join(" > ")}`).toBe(`${testId} under the pointer`)
    const c = magerie._cursorStateForTests!()!
    return `${testId} ${c.cursor === "custom" ? "ring" : c.cursor}`
}

describeIf(magerie._cursorStateForTests?.() !== undefined, "the brush cursor over a node's own chrome (#912)", () => {
    beforeEach(releaseBoard)
    afterEach(() => {
        magerie.clearCustomCursor()
        magerie.setCursorOverride("")
        releaseBoard()
    })

    test("the arrow over a control, a port and the title pill; the ring on the node's body, an image and the board", () => {
        mountTestHarness(<GraphContentAreaBoard graph={graph()} activeTool="brush" />)
        advanceFrames(2)
        const img = getRect("node-img1")
        const board = { x: img.x + img.width + 80, y: img.y + 20 }
        const seen = [
            "param-track-n1-scale",
            "toggle-control-n1-tile-switch",
            "port-n1-n1-out-image",
            "node-title-pill-n1",
            "node-title-n1",
            "video-monitor-volume-slider-vm1",
            "node-preview-n1",
        ].map(id => cursorOver(id, board))
        seen.push(cursorOver("node-img1", board, false))
        hoverBoard(board.x, board.y)
        const c = magerie._cursorStateForTests!()!
        seen.push(`board ${c.cursor === "custom" ? "ring" : c.cursor}`)
        expect(seen).toEqual([
            "param-track-n1-scale arrow",
            "toggle-control-n1-tile-switch arrow",
            "port-n1-n1-out-image arrow",
            "node-title-pill-n1 arrow",
            "node-title-n1 arrow",
            "video-monitor-volume-slider-vm1 arrow",
            "node-preview-n1 ring",
            "node-img1 ring",
            "board ring",
        ])
    })

    // What a press reaches can change under a still pointer: switching to the
    // Brush stands a node's body down, so the ring shows there with no move.
    test("switching to the Brush over a node's body shows the ring without a move", () => {
        const toolRef: React.MutableRefObject<((tool: GraphContentAreaProps["activeTool"]) => void) | null> = { current: null }
        mountTestHarness(<GraphContentAreaBoard graph={graph()} activeTool="pointer" toolRef={toolRef} />)
        advanceFrames(2)
        const r = getRect("node-preview-n1")
        const x = r.x + r.width / 2, y = r.y + r.height / 2
        hoverBoard(x, y)
        // Liveness: the pointer is on the body.
        expect(magerie.hitTestPath(x, y).includes("node-preview-n1")).toBe(true)
        toolRef.current!("brush")
        flushAll()
        advanceFrames(2)
        // A frame: App re-reads what is under the still pointer there.
        magerie.forceRender()
        flushAll()
        const c = magerie._cursorStateForTests!()!
        expect(c.cursor === "custom" ? "ring" : c.cursor).toBe("ring")
    })

    // The board follows the pointer onto a control that stops its moves from
    // bubbling: Tab added at the last board point it had seen (F7).
    test("Tab over a Slider adds at the pointer", () => {
        const added: { x: number; y: number; width?: number; height?: number }[] = []
        mountTestHarness(<GraphContentAreaBoard graph={graph()} activeTool="brush" onAction={(a: NodeGraphAction) => {
            if (a.type === "addNode") added.push(a.node)
        }} />)
        advanceFrames(2)
        const img = getRect("node-img1")
        hoverBoard(img.x + img.width + 80, img.y + 20)
        const r = getRect("video-monitor-volume-slider-vm1")
        const x = r.x + r.width / 2, y = r.y + r.height / 2
        hoverBoard(x, y)
        // Liveness: the pointer is on the slider.
        expect(magerie.hitTestPath(x, y).includes("video-monitor-volume-slider-vm1")).toBe(true)
        magerie.setFocusByTestId("node-graph")
        flushAll()
        pressKey("Tab", "Tab")
        type("omni-search", "sharpen")
        pressKey("Enter", "Enter")
        flushAll()
        expect(added).toHaveLength(1)
        // At the pointer, stepped down-right off the node it is over (F17):
        // the same whole number of steps on both axes.
        const n = added[0]
        const board = getRect("node-graph")
        const vp = JSON.parse(getText("debug-viewport")) as { x: number; y: number; scale: number }
        const steps = (d: number) => Math.round(d / SPAWN_STEP) * SPAWN_STEP
        const dx = n.x + (n.width ?? 0) / 2 - (x - board.x - vp.x) / vp.scale
        const dy = n.y + (n.height ?? 0) / 2 - (y - board.y - vp.y) / vp.scale
        expect(`${Math.abs(dx - steps(dx)) < 2} ${Math.abs(dy - steps(dx)) < 2}`).toBe("true true")
    })

    // Every node kind stands its body down under a paint tool, a kind written
    // later included: only Image, Flipbook, Frame and Brush nodes did, through
    // a prop each one had to be handed. A press on the body's own background
    // reaches the board, so the ring shows there.
    test("every node kind's body takes no press under the Brush", () => {
        const kept: string[] = []
        let checked = 0
        for (const def of getNodeRegistry().getAll()) {
            // The Brush node keeps its controls live while painting (its own
            // pointerEvents opt-in), and they reach its corners.
            if (def.type === "brush") continue
            const graph: Graph = { nodes: [createGraphNode({ type: def.type, id: "k", x: 100, y: 100 })], connections: [] }
            mountTestHarness(<NodeGraphWithProviders initialGraph={graph} toolMode="brush" activeDesignTool={null} />)
            flushAll()
            const el = magerie.findElementByTestId("node-k")
            if (!el) continue
            const r = el.getScreenRect()
            // A corner where the body is the deepest named element: its own
            // background (or a spacer in it), not a control.
            const corners = [[r.x + 3, r.y + 3], [r.x + r.width - 3, r.y + 3], [r.x + 3, r.y + r.height - 3], [r.x + r.width - 3, r.y + r.height - 3]]
            const at = corners.find(([x, y]) => magerie.hitTestPath(x, y).at(-1) === "node-k")
            if (!at) continue
            checked++
            pointerSequence([{ type: "move", x: at[0], y: at[1] }])
            if (magerie._cursorStateForTests!()!.cursor !== "custom") kept.push(`${def.type} at ${magerie.hitTestPath(at[0], at[1]).slice(-3).join(" > ")}`)
        }
        // Liveness: nearly every kind has a corner of its own to press (106 of
        // them when this was written).
        expect(checked).toBeGreaterThan(90)
        expect(kept).toEqual([])
    })
})
