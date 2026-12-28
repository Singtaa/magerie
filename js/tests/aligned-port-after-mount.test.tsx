// An aligned port sits on its param row from the first frame after mount.
//
// A port aligned with a param row (Math's `a` and `b`) is placed from the row's
// measured centre once NodeParameters reports it (onLayout), and from an
// estimate before that. The measurement landed in NodeGraph's map and
// re-rendered NodeGraph, but the slots are memoized and their context had not
// changed, so the port circles kept the estimate: every aligned port on a
// freshly opened board sat a pixel off its row until something re-rendered its
// slot (#793 follow-up).
//
// The board opens, settles, and the port's rect is read; then the node is
// renamed, which re-renders its own slot and moves no param row. The port must
// not move: it was already where the measurement puts it.

import React, { useState } from "react"
import { View } from "magerie-react"
import { describe, test, expect, flushAll, advanceFrames } from "./framework"
import { mountTestHarness, getRect, getText } from "./framework/utils"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/graph-model"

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

const rectOf = (id: string) => {
    const r = getRect(id)
    return `${r.x},${r.y},${r.width},${r.height}`
}

describe("an aligned port sits on its param row after mount (#793 follow-up)", () => {
    test("a rename after mount does not move the aligned ports", () => {
        const math = createGraphNode({ type: "math", id: "am", x: 200, y: 160 })
        mountTestHarness(<Board initial={{ nodes: [math], connections: [] }} />)
        for (let i = 0; i < 6; i++) { advanceFrames(1); flushAll() }
        const before = { a: rectOf("port-am-am-in-param-a"), b: rectOf("port-am-am-in-param-b") }

        applyChange!(g => ({ ...g, nodes: g.nodes.map(n => (n.id === "am" ? { ...n, label: "renamed" } : n)) }))
        flushAll()
        advanceFrames(1)
        // Liveness: the rename reached the node's slot.
        expect(getText("node-title-am")).toBe("renamed")

        expect(`a ${rectOf("port-am-am-in-param-a")}`).toBe(`a ${before.a}`)
        expect(`b ${rectOf("port-am-am-in-param-b")}`).toBe(`b ${before.b}`)
    })
})
