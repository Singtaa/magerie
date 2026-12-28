// A person's own gesture re-renders the node it touched, not every card (#793).
//
// board-change-node-card-isolation pins an AGENT's change (a new graph from
// outside). The same 160-node board measured by hand stayed slow: F2 took
// ~260 ms, a rename's Enter ~190, a drag's release ~170, opening the Tab
// menu ~310 and adding from it ~255. The hand paths change slot-context
// members the agent path never touches (the rename target, the drop
// targets, the menu state), and each change re-rendered every slot.
//
// Each case mounts the board at two sizes with the production round trip
// (NodeGraph's action -> applyGraphAction -> a new initialGraph), performs one
// gesture through the real input path, and counts the host elements the
// gesture's commits updated (getCommitUpdateCount). An untouched card must
// cost nothing: the count may not grow with the board. A probe read before
// and after proves the gesture landed.

import React, { useState } from "react"
import { View } from "magerie-react"
import { describe, test, expect, flushAll, advanceFrames, primaryModifier } from "./framework"
import { mountTestHarness, getRect, elementExists, click, drag, pressKey } from "./framework/utils"
import { getCommitUpdateCount } from "../src/reconciler"
import { createGraphNode, applyGraphAction } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import { NodeGraphWithProviders } from "./node-graph-utils"

const SMALL = 8
const LARGE = 32

/** Rows of eight, m0's row at the bottom: a node's title pill hangs below
 *  its body, and the next row's node would cover it and take the click. */
function board(n: number): Graph {
    const nodes = []
    const rows = Math.ceil(n / 8)
    for (let i = 0; i < n; i++) {
        nodes.push(createGraphNode({ type: "math", id: `m${i}`, x: 40 + (i % 8) * 150, y: 40 + (rows - 1 - Math.floor(i / 8)) * 170 }))
    }
    const connections = []
    for (let i = 0; i + 1 < n; i += 2) {
        const from = nodes[i], to = nodes[i + 1]
        connections.push({ id: `c${i}`, fromNodeId: from.id, fromPortId: from.outputs[0].id, toNodeId: to.id, toPortId: to.inputs[0].id })
    }
    return { nodes, connections }
}

let applyChange: ((g: (prev: Graph) => Graph) => void) | null = null

/** The app's round trip: every action NodeGraph emits comes back as a new graph. */
function Board({ initial }: { initial: Graph }) {
    const [graph, setGraph] = useState(initial)
    applyChange = setGraph
    return (
        <View style={{ flex: 1 }}>
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={(a: NodeGraphAction) => setGraph(g => applyGraphAction(g, a))}
            />
        </View>
    )
}

const nodeTitleCount = () => magerie.getRegisteredTestIds().filter(id => id.startsWith("node-title-")).length

/** The title's element kind and text: a Text shows the label, a TextInput
 *  means the rename editor is open. */
type Snapshot = NonNullable<ReturnType<typeof magerie.snapshotElementTree>>
function titleState(id: string): string {
    const find = (n: Snapshot | null): Snapshot | null => {
        if (!n) return null
        if (n.testId === id) return n
        for (const c of n.children) { const hit = find(c); if (hit) return hit }
        return null
    }
    const el = find(magerie.snapshotElementTree({ testIdOnly: false }))
    return el ? `${el.type}:${el.text ?? ""}` : "missing"
}

interface Gesture {
    /** Untimed steps that set the gesture up (select, open an editor, ...). */
    setup?: () => void
    /** The gesture itself: its commits are what is counted. */
    act: () => void
    /** What the gesture must visibly change. */
    probe: () => string
}

function updatesFor(n: number, g: Gesture): number {
    mountTestHarness(<Board initial={board(n)} />)
    advanceFrames(2)
    flushAll()
    // Warm-up change first, as in board-change-node-card-isolation: the first
    // graph change after mount moves every aligned port (and so every wire
    // end) by the estimate's 1 px rounding, a one-time catch-up that is not
    // the gesture's cost (fixed separately on fix/aligned-port-after-mount).
    applyChange!(gr => ({ ...gr, nodes: gr.nodes.map(nd => (nd.id === "m1" ? { ...nd, y: nd.y + 10 } : nd)) }))
    flushAll()
    advanceFrames(1)
    g.setup?.()
    flushAll()
    advanceFrames(1)
    const shown = g.probe()
    const before = getCommitUpdateCount()
    g.act()
    flushAll()
    const updates = getCommitUpdateCount() - before
    advanceFrames(1)
    expect(g.probe()).not.toBe(shown)
    return updates
}

/** `perCard`: what each extra card may cost (a restack, never a body). */
const noGrowth = (g: Gesture, perCard = 0) => {
    const small = updatesFor(SMALL, g)
    const large = updatesFor(LARGE, g)
    expect(`${large - small} more updates for ${LARGE - SMALL} more nodes`)
        .toBe(`${perCard * (LARGE - SMALL)} more updates for ${LARGE - SMALL} more nodes`)
}

const selectM0 = () => { click("node-title-pill-m0"); flushAll() }

describe("a person's gesture updates the node it touched, not every card (#793)", () => {
    test("F2 opens the rename editor on one node", () => {
        noGrowth({
            setup: selectM0,
            act: () => pressKey("F2", "F2"),
            probe: () => titleState("node-title-m0").split(":")[0],
        })
    })

    test("Enter commits a rename", () => {
        noGrowth({
            setup: () => {
                selectM0()
                pressKey("F2", "F2")
                magerie.setFocusByTestId("node-title-m0")
                magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
                magerie.injectKey("Backspace", "Backspace")
                magerie.injectType("renamed")
                flushAll()
            },
            act: () => pressKey("Enter", "Enter"),
            probe: () => titleState("node-title-m0"),
        })
    })

    test("dragging a node by its title, release included", () => {
        // The release hands the moved node back at the end of the array, so
        // every card after it restacks one place (as moveFirstToEnd in
        // board-change-node-card-isolation). Before #793 part 3 the drag's
        // selection also re-rendered every shifted body: 5 updates a card.
        noGrowth({
            act: () => drag("node-title-pill-m0", 40, 20),
            probe: () => `${getRect("node-m0").x},${getRect("node-m0").y}`,
        }, 1)
    })

    test("Tab opens the node menu", () => {
        noGrowth({
            setup: () => magerie.setFocusByTestId("node-graph"),
            act: () => pressKey("Tab", "Tab"),
            probe: () => String(elementExists("omni-menu")),
        })
    })

    test("Enter adds the menu's top hit", () => {
        noGrowth({
            setup: () => {
                magerie.setFocusByTestId("node-graph")
                pressKey("Tab", "Tab")
                magerie.setFocusByTestId("omni-search")
                magerie.injectType("math")
                flushAll()
            },
            act: () => pressKey("Enter", "Enter"),
            probe: () => String(nodeTitleCount()),
        })
    })
})
