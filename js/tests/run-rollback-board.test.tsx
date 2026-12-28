// A run that fails puts the board back for everyone who reads it, not only
// for the board's own history. runAsOneStepOrNone (a build script, an
// extension command) takes its actions back through each graph snapshot's
// revert, which restores the history's graph; the app's graph mirror (what
// an agent's board read sees) and the pipeline are reset only after an undo
// walk (onGraphReset). Before this, a failed run's nodes left the screen but
// stayed in `magerie board` and in the pipeline: a cold agent found them
// there on 23 Nov after an extension asked for a folder.

import React from "react"
import { describe, test, expect, flushAll, mountTestHarness } from "./framework"
import { GraphContentAreaBoard } from "./graph-content-area-harness"
import { runAsOneStepOrNone } from "../src/actions"
import { createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"

describe("a failed run puts the board back for the app too", () => {
    test("the app's graph is reset to the board before the run, and the next edit builds on that", () => {
        const dispatchRef: React.MutableRefObject<((a: NodeGraphAction) => void) | null> = { current: null }
        const applied: React.MutableRefObject<Graph | null> = { current: null }
        const resets: Graph[] = []
        const board: Graph = { nodes: [createGraphNode({ type: "blur", id: "b1", x: 0, y: 0 })], connections: [] }
        mountTestHarness(<GraphContentAreaBoard graph={board} activeTool="pointer" dispatchRef={dispatchRef} appliedRef={applied} onGraphReset={(g) => resets.push(g)} />)
        flushAll()
        const add = (id: string) => dispatchRef.current!({ type: "addNode", node: createGraphNode({ type: "noise", id, x: 300, y: 0 }) })

        expect(() => runAsOneStepOrNone("Run x", () => {
            add("n1")
            add("n2")
            throw new Error("refused")
        })).toThrow("refused")
        flushAll()
        // Liveness: the run did reach the board.
        expect(applied.current?.nodes.map(n => n.id)).toEqual(["b1", "n1", "n2"])
        // Once, after the take-back, with the board as it was.
        expect(resets.map(g => g.nodes.map(n => n.id))).toEqual([["b1"]])

        add("n3")
        flushAll()
        expect(applied.current?.nodes.map(n => n.id)).toEqual(["b1", "n3"])
    })

    test("a run that succeeds resets nothing", () => {
        const dispatchRef: React.MutableRefObject<((a: NodeGraphAction) => void) | null> = { current: null }
        const applied: React.MutableRefObject<Graph | null> = { current: null }
        const resets: Graph[] = []
        const board: Graph = { nodes: [createGraphNode({ type: "blur", id: "b1", x: 0, y: 0 })], connections: [] }
        mountTestHarness(<GraphContentAreaBoard graph={board} activeTool="pointer" dispatchRef={dispatchRef} appliedRef={applied} onGraphReset={(g) => resets.push(g)} />)
        flushAll()
        runAsOneStepOrNone("Run x", () => dispatchRef.current!({ type: "addNode", node: createGraphNode({ type: "noise", id: "n1", x: 300, y: 0 }) }))
        flushAll()
        expect(applied.current?.nodes.map(n => n.id)).toEqual(["b1", "n1"])
        expect(resets.length).toBe(0)
    })
})
