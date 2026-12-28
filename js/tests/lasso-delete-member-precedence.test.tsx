// Delete with a lasso up AND a Frame member selected (hero-video prep, 5 Oct).
//
// A lasso selection stays up after its paste commits (and after a tool
// switch), and its Delete shares the members scope with the member deletes.
// Selecting a Frame shape with the pointer tool and pressing Delete once
// erased the pixels under the OLD marquee (on a hidden layer, in the field)
// and left the shape. The member a person just picked is the thing Delete
// means: with the pointer tool and a member selected, the lasso's Delete
// hands off to the member delete. With the path's points open, the path
// editor's Delete (edit:path, above the members) takes a selected point.
//
// Liveness: the second Delete, with no member selected, DOES erase under the
// lasso, so the selection really was up for the first one.

import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, advanceFrames, elementExists, expectElement, primaryModifier, pointerSequence } from "./framework"
import { View, Pressable } from "magerie-react"
import { paintStrokeOnNode } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { TooltipProvider } from "../src/tooltip"
import { createGraphNode } from "../src/node-graph"
import { useShortcut } from "../src/keybindings"
import { ActionLog } from "../src/actions"
import type { NodeGraphAction, Graph, ToolMode } from "../src/node-graph"
import type { GraphNode, VectorPath } from "../src/graph-model"
import type { DesignTool } from "../src/components"

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 520, y: 100, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        width: 300, height: 300, params: { width: 300, height: 300 },
    }
}

function memberRect(): VectorPath {
    const a = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id: "p1", frameId: "vf1", closed: true,
        anchors: [a(580, 160), a(680, 160), a(680, 260), a(580, 260)],
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
    }
}

/** A board-scope Cmd+D, mounted late so it is the newest in its scope: the
 *  member duplicate beats it only by the members scope, not by mount order. */
const boardStubCalls: string[] = []
function BoardCmdD() {
    useShortcut("Cmd+D", () => { boardStubCalls.push("Cmd+D") }, { scope: "board" })
    return null
}

function Harness({ graph, log, actionLog }: { graph: Graph; log: NodeGraphAction[]; actionLog: ActionLog }) {
    const [tool, setTool] = useState<ToolMode>("select")
    const [design, setDesign] = useState<DesignTool | null>(null)
    const [boardStub, setBoardStub] = useState(false)
    const btn = (id: string, onPress: () => void) => (
        <Pressable testID={id} onPress={onPress}><View style={{ width: 1, height: 1 }} /></Pressable>
    )
    return (
        <View style={{ width: 1100, height: 800 }}>
            <View style={{ flexDirection: "row", height: 2 }}>
                {btn("t-brush", () => { setDesign(null); setTool("brush") })}
                {btn("t-lasso", () => { setTool("select"); setDesign("lasso") })}
                {btn("t-pointer", () => { setTool("select"); setDesign("pointer") })}
                {btn("t-pen", () => { setTool("select"); setDesign("pen-path") })}
                {btn("t-board-stub", () => setBoardStub(true))}
            </View>
            <View style={{ flex: 1 }}>
                <TooltipProvider>
                    <NodeGraphTestWrapper
                        initialGraph={graph}
                        onAction={(a: NodeGraphAction) => log.push(a)}
                        toolMode={tool}
                        activeDesignTool={design}
                        actionLog={actionLog}
                        renderAround={ng => <>{ng}{boardStub && <BoardCmdD />}</>}
                    />
                </TooltipProvider>
            </View>
        </View>
    )
}

function tapAt(x: number, y: number) {
    pointerSequence([
        { type: "down", x, y },
        { type: "up", x, y },
    ])
}

function lassoRect(x0: number, y0: number, x1: number, y1: number) {
    const pts: Array<[number, number]> = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
    pointerSequence([{ type: "down", x: pts[0][0], y: pts[0][1] }])
    for (const [x, y] of pts.slice(1)) { pointerSequence([{ type: "move", x, y }]) }
    pointerSequence([{ type: "up", x: pts[3][0], y: pts[3][1] }])
    advanceFrames(2)
}

/** Paint the Image node and lasso its middle. Returns the paint scope's
 *  entry count. */
function paintAndLasso(log: NodeGraphAction[], actionLog: ActionLog): number {
    if (!magerie.gpu || !magerie.canvas) throw new Error("needs the GPU canvas")
    const img = createGraphNode({ type: "image", id: "img", x: 100, y: 100, label: "Pond" })
    const graph: Graph = { nodes: [img, frame()], connections: [], annotations: { strokes: [], paths: [memberRect()] } }
    magerie.setWindowSize?.(1100, 800)
    mountTestHarness(<Harness graph={graph} log={log} actionLog={actionLog} />)
    flushAll()
    click("t-brush")
    paintStrokeOnNode("img", 60, 0, { steps: 4 })
    advanceFrames(3)
    const paintScope = actionLog.getActionsByScope("node:img").length
    expect(paintScope > 0).toBe(true)
    click("t-lasso")
    const r = magerie.findElementByTestId("node-img")!.getScreenRect()
    lassoRect(r.x + 40, r.y + 40, r.x + r.width - 40, r.y + r.width - 40)
    return paintScope
}

/** Back to the pointer, then select the Frame's shape. */
function selectShape() {
    click("t-pointer")
    const f = magerie.findElementByTestId("node-vf1")!.getScreenRect()
    tapAt(f.x + 110, f.y + 110)
}

describe("Delete with a lasso up and a Frame member selected", () => {
    test("with the points open and one selected, Delete removes the point, not the path or the pixels", () => {
        const log: NodeGraphAction[] = []
        const actionLog = new ActionLog()
        const paintScope = paintAndLasso(log, actionLog)
        selectShape()
        magerie.injectKey("Enter", "Enter")
        flushAll()
        advanceFrames(1)
        click("vector-anchor-0")
        advanceFrames(1)
        magerie.injectKey("Delete", "Delete")
        flushAll()
        // The last edit: the anchor tap commits its own (unmoved) one first.
        const edits = log.filter(a => a.type === "updateVectorPath" && a.pathId === "p1")
        const edit = edits[edits.length - 1]
        expect(edit?.type === "updateVectorPath" ? edit.anchors.length : 0).toBe(3)
        expect(log.some(a => a.type === "removeVectorPath" || a.type === "removeVectorPaths")).toBe(false)
        expect(actionLog.getActionsByScope("node:img").length).toBe(paintScope)
    })

    test("an open pen draft's Backspace steps it back, not the pixels under the lasso", () => {
        const log: NodeGraphAction[] = []
        const actionLog = new ActionLog()
        const paintScope = paintAndLasso(log, actionLog)
        click("t-pen")
        for (const [x, y] of [[900, 500], [980, 520], [980, 600]]) { tapAt(x, y); advanceFrames(1) }
        magerie.injectKey("Backspace", "Backspace")
        flushAll()
        expect(actionLog.getActionsByScope("node:img").length).toBe(paintScope)
        // Liveness: the draft lost its last point.
        magerie.injectKey("Enter", "Enter")
        flushAll()
        const added = log.find(a => a.type === "addVectorPath")
        expect(added?.type === "addVectorPath" ? added.path.anchors.length : 0).toBe(2)
    })

    test("Cmd+D with a shape and a lasso up duplicates the shape and keeps the lasso", () => {
        const log: NodeGraphAction[] = []
        const actionLog = new ActionLog()
        paintAndLasso(log, actionLog)
        selectShape()
        boardStubCalls.length = 0
        click("t-board-stub")
        magerie.setFocusByTestId("node-graph")
        flushAll()
        magerie.injectKey("d", "KeyD", { modifiers: primaryModifier() })
        flushAll()
        expect(log.some(a => a.type === "duplicateFrameMembers")).toBe(true)
        expect(actionLog.getActions().some(a => a.label === "Deselect")).toBe(false)
        expect(boardStubCalls).toEqual([])
        // Liveness: with no member selected, the same chord reaches the stub.
        // Below the Frame, clear of the inspector right of it.
        tapAt(700, 750)
        magerie.setFocusByTestId("node-graph")
        flushAll()
        magerie.injectKey("d", "KeyD", { modifiers: primaryModifier() })
        flushAll()
        expect(boardStubCalls).toEqual(["Cmd+D"])
    })

    test("Cmd+D with only a lasso up deselects it", () => {
        const log: NodeGraphAction[] = []
        const actionLog = new ActionLog()
        paintAndLasso(log, actionLog)
        click("t-pointer")
        magerie.setFocusByTestId("node-graph")
        flushAll()
        magerie.injectKey("d", "KeyD", { modifiers: primaryModifier() })
        flushAll()
        expect(actionLog.getActions().some(a => a.label === "Deselect")).toBe(true)
        expect(log.some(a => a.type === "duplicateFrameMembers")).toBe(false)
    })

    test("Delete removes the selected member, not the pixels under the lasso", () => {
        if (!magerie.gpu || !magerie.canvas) throw new Error("needs the GPU canvas")
        const img = createGraphNode({ type: "image", id: "img", x: 100, y: 100, label: "Pond" })
        const graph: Graph = { nodes: [img, frame()], connections: [], annotations: { strokes: [], paths: [memberRect()] } }
        const log: NodeGraphAction[] = []
        const actionLog = new ActionLog()
        magerie.setWindowSize?.(1100, 800)
        mountTestHarness(<Harness graph={graph} log={log} actionLog={actionLog} />)
        flushAll()

        // Paint on the Image node so a lasso Delete has pixels to erase.
        click("t-brush")
        paintStrokeOnNode("img", 60, 0, { steps: 4 })
        advanceFrames(3)
        const paintScope = actionLog.getActionsByScope("node:img").length
        expect(paintScope > 0).toBe(true)

        // A lasso over the painted middle of the node, then back to the pointer.
        click("t-lasso")
        const r = magerie.findElementByTestId("node-img")!.getScreenRect()
        lassoRect(r.x + 40, r.y + 40, r.x + r.width - 40, r.y + r.width - 40)
        click("t-pointer")

        // Select the Frame's shape on the board.
        const f = magerie.findElementByTestId("node-vf1")!.getScreenRect()
        tapAt(f.x + 110, f.y + 110)
        expect(elementExists("lasso-transform-bbox")).toBe(true)   // the path is selected: its box is up

        magerie.injectKey("Delete", "Delete")
        flushAll()
        expect(log.some(a => (a.type === "removeVectorPath" && a.pathId === "p1")
            || (a.type === "removeVectorPaths" && a.pathIds.includes("p1")))).toBe(true)
        expect(actionLog.getActionsByScope("node:img").length).toBe(paintScope)   // no pixels erased
        expect(log.some(a => a.type === "removeNodes")).toBe(false)
        expectElement("node-img").toHaveNonZeroSize()

        // Liveness: with no member selected, the same Delete erases under the lasso.
        magerie.injectKey("Delete", "Delete")
        flushAll()
        expect(actionLog.getActionsByScope("node:img").length).toBe(paintScope + 1)
    })
})
