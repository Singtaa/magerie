// Alt+F / Shift+Alt+F over many selected nodes is ONE edit (#757).
//
// The fit chords emitted one resizeNode action per fitted node. Each one is a
// history entry, and each history append re-renders the history owner
// (GraphContentArea, and with it the whole board) synchronously, from the
// ActionLog's stateChanged listener. Measured on the steam-showcase board x6
// (168 nodes): Shift+Alt+F over 24 selected nodes fitted 19 of them in 19
// actions at ~170 ms each, about 4 s per press, almost all of it those
// renders. It was also 19 undo steps for one keypress.
//
// The fits now go out as one resizeNodes action: one history entry, one
// render of the owner, one Cmd+Z back.
//
// The harness wires NodeGraph to useGraphActions the way GraphContentArea
// does, so the owner's render count is the production cost per press.

import React, { useMemo } from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { NodeGraph, createGraphNode, useGraphActions } from "../src/node-graph"
import type { Graph, GraphCommandBridge, UseGraphActionsResult } from "../src/node-graph"
import { SettingsProvider } from "../src/settings"
import { ThemeProvider } from "../src/theme"
import { TooltipProvider } from "../src/tooltip"

const COUNT = 6
const TEXT = Array.from({ length: 20 }, (_v, i) => `note line ${i + 1}`).join("\n")

interface Api { actions: UseGraphActionsResult; bridge: GraphCommandBridge | null }
let h: Api = { actions: null as unknown as UseGraphActionsResult, bridge: null }
let ownerRenders = 0

/** "text": COUNT text nodes; "frames": COUNT Frames; "mixed": Frames and text nodes. */
let board: "text" | "frames" | "mixed" = "text"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })

function initialGraph(): Graph {
    if (board !== "text") {
        // Frames whose output is 4x their on-board size: Shift+Alt+F scales
        // each with its member path. "mixed": every other one a text node.
        const nodes = Array.from({ length: COUNT }, (_v, i) => {
            const x = 40 + (i % 3) * 320, y = 40 + Math.floor(i / 3) * 320
            if (board === "mixed" && i % 2 === 1) {
                const n = createGraphNode({ type: "text", x, y, id: `t${i}` })
                ;(n.params as Record<string, unknown>).text = TEXT
                n.width = 280
                n.height = 240
                return n
            }
            const n = createGraphNode({ type: "vectorFrame", x, y, id: `f${i}` })
            n.width = 200
            n.height = 100
            n.params = { ...(n.params as Record<string, unknown>), width: 200, height: 100, outputWidth: 800, outputHeight: 400 }
            return n
        })
        const paths = nodes.filter(n => n.type === "vectorFrame").map(n => ({
            // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
            id: `p-${n.id}`, frameId: n.id, closed: false, style: { fill: "none", stroke: "#000", strokeWidth: 2 },
            anchors: [A(n.x + 20, n.y + 20), A(n.x + 120, n.y + 60)],
        }))
        return { nodes, connections: [], annotations: { strokes: [], paths, images: [], texts: [] } }
    }
    const nodes = Array.from({ length: COUNT }, (_v, i) => {
        const n = createGraphNode({ type: "text", x: 40 + (i % 3) * 320, y: 40 + Math.floor(i / 3) * 320, id: `t${i}` })
        ;(n.params as Record<string, unknown>).text = TEXT
        n.width = 280
        n.height = 240
        return n
    })
    return { nodes, connections: [] }
}

/** The history owner, as GraphContentArea is: it renders NodeGraph from the
 *  managed graph and routes NodeGraph's actions into useGraphActions. */
function Owner() {
    const initial = useMemo(initialGraph, [])
    const actions = useGraphActions(initial)
    ownerRenders++
    h.actions = actions
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View testID="fit-many-root" style={{ width: 1200, height: 800 }}>
                        <NodeGraph
                            initialGraph={actions.graph}
                            onAction={actions.handleAction}
                            actionLog={actions.actionLog}
                            onBridgeReady={(b) => { h.bridge = b }}
                        />
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

function mount(kind: "text" | "frames" | "mixed" = "text"): void {
    board = kind
    h = { actions: null as unknown as UseGraphActionsResult, bridge: null }
    mountTestHarness(<Owner />)
    flushAll()
}

const sizes = (g: Graph) => g.nodes.map(n => `${n.width}x${n.height}@${n.x},${n.y}`)
const members = (g: Graph) => (g.annotations?.paths ?? []).map(p => `${p.id}:${p.anchors.map(a => `${a.x},${a.y}`).join(" ")} w${p.style.strokeWidth}`)

describe("fit over many selected nodes (#757)", () => {
    for (const chord of ["imageFitRatio", "imageRealSize"] as const) {
        test(`${chord === "imageFitRatio" ? "Alt+F" : "Shift+Alt+F"} over ${COUNT} nodes is one undo step and one owner render`, () => {
            mount()
            const before = sizes(h.actions.graph)
            const undo0 = h.actions.actionLog.getState().undoCount
            h.bridge!.selectAll()
            flushAll()
            const renders0 = ownerRenders
            h.bridge![chord]()
            flushAll()
            // Liveness: every node was fitted (20 lines outgrow 240 px).
            const after = sizes(h.actions.graph)
            expect(after.filter((s, i) => s !== before[i]).length).toBe(COUNT)
            // The owner (and the board under it) renders once for the edit, not once per node.
            expect(ownerRenders - renders0).toBe(1)
            // One keypress, one edit.
            expect(h.actions.actionLog.getState().undoCount - undo0).toBe(1)
            // And one Cmd+Z puts every node back.
            h.actions.undo()
            flushAll()
            expect(sizes(h.actions.graph)).toEqual(before)
        })
    }
})

// A Frame's Shift+Alt+F is a Scale: the frame and its members. Each frame
// used to go out as its own scaleVectorFrame action, committed on its own:
// one owner (whole-board) render each, on the steam-showcase board x6
// (6 Frames) 3.2-3.4 s a press (#759 batched the renders: 0.71-0.75 s), and
// one undo step each, plus one more for the other nodes the press fitted.
// The press is now ONE action, frames and the other fits together.
describe("Shift+Alt+F over many selected Frames (#759)", () => {
    for (const kind of ["frames", "mixed"] as const) {
        test(`Shift+Alt+F over ${kind === "frames" ? `${COUNT} Frames` : "Frames and text nodes"} is one owner render, one undo step, one Cmd+Z back`, () => {
            mount(kind)
            const before = sizes(h.actions.graph)
            const membersBefore = members(h.actions.graph)
            const undo0 = h.actions.actionLog.getState().undoCount
            h.bridge!.selectAll()
            flushAll()
            const renders0 = ownerRenders
            h.bridge!.imageRealSize()
            flushAll()
            // Liveness: every node was fitted and every member scaled with its frame.
            const after = sizes(h.actions.graph)
            expect(after.filter((s, i) => s !== before[i]).length).toBe(COUNT)
            const membersAfter = members(h.actions.graph)
            expect(membersAfter.length > 0).toBe(true)
            expect(membersAfter.every((m, i) => m !== membersBefore[i])).toBe(true)
            expect(ownerRenders - renders0).toBe(1)
            // One keypress, one edit...
            expect(h.actions.actionLog.getState().undoCount - undo0).toBe(1)
            // ...and one Cmd+Z puts every node and every member back.
            h.actions.undo()
            flushAll()
            expect(sizes(h.actions.graph)).toEqual(before)
            expect(members(h.actions.graph)).toEqual(membersBefore)
            // Redo lands the whole press again.
            h.actions.redo()
            flushAll()
            expect(sizes(h.actions.graph)).toEqual(after)
            expect(members(h.actions.graph)).toEqual(membersAfter)
        })
    }
})
