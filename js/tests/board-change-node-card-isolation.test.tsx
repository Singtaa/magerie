// One graph change re-renders the node it touched, not every node card (#793).
//
// An agent's single addNode, moveNodes or renameNode on a 160-node board cost
// ~200 ms of JS (Mac, real app). The JS profile put most of it in React
// re-rendering every node card and committing their host elements:
// useSubgraphPortReorder handed every generic <Node> a fresh object per render
// (`portReorder`), so Node's memo never held, and a wired node's param key
// sets were new Sets every render too.
//
// Each case mounts the same board at two sizes, makes one change through
// initialGraph (the path an agent's action takes: the history's graph reaches
// NodeGraph as a new initialGraph), and counts the host elements the commit
// updated (getCommitUpdateCount). An untouched card must cost NOTHING: the
// slot context is stable across a graph change and each slot's graph-derived
// data arrives as its own facts object (useSlotFacts), so its memo holds.
// Before #793 each extra card cost ~17 updates: the body re-rendered
// (portReorder), and so did every port circle (useConnectionDrag's startDrag
// changed with the nodes); then one (the slot context still changed with the
// graph, re-rendering the stacking wrapper).
//
// A move through the reducer also puts the moved node LAST in the array, so
// the cards after it shift one place in document order and their stacking
// wrapper takes a new zIndex: one update each, and still no body render.

import React, { useState } from "react"
import { View } from "magerie-react"
import { describe, test, expect, flushAll, advanceFrames } from "./framework"
import { mountTestHarness, getRect, getText, elementExists } from "./framework/utils"
import { getCommitUpdateCount } from "../src/reconciler"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/graph-model"

const SMALL = 8
const LARGE = 32

function board(n: number): Graph {
    const nodes = []
    for (let i = 0; i < n; i++) {
        nodes.push(createGraphNode({ type: "math", id: `m${i}`, x: 40 + (i % 8) * 150, y: 40 + Math.floor(i / 8) * 170 }))
    }
    // Wire every other node into the next, so wired cards (their param key
    // sets) are on the board too.
    const connections = []
    for (let i = 0; i + 1 < n; i += 2) {
        const from = nodes[i], to = nodes[i + 1]
        connections.push({ id: `c${i}`, fromNodeId: from.id, fromPortId: from.outputs[0].id, toNodeId: to.id, toPortId: to.inputs[0].id })
    }
    return { nodes, connections }
}

let applyChange: ((g: (prev: Graph) => Graph) => void) | null = null

function Board({ initial }: { initial: Graph }) {
    const [graph, setGraph] = useState(initial)
    applyChange = setGraph
    return (
        <View style={{ flex: 1 }}>
            <NodeGraph initialGraph={graph} />
        </View>
    )
}

/** Host updates made by one change on an n-node board. `probe` reads what the
 *  change must visibly alter; it is read before and after, and must differ
 *  (liveness: the change reached the screen). */
function updatesFor(n: number, change: (g: Graph) => Graph, probe: () => string): number {
    mountTestHarness(<Board initial={board(n)} />)
    advanceFrames(2)
    flushAll()
    // Warm-up change first. The param rows' measured positions land after
    // mount without re-rendering the memoized port circles, so the first graph
    // change after mount also moves every aligned port by the estimate's
    // rounding (1 px): a one-time catch-up, not the per-change cost.
    applyChange!(g => ({ ...g, nodes: g.nodes.map(nd => (nd.id === "m1" ? { ...nd, y: nd.y + 10 } : nd)) }))
    flushAll()
    advanceFrames(1)
    const shown = probe()
    const before = getCommitUpdateCount()
    applyChange!(change)
    flushAll()
    const updates = getCommitUpdateCount() - before
    advanceFrames(1)
    expect(probe()).not.toBe(shown)
    return updates
}

const nodeX = () => String(getRect("node-m0").x)
const title = () => getText("node-title-m0")
const added = () => String(elementExists("node-added"))
const noGrowth = (small: number, large: number) =>
    expect(`${large - small} more updates for ${LARGE - SMALL} more nodes`)
        .toBe(`0 more updates for ${LARGE - SMALL} more nodes`)

const moveFirst = (g: Graph): Graph => ({ ...g, nodes: g.nodes.map(n => (n.id === "m0" ? { ...n, x: n.x + 60 } : n)) })
const renameFirst = (g: Graph): Graph => ({ ...g, nodes: g.nodes.map(n => (n.id === "m0" ? { ...n, label: "renamed" } : n)) })
const addOne = (g: Graph): Graph => ({ ...g, nodes: [...g.nodes, createGraphNode({ type: "math", id: "added", x: 40, y: 760 })] })
// What applyGraphAction's moveNodes hands back: the moved node at the end.
const moveFirstToEnd = (g: Graph): Graph => {
    const [first, ...rest] = g.nodes
    return { ...g, nodes: [...rest, { ...first, x: first.x + 60 }] }
}

describe("one graph change updates the node it touched, not every card (#793)", () => {
    test("moving one node: the update count does not grow with the board", () => {
        noGrowth(updatesFor(SMALL, moveFirst, nodeX), updatesFor(LARGE, moveFirst, nodeX))
    })

    test("renaming one node: the update count does not grow with the board", () => {
        noGrowth(updatesFor(SMALL, renameFirst, title), updatesFor(LARGE, renameFirst, title))
    })

    test("adding one node: the update count does not grow with the board", () => {
        noGrowth(updatesFor(SMALL, addOne, added), updatesFor(LARGE, addOne, added))
    })

    test("moving one node to the end of the array: one restack per shifted card, no body", () => {
        const small = updatesFor(SMALL, moveFirstToEnd, nodeX)
        const large = updatesFor(LARGE, moveFirstToEnd, nodeX)
        // Every card after m0 shifts one place: (LARGE - SMALL) more of them.
        expect(`${large - small} more updates for ${LARGE - SMALL} more nodes`)
            .toBe(`${LARGE - SMALL} more updates for ${LARGE - SMALL} more nodes`)
    })
})
