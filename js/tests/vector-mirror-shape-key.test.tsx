// The Point chip under an open Keyframes Shape key: the mirroring flag lands
// on the base point (it doesn't animate), every key's pose turns its handle
// to match, one undo step. Then a scrub, and a Lottie round trip.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100).
// m1's point 1 at (250, 150): base handles in (-20, 0), out (0, 30); the key
// at 1 turns out to (20, 30). Playhead on that key.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, click, pointerSequence, pressKey } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import { morphAnchors } from "../src/vector"
import { evaluateTracks } from "../src/pipeline-core"
import { importLottie, exportLottie } from "../src/lottie"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorAnchor, VectorPath } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"

const A = (x: number, y: number, inDx = 0, inDy = 0, outDx = 0, outDy = 0): VectorAnchor => ({ x, y, inDx, inDy, outDx, outDy })
const Z = A(0, 0)
const BASE = [A(150, 150), A(250, 150, -20, 0, 0, 30), A(250, 250), A(150, 250)]
const KEYS: FrameKeyframes["tracks"] = { m1: { anchors: [{ t: 0, v: [] }, { t: 1, v: [Z, A(0, 0, 0, 0, 20, 0), Z, Z] }] } }

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, animationMode: "keyframes", keyframes: { tracks: KEYS, playhead: 1 } },
    }
}
const M1: VectorPath = { id: "m1", anchors: BASE, closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }

interface Host { graph: Graph; undo: () => void }
function RoundTrip({ host }: { host: { current: Host } }) {
    const { graph, handleAction, actionLog, undo } = useGraphActions({ nodes: [frame()], connections: [], annotations: { strokes: [], paths: [M1] } })
    host.current = { graph, undo }
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}

function mount(): { current: Host } {
    const host: { current: Host } = { current: { graph: { nodes: [], connections: [] }, undo: () => {} } }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip host={host} />)
    flushAll()
    advanceFrames(2)
    hideFrameContents()
    return host
}

const stored = (h: { current: Host }) => h.current.graph.annotations!.paths!.find(p => p.id === "m1")!
const tracks = (h: { current: Host }) => ((h.current.graph.nodes.find(n => n.id === "vf1")!.params as { keyframes: FrameKeyframes }).keyframes).tracks

/** In and out opposite on one line. */
function collinear(a: VectorAnchor): boolean {
    const cross = a.inDx * a.outDy - a.inDy * a.outDx
    const dot = a.inDx * a.outDx + a.inDy * a.outDy
    return Math.abs(cross) < 1e-6 * (1 + Math.hypot(a.inDx, a.inDy) * Math.hypot(a.outDx, a.outDy)) && dot < 0
}

/** Edit m1 (a click shows its box, Enter opens its points), select point 1, Angle in the inspector's Point section. */
function setAngle() {
    pointerSequence([{ type: "down", x: 200, y: 200 }, { type: "up", x: 200, y: 200 }])
    pressKey("Enter", "Enter")
    advanceFrames(2)
    click("vector-anchor-1")
    advanceFrames(2)
    click("vector-mirror-angle")
    advanceFrames(2)
}

describe("point mirroring under an open Shape key", () => {
    test("the flag lands on the base point; both poses turn their handle; no new key", () => {
        const host = mount()
        setAngle()
        const p = stored(host)
        const keys = tracks(host).m1.anchors!
        const pose = morphAnchors(p.anchors, keys[1].v)
        expect({ flag: p.anchors[1].mirror ?? null, keys: keys.map(k => k.t), base: collinear(p.anchors[1]), pose: collinear(pose[1]), poseOut: [pose[1].outDx, pose[1].outDy] })
            .toEqual({ flag: "angle", keys: [0, 1], base: true, pose: true, poseOut: [20, 30] })
    })

    test("one undo brings the point and the keys back", () => {
        const host = mount()
        setAngle()
        expect(stored(host).anchors[1].mirror).toBe("angle")
        host.current.undo()
        flushAll()
        expect({ anchors: stored(host).anchors, tracks: tracks(host) }).toEqual({ anchors: BASE, tracks: KEYS })
    })

    test("a scrub across the key keeps the flag; at each key the handles stay in line", () => {
        const host = mount()
        setAngle()
        const p = stored(host)
        const at = (t: number) => morphAnchors(p.anchors, evaluateTracks({ keyframes: { tracks: tracks(host) }, t, elementIds: ["m1"] }).get("m1")!.anchors)[1]
        expect([0, 0.25, 0.5, 0.75, 1].map(t => at(t).mirror)).toEqual(["angle", "angle", "angle", "angle", "angle"])
        expect([collinear(at(0)), collinear(at(1))]).toEqual([true, true])
    })

    test("a Lottie round trip keeps both poses in line (Lottie carries no flag)", () => {
        const host = mount()
        setAngle()
        const p = stored(host)
        const out = exportLottie({
            name: "mirror", width: 400, height: 300, pixelsPerUnit: 1, fps: 10, duration: 1,
            members: [{ id: "m1", anchors: p.anchors, closed: true, style: p.style, pivot: { x: 200, y: 200 }, kind: "path" }],
            tracks: { m1: { anchors: tracks(host).m1.anchors! } },
        })
        let n = 0
        const back = importLottie(out.anim, { newId: () => `b${++n}`, frameId: "vf" })
        const bp = back.paths[0]
        const bk = back.tracks[bp.id].anchors!
        expect([collinear(bp.anchors[1]), collinear(morphAnchors(bp.anchors, bk[bk.length - 1].v)[1])]).toEqual([true, true])
    })
})
