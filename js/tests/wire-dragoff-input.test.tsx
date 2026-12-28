// Pulling a wire off a held input onto empty board is a disconnect: the wire
// goes and nothing is made, not the input type's default source wired in
// over its neighbours. A drag
// from an EMPTY input onto empty board still makes that source.

import React from "react"
import { describe, test, expect, mountTestHarness, elementExists } from "./framework"
import { NodeGraph, isUndoableAction } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import { dragPortTo, releaseDrag } from "./node-graph-utils"

/** A Solid Color and a Blur, the Blur's input wired when `held`. */
function board(held: boolean): Graph {
    return {
        nodes: [
            {
                id: "upstream", type: "solidColor", x: 100, y: 100, width: 200, height: 120, label: "Upstream",
                inputs: [], outputs: [{ id: "out-image", name: "Out", type: "image" }],
            },
            {
                id: "sink", type: "blur", x: 400, y: 100, width: 200, height: 120, label: "Sink",
                inputs: [{ id: "in-image", name: "In", type: "image" }], outputs: [],
            },
        ],
        connections: held
            ? [{ id: "conn-held", fromNodeId: "upstream", fromPortId: "out-image", toNodeId: "sink", toPortId: "in-image" }]
            : [],
    }
}

function mount(held: boolean): NodeGraphAction[] {
    const actions: NodeGraphAction[] = []
    mountTestHarness(<NodeGraph initialGraph={board(held)} onAction={a => actions.push(a)} />)
    magerie.flushLayout()
    return actions
}
const made = (actions: NodeGraphAction[]) => actions.filter(a => a.type === "addNodeWithConnection" || a.type === "addNode").length
const removedIds = (actions: NodeGraphAction[]) =>
    actions.flatMap(a => a.type === "removeConnections" ? (a as { connectionIds: string[] }).connectionIds : [])

describe("a wire pulled off a held input onto empty board (pass 2 NEW #1)", () => {
    test("disconnects it and makes nothing, in one undo step", () => {
        const actions = mount(true)
        expect(elementExists("connection-conn-held")).toBe(true)

        expect(dragPortTo("sink", "in-image", 700, 450)).toBe(true)
        releaseDrag(700, 450)
        magerie.flushLayout()

        expect(made(actions)).toBe(0)
        expect(removedIds(actions)).toEqual(["conn-held"])
        expect(actions.filter(isUndoableAction).length).toBe(1)
        // The board shows it: the wire is gone.
        expect(elementExists("connection-conn-held")).toBe(false)
    })

    test("control: an empty input still makes its default source, wired in", () => {
        const actions = mount(false)
        expect(dragPortTo("sink", "in-image", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        const add = actions.find(a => a.type === "addNodeWithConnection") as Extract<NodeGraphAction, { type: "addNodeWithConnection" }> | undefined
        expect(add?.node.type).toBe("image")
        expect(add?.connection.toNodeId).toBe("sink")
        expect(removedIds(actions)).toEqual([])
    })
})
