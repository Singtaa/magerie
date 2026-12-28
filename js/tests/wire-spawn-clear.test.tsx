// A node made by letting go of a wire on empty board lands clear of every
// node and Frame: a Video Monitor
// made from Levels' output landed with its wired port at the pointer and its
// body over a Frame. It lands at the clear spot on the view nearest the
// release, as a keyboard add steps clear (spawnPlacement); a release with
// room keeps its port at the pointer.

import React from "react"
import { describe, test, expect, mountTestHarness, getRect } from "./framework"
import { NodeGraph } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import { dragPortTo, releaseDrag, getPortCenter } from "./node-graph-utils"
import { nearestFreeSpot, SPAWN_STEP, SPAWN_GAP, NAME_TAG_BAND } from "../src/node-graph/spawnPlacement"

type Rect = { x: number; y: number; width: number; height: number }
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** A Flipbook's video and, right of it, a Frame, as on a real board. */
function board(): Graph {
    return {
        nodes: [
            {
                id: "source", type: "flipbook", x: 60, y: 300, width: 200, height: 120, label: "Flipbook",
                inputs: [], outputs: [{ id: "out-video", name: "Video", type: "video" }],
            },
            {
                id: "vf1", type: "vectorFrame", x: 691, y: 160, width: 536, height: 536, label: "Frame",
                inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
                params: { width: 536, height: 536, clipContents: false },
            },
        ],
        connections: [],
    }
}

/** Drags the Flipbook's video to `at`, lets go, and returns the new node's id
 *  and wired input. */
function spawnAt(at: { x: number; y: number }): { id: string; port: string } {
    const actions: NodeGraphAction[] = []
    mountTestHarness(<NodeGraph initialGraph={board()} onAction={a => actions.push(a)} />)
    magerie.flushLayout()
    expect(dragPortTo("source", "out-video", at.x, at.y)).toBe(true)
    releaseDrag(at.x, at.y)
    magerie.flushLayout()
    const add = actions.find(a => a.type === "addNodeWithConnection") as Extract<NodeGraphAction, { type: "addNodeWithConnection" }> | undefined
    expect(add?.node.type).toBe("videoMonitor")
    return { id: add!.node.id, port: add!.connection.toPortId }
}

describe("a node made by a wire let go on empty board (pass 2 NEW #3)", () => {
    test("lands clear of the Frame and the source, on the view, near the release", () => {
        // Above the Frame's top edge: empty board, but a Monitor with its
        // input here reaches down over the Frame.
        const at = { x: 700, y: 140 }
        const { id, port } = spawnAt(at)
        const made = getRect(`node-${id}`)
        expect(made.width).toBeGreaterThan(0)
        expect(overlaps(made, getRect("node-vf1"))).toBe(false)
        expect(overlaps(made, getRect("node-source"))).toBe(false)
        const cx = made.x + made.width / 2, cy = made.y + made.height / 2
        expect(cx >= 0 && cx <= 1280 && cy >= 0 && cy <= 800).toBe(true)
        const p = getPortCenter(id, port)!
        expect(Math.hypot(p.x - at.x, p.y - at.y)).toBeLessThan(500)
    })

    test("control: with room at the release, its wired port lands at the pointer", () => {
        // Below the Flipbook, left of the Frame: a Monitor here touches nothing.
        const at = { x: 120, y: 560 }
        const { id, port } = spawnAt(at)
        const p = getPortCenter(id, port)!
        expect(Math.abs(p.x - at.x)).toBeLessThan(3)
        expect(Math.abs(p.y - at.y)).toBeLessThan(3)
    })
})

describe("nearestFreeSpot (spawnPlacement)", () => {
    const view = { x: 0, y: 0, width: 1280, height: 800 }
    const size = { width: 300, height: 180 }

    test("a clear spot is kept", () => {
        expect(nearestFreeSpot({ x: 100, y: 500, ...size }, [{ x: 600, y: 100, width: 400, height: 400 }], view)).toEqual({ x: 100, y: 500 })
    })

    // Out far enough that its own name tag clears the Frame too.
    test("over a Frame below, it moves the short way out (up), not deeper in", () => {
        const frame = { x: 400, y: 200, width: 600, height: 600 }
        const spot = nearestFreeSpot({ x: 420, y: 160, ...size }, [frame], view)
        expect(spot.x).toBe(420)
        expect(spot.y + size.height + NAME_TAG_BAND + SPAWN_GAP).toBeLessThanOrEqual(frame.y)
        expect(spot.y).toBe(160 - SPAWN_STEP * Math.ceil((160 + size.height + NAME_TAG_BAND + SPAWN_GAP - frame.y) / SPAWN_STEP))
    })

    test("with no clear spot on the view, its own spot is kept", () => {
        expect(nearestFreeSpot({ x: 100, y: 100, ...size }, [view], view)).toEqual({ x: 100, y: 100 })
    })
})
