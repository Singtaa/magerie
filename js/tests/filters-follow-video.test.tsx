// @census nodes
// #1060 P1: an image filter follows its input. A video into Levels makes
// Levels' image ports carry video, so it may go on to a Monitor but not into
// a paint Image node; an image back in its place may not reach the Monitor.
// The JS rule (graph-model/resolvedPortTypes.ts) and native
// GraphCore::CanConnect answer alike; the board drag shows it.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { NodeGraphWithProviders, connectPorts, getPortCenter } from "./node-graph-utils"
import { actionLog } from "./test-helpers"
import type { NodeGraphAction } from "../src/node-graph"
import { createGraphNode } from "../src/node-graph"
import { videoFedNodeIds, resolvedPortType, wireTypeError, portTakesType, registerAllNodeTypeSchemas, portTypeColor } from "../src/graph-model"
import { carbonTheme } from "../src/theme"
import type { Connection } from "../src/graph-model"
import { followsInput, wireRules, getNodeRegistry } from "../src/nodes"
import type { GraphNode } from "../src/node-graph/types"
import type { GraphHandle } from "../src/magerie"

const wire = (id: string, from: string, fromPort: string, to: string, toPort: string): Connection =>
    ({ id, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` })

/** Proxy > Levels > Monitor, a Noise, a paint Image and a Blend. */
function board(): { nodes: GraphNode[]; connections: Connection[] } {
    const nodes = [
        createGraphNode({ type: "videoProxy", id: "proxy", x: 40, y: 60 }),
        createGraphNode({ type: "levels", id: "levels", x: 320, y: 60 }),
        createGraphNode({ type: "videoMonitor", id: "monitor", x: 640, y: 60 }),
        createGraphNode({ type: "noise", id: "noise", x: 40, y: 420, params: { width: 64, height: 64 } }),
        createGraphNode({ type: "image", id: "paint", x: 640, y: 420 }),
        createGraphNode({ type: "blend", id: "blend", x: 320, y: 420 }),
    ]
    return { nodes, connections: [wire("c1", "proxy", "out-video", "levels", "in-image"), wire("c2", "levels", "out-image", "monitor", "in-video")] }
}

const asWire = (from: string, fromPort: string, to: string, toPort: string) =>
    ({ fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` })

describe("Filters follow their input: the rule", () => {
    test("every image filter and blend follows; sources, bakes and paint nodes don't", () => {
        for (const type of ["levels", "blur", "blend", "posterize", "subgraph"]) expect(`${type}:${followsInput(type)}`).toBe(`${type}:true`)
        for (const type of ["image", "noise", "videoRender", "frameBaker", "videoProxy", "videoMonitor", "particles"]) {
            expect(`${type}:${followsInput(type)}`).toBe(`${type}:false`)
        }
        // The registry's shape rule, for every follower but the Subgraph,
        // whose ports are its slots (filters-on-video-subgraph.test.tsx).
        for (const def of getNodeRegistry().getAll()) {
            if (def.capabilities?.followsInput !== true || def.type === "subgraph") continue
            const shape = `${def.type}:${def.ports.inputs.some(p => p.type === "image")}:${def.ports.outputs.some(p => p.type === "image")}`
            expect(shape).toBe(`${def.type}:true:true`)
        }
    })

    test("an image port on a follower takes a video; nothing else does", () => {
        expect(portTakesType("video", "image", { follows: true, takesCharacter: false })).toBe(true)
        expect(portTakesType("video", "image", { follows: false, takesCharacter: false })).toBe(false)
        expect(portTakesType("image", "video", { follows: true, takesCharacter: false })).toBe(false)
        expect(portTakesType("video", "number", { follows: true, takesCharacter: false })).toBe(false)
    })

    test("a video fed through Levels and Blur makes both carry video", () => {
        const { nodes, connections } = board()
        const blur = createGraphNode({ type: "blur", id: "blur", x: 0, y: 0 })
        const all = [...nodes, blur]
        const wires = [...connections, wire("c3", "levels", "out-image", "blur", "in-image")]
        const fed = videoFedNodeIds(all, wires, followsInput)
        expect([...fed].sort().join(",")).toBe("blur,levels")
        expect(resolvedPortType(blur, "blur-out-image", true, fed)).toBe("video")
        expect(resolvedPortType(blur, "blur-out-image", true, videoFedNodeIds(all, [], followsInput))).toBe("image")
    })

    test("wires a video can't take are refused, downstream too", () => {
        const { nodes, connections } = board()
        const err = (w: ReturnType<typeof asWire>) => wireTypeError(nodes, connections, w, wireRules)
        // Video into a filter, and the filter's video on to a Monitor: fine.
        expect(err(asWire("proxy", "out-video", "blend", "in-a"))).toBe(null)
        // A fed Levels into a paint Image: the Image can't take a video.
        expect(err(asWire("levels", "out-image", "paint", "in-image"))).toContain("can't take a video")
        // An image in place of the video: the Monitor below can't take an image.
        expect(err(asWire("noise", "out-image", "levels", "in-image"))).toContain("Levels feeds Video Monitor, which can't take an image")
        // A still beside the video (Blend B) keeps the Blend a video.
        const withBlend = [...connections, wire("c4", "proxy", "out-video", "blend", "in-a")]
        expect(wireTypeError(nodes, withBlend, asWire("noise", "out-image", "blend", "in-b"), wireRules)).toBe(null)
        // A plain video into an image-only port stays refused.
        expect(err(asWire("proxy", "out-video", "paint", "in-image"))).toContain("can't take a video")
    })
})

describe("Filters follow their input: native canConnect", () => {
    /** The board in a fresh native graph with the real node-type schemas. */
    function nativeBoard(): GraphHandle {
        const g = magerie.graph!.create()!
        registerAllNodeTypeSchemas(g)
        const { nodes, connections } = board()
        for (const n of nodes) g.addNode({ id: n.id, type: n.type, x: n.x, y: n.y, params: {}, ports: { inputs: n.inputs, outputs: n.outputs } })
        for (const c of connections) expect(g.connect(c).success).toBe(true)
        return g
    }

    test("a video into a follower is a wire; a video into paint is not", () => {
        const g = nativeBoard()
        expect(g.canConnect("proxy", "proxy-out-video", "blend", "blend-in-a").ok).toBe(true)
        expect(g.canConnect("proxy", "proxy-out-video", "paint", "paint-in-image").ok).toBe(false)
        g.release()
    })

    test("a fed follower's output carries video: Monitor yes, paint no", () => {
        const g = nativeBoard()
        expect(g.canConnect("levels", "levels-out-image", "paint", "paint-in-image").ok).toBe(false)
        const blend = g.canConnect("levels", "levels-out-image", "blend", "blend-in-a")
        expect(blend.ok).toBe(true)
        g.release()
    })

    test("an image that would reach the Monitor through Levels is refused downstream", () => {
        const g = nativeBoard()
        const r = g.canConnect("noise", "noise-out-image", "levels", "levels-in-image")
        expect(`${r.ok}:${r.reason}`).toBe("false:incompatible port types downstream")
        g.release()
    })
})

describe("Filters follow their input: on the board", () => {
    test("wire a Video Proxy into Levels: Levels shows video, takes the Monitor, refuses paint", () => {
        const { nodes } = board()
        const log = actionLog<NodeGraphAction>()
        mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes, connections: [] }} onAction={log.push} />)
        flushAll()
        // The pixel at the port's centre is its fill: the family colour of
        // what it carries.
        const family = (type: string) => portTypeColor(carbonTheme.nodeGraph.portFamilyColors, type)!
        const near = (hex: string) => {
            const c = getPortCenter("levels", "levels-out-image")!
            magerie.forceRender()
            const p = magerie.readPixel(Math.round(c.x), Math.round(c.y))!
            const want = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
            return Math.max(Math.abs(p.r - want[0]), Math.abs(p.g - want[1]), Math.abs(p.b - want[2])) <= 8
        }
        // Image and video share one blue: a fed
        // Levels keeps its colour, and the wiring below says what it carries.
        expect(family("video")).toBe(family("image"))
        expect(near(family("image")), "unfed Levels shows image").toBe(true)
        const wired = (from: string, to: string) => log.ofType("addConnection").some(a => a.connection.fromNodeId === from && a.connection.toNodeId === to)

        expect(connectPorts("proxy", "proxy-out-video", "levels", "levels-in-image")).toBe(true)
        flushAll()
        expect(wired("proxy", "levels"), "video wired into Levels").toBe(true)
        expect(near(family("video")), "fed Levels shows video").toBe(true)

        // Its video goes on to a Monitor (the gate for the refusal below).
        expect(connectPorts("levels", "levels-out-image", "monitor", "monitor-in-video")).toBe(true)
        flushAll()
        expect(wired("levels", "monitor"), "fed Levels wired to the Monitor").toBe(true)
        // A paint Image node can't take it.
        expect(connectPorts("levels", "levels-out-image", "paint", "paint-in-image")).toBe(true)
        flushAll()
        expect(wired("levels", "paint"), "fed Levels refused by paint").toBe(false)
    })
})
