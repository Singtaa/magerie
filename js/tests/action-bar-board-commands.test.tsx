// Action Bar 2, phase 2 on the board (docs/design/action-bar-2.md section
// 2): a board command (align, distribute, tidy, an Image node op, a layer
// op, Convert to Subgraph) is noted where every entry to it passes, with
// the undo step it made; a replay runs it again on the selection then, as
// one step; "last" follows undo; a replay with nothing to act on refuses
// and makes no step. The board's own round trip: NodeGraph emits,
// useGraphActions applies and keeps the history on the log the bar reads.

import React, { useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, gesture, advanceFrames, drag, elementExists, expectElement, getElement, getText, getVisibility, moveTo } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { hideFrameContents, getActionBarState } from "./node-graph-utils"
import { formatShortcutForDisplay } from "../src/keybindings"
import { createGraphNode, useGraphActions } from "../src/node-graph"
import type { GraphCommandBridge, NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { ActionLog } from "../src/actions"
import { commandMemoryFor, type ActionBarData } from "../src/action-bar"
import { TooltipProvider } from "../src/tooltip"

interface Host { graph: Graph; log: ActionLog; bridge: GraphCommandBridge | null }

function RoundTrip({ initial, host, bar }: { initial: Graph; host: { current: Host | null }; bar?: ActionBarData }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    host.current = { graph, log: actionLog, bridge: bridgeRef.current }
    return (
        <TooltipProvider>
            <NodeGraphTestWrapper
                initialGraph={graph}
                actionLog={actionLog}
                onAction={(a: NodeGraphAction) => handleAction(a)}
                onBridgeReady={(b: GraphCommandBridge | null) => { bridgeRef.current = b; if (host.current) host.current.bridge = b }}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
                initialActionBar={bar}
            />
        </TooltipProvider>
    )
}

function mount(nodes: GraphNode[], paths: VectorPath[] = [], bar?: ActionBarData): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={{ nodes, connections: [], annotations: { strokes: [], paths } }} host={host} bar={bar} />)
    flushAll()
    hideFrameContents()
    expect(host.current!.bridge).toBeTruthy()
    return host
}

const blur = (id: string, x: number, y: number) => createGraphNode({ type: "blur", id, x, y, width: 100 })

function image(id: string, x: number, y: number): GraphNode {
    const node = createGraphNode({ type: "image", id, x, y, width: 200, height: 200 })
    const layer = (lid: string) => ({ id: lid, name: lid, visible: true, opacity: 1, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false })
    return { ...node, params: { ...node.params, canvasWidth: 32, canvasHeight: 32, layers: [layer(`${id}-L1`)], activeLayerId: `${id}-L1` } } as GraphNode
}

function nodeAt(host: { current: Host | null }, id: string): GraphNode {
    const n = host.current!.graph.nodes.find(m => m.id === id)
    expect(n).toBeTruthy()
    return n!
}

function select(host: { current: Host | null }, ...ids: string[]) {
    host.current!.bridge!.setSelection(ids)
    flushAll()
}

function last(host: { current: Host | null }) {
    return commandMemoryFor(host.current!.log).last("board")
}

function cursor(host: { current: Host | null }): number {
    return host.current!.log.getCursor()
}

describe("Action Bar 2 - the board's commands", () => {
    test("Align Left on two nodes is the last command; its replay aligns the pair selected now, as one step", () => {
        const host = mount([blur("a", 100, 100), blur("b", 260, 300), blur("c", 400, 100), blur("d", 520, 300)])
        expect(last(host)).toBe(null)
        select(host, "a", "b")
        host.current!.bridge!.alignMembers("left")
        flushAll()
        expect(nodeAt(host, "b").x).toBe(100)
        const cmd = last(host)!
        expect(cmd.label).toBe("Align Left")
        expect(cmd.name).toBe("board.align")
        expect(cmd.params).toEqual({ mode: "left" })
        expect(cmd.needs).toBe("nodes")

        select(host, "c", "d")
        const before = cursor(host)
        const out = host.current!.bridge!.replayBoardCommand(cmd)
        flushAll()
        expect(out).toEqual({ ok: true, refusal: "" })
        expect(nodeAt(host, "d").x).toBe(400)
        expect(cursor(host)).toBe(before + 1)

        host.current!.log.undo()
        flushAll()
        expect(nodeAt(host, "d").x).toBe(520)
        // The first align is still applied: it is last again, the same words.
        expect(last(host)!.label).toBe("Align Left")
        host.current!.log.undo()
        flushAll()
        expect(last(host)).toBe(null)
    })

    test("a recalled slot holding Align Left aligns the nodes selected now, as one step", () => {
        const slots: ActionBarData["slots"] = Array(10).fill(null)
        slots[2] = { kind: "command", command: { view: "board", name: "board.align", label: "Align Left", title: "Align Left", params: { mode: "left" }, needs: "nodes" } }
        const host = mount([blur("a", 100, 100), blur("b", 260, 300)], [], { slots })
        select(host, "a", "b")
        const before = cursor(host)
        host.current!.bridge!.recallActionBarSlot(2)
        flushAll()
        expect(nodeAt(host, "b").x).toBe(100)
        expect(cursor(host)).toBe(before + 1)
        expect(last(host)!.label).toBe("Align Left")
    })

    test("with one node selected an Align replay refuses, says why, and makes no step", () => {
        const host = mount([blur("a", 100, 100), blur("b", 260, 300)])
        select(host, "a", "b")
        host.current!.bridge!.alignMembers("top")
        flushAll()
        const cmd = last(host)!
        // Put b back down, then select it alone.
        host.current!.log.undo()
        flushAll()
        expect(nodeAt(host, "b").y).toBe(300)
        select(host, "b")
        const before = cursor(host)
        const out = host.current!.bridge!.replayBoardCommand(cmd)
        flushAll()
        expect(out.ok).toBe(false)
        expect(out.refusal).toBe("Align Top needs a selected member or two selected nodes.")
        expect(cursor(host)).toBe(before)
        expect(nodeAt(host, "b").y).toBe(300)
        // Liveness: the pair selected, the same replay runs.
        select(host, "a", "b")
        expect(host.current!.bridge!.replayBoardCommand(cmd).ok).toBe(true)
        flushAll()
        expect(nodeAt(host, "b").y).toBe(100)
    })

    test("Convert to Subgraph is noted with its step, and replays on another selection", () => {
        const host = mount([blur("a", 100, 100), blur("b", 260, 100), blur("c", 100, 400), blur("d", 260, 400)])
        select(host, "a", "b")
        host.current!.bridge!.convertSelectionToSubgraph()
        flushAll()
        expect(host.current!.graph.nodes.some(n => n.id === "a")).toBe(false)
        expect(last(host)!.label).toBe("Convert to Subgraph")
        select(host, "c", "d")
        expect(host.current!.bridge!.replayBoardCommand(last(host)!).ok).toBe(true)
        flushAll()
        expect(host.current!.graph.nodes.some(n => n.id === "c" || n.id === "d")).toBe(false)
        expect(host.current!.graph.nodes.filter(n => n.type === "subgraph")).toHaveLength(2)
    })

    test("Tidy Up from the Frame's Align panel is noted: the panel's own button, not the bridge", () => {
        const a = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
        const rect = (id: string, x: number, y: number): VectorPath => ({
            id, anchors: [a(x, y), a(x + 60, y), a(x + 60, y + 60), a(x, y + 60)], closed: true,
            style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
        })
        const frame: GraphNode = {
            id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
            inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
            params: { width: 400, height: 300, clipContents: false },
        }
        const paths = [rect("p1", 130, 140), rect("p2", 227, 150), rect("p3", 320, 135)]
        const host = mount([frame], paths)
        paths.forEach((p, i) => {
            const x = p.anchors[0].x + 30, y = p.anchors[0].y + 30
            gesture(i > 0 ? { modifiers: magerie.Modifier.Shift } : {}).down(x, y).up().run()
            flushAll()
        })
        expect(host.current!.bridge!.hasMemberSelection()).toBe(true)
        click("vector-align-tidy")
        flushAll()
        const cmd = last(host)!
        expect(cmd.label).toBe("Tidy Up")
        expect(cmd.needs).toBe("members")
    })

    test("an Image node's Flip and a layer's blend replay on the selected Image nodes, as one step", () => {
        const host = mount([image("i1", 100, 100), image("i2", 400, 100), blur("x", 100, 500)])
        select(host, "i1", "i2")
        const scopeCursor = (id: string) => host.current!.log.getCursorByScope(`node:${id}`)
        const before = [scopeCursor("i1"), scopeCursor("i2")]
        const flip = host.current!.bridge!.replayBoardCommand({ view: "board", name: "image.flipH", label: "Flip Horizontal", title: "Flip Horizontal", params: {}, needs: "imageNode" })
        flushAll()
        expect(flip.ok).toBe(true)
        // Both nodes flipped, each in its own scope, as one step: one undo
        // takes both back, one redo brings both again.
        expect([scopeCursor("i1"), scopeCursor("i2")]).toEqual([before[0] + 1, before[1] + 1])
        expect(last(host)!.label).toBe("Flip Horizontal")
        host.current!.log.undo()
        flushAll()
        expect([scopeCursor("i1"), scopeCursor("i2")]).toEqual(before)
        host.current!.log.redo()
        flushAll()
        expect([scopeCursor("i1"), scopeCursor("i2")]).toEqual([before[0] + 1, before[1] + 1])

        const blend = host.current!.bridge!.replayBoardCommand({ view: "board", name: "layer.blendMode", label: "Layer Blend multiply", title: "Layer Blend", detail: "multiply", params: { blendMode: "multiply" }, needs: "imageNode" })
        flushAll()
        expect(blend.ok).toBe(true)
        const mode = (id: string) => ((nodeAt(host, id).params as { layers: Array<{ blendMode: string }> }).layers[0].blendMode)
        expect(mode("i1")).toBe("multiply")
        expect(mode("i2")).toBe("multiply")
        expect(last(host)!.label).toBe("Layer Blend multiply")
        host.current!.log.undo()
        flushAll()
        expect(mode("i1")).toBe("normal")
        expect(mode("i2")).toBe("normal")

        // No Image node selected: it refuses.
        select(host, "x")
        const out = host.current!.bridge!.replayBoardCommand(last(host)!)
        expect(out).toEqual({ ok: false, refusal: "Flip Horizontal needs a selected Image node." })
    })
})

// The refusal notice (docs/design/action-bar-2.md, "A digit peeks"): a
// replay or a bind that does nothing says why above the bar while it peeks,
// and changes nothing.
describe("Action Bar 2 - a refusal shows above the bar", () => {
    const FLIP = { view: "board", name: "image.flipH", label: "Flip Horizontal", title: "Flip Horizontal", params: {}, needs: "imageNode" } as const
    const notice = () => (elementExists("action-bar-notice") ? getText("action-bar-notice-text") : null)
    /** Time passes a frame at a time, as in the app. */
    const wait = (ms: number) => advanceFrames(Math.ceil(ms / 16))

    test("a refused replay: the reason above the bar, the bar up, nothing changed; gone after the peek", () => {
        const slots: ActionBarData["slots"] = Array(10).fill(null)
        slots[3] = { kind: "command", command: { ...FLIP } }
        const host = mount([blur("a", 100, 100)], [], { slots })
        // The pointer far from the bar: it is down.
        moveTo(550, 120)
        wait(1000)
        expect(getVisibility("action-bar").visible).toBe(false)
        select(host, "a")
        const before = cursor(host)
        host.current!.bridge!.recallActionBarSlot(3)
        flushAll()
        wait(300)
        expect(notice()).toBe("Flip Horizontal needs a selected Image node.")
        expect(cursor(host)).toBe(before)
        expect(getVisibility("action-bar").visible).toBe(true)
        // Above the bar, centred on it, on screen.
        const n = getElement("action-bar-notice")!.getScreenRect()
        const bar = getElement("action-bar")!.getScreenRect()
        expect(n.y + n.height).toBeLessThanOrEqual(bar.y)
        expect(Math.abs((n.x + n.width / 2) - (bar.x + bar.width / 2))).toBeLessThan(1)
        expectElement("action-bar-notice-text").toMeetWCAG("AA")
        wait(1000)
        expect(notice()).toBe(null)
    })

    test("a replay that runs shows no notice, and takes an earlier one down", () => {
        const slots: ActionBarData["slots"] = Array(10).fill(null)
        slots[3] = { kind: "command", command: { ...FLIP } }
        slots[4] = { kind: "command", command: { view: "board", name: "board.align", label: "Align Left", title: "Align Left", params: { mode: "left" }, needs: "nodes" } }
        const host = mount([blur("a", 100, 100), blur("b", 260, 300)], [], { slots })
        select(host, "a", "b")
        host.current!.bridge!.recallActionBarSlot(3)
        flushAll()
        expect(notice()).toBe("Flip Horizontal needs a selected Image node.")
        host.current!.bridge!.recallActionBarSlot(4)
        flushAll()
        // Liveness: the align ran.
        expect(nodeAt(host, "b").x).toBe(100)
        expect(notice()).toBe(null)
    })

    test("a bind with nothing to bind says how, with the bar's keys, and binds nothing", () => {
        const host = mount([blur("a", 100, 100)])
        const before = cursor(host)
        host.current!.bridge!.bindCommandSlot(4)
        flushAll()
        expect(notice()).toBe(`Nothing to bind yet. Run a command such as Align Left, then ${formatShortcutForDisplay("Cmd+Alt+5")}.`)
        expect(getActionBarState().slots[4]).toBe(null)
        expect(cursor(host)).toBe(before)
        // Nothing bound: the press peeks the bar (ten empty cells), the
        // notice above it.
        const bar = getElement("action-bar")!.getScreenRect()
        const bubble = getElement("action-bar-notice")!.getScreenRect()
        expect(bubble.y + bubble.height).toBeLessThanOrEqual(bar.y)
        wait(1000)
        expect(notice()).toBe(null)
    })

    test("a bind after a move names the move: it can't be replayed", () => {
        const host = mount([blur("a", 100, 100)])
        select(host, "a")
        drag("node-a", 80, 40)
        flushAll()
        // Liveness: the move is the newest step.
        expect(host.current!.log.peekUndo()?.label).toBe("Move node")
        host.current!.bridge!.bindCommandSlot(4)
        flushAll()
        expect(notice()).toBe(`Move node can't be replayed. ${formatShortcutForDisplay("Cmd+Alt+5")} binds a command such as Align Left.`)
        expect(getActionBarState().slots[4]).toBe(null)
    })
})
