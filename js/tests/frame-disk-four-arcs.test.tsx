// The disk, end to end from Contents (#993, #988), as the Handbook makes it:
// four circles with Sweep 60 and Ratio 100% (open arcs, docs/frame-arc-design.md),
// Start 0, 90, 180 and 270, picked in the list (click, Shift-click three),
// Group, the group's Rotation 360 at the end, its key at 0 set Linear in the
// timeline. The board then turns the four arcs as one about the group's
// pivot, at a constant rate. Typing the arc itself is in frame-arc.test.tsx.
//
// The arcs are a ring with gaps: arc k spans 0..60 degrees + 90k about
// (300, 300), radius 100. A probe at 120 degrees sits on an arc at rest and
// in a gap after a 45 degree turn; a probe at 75 degrees the other way round.
// Linear puts 45 degrees at 0.125 s; the default ease is far short of it.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, type, pressKey, clearInput, elementExists, expectElement, getElement, pixelAt } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode, showFrameContents } from "./node-graph-utils"
import { useGraphActions, setKeyframePlayhead } from "../src/node-graph"
import type { NodeGraphAction, Graph } from "../src/node-graph/types"
import type { GraphNode, VectorPath } from "../src/graph-model"
import type { FrameKeyframes, VectorFrameParams } from "../src/node-types"
import { arcAnchors } from "../src/vector"

const SHIFT = { modifiers: magerie.Modifier.Shift }
const C = { x: 300, y: 300 }
const R = 100

function frame(id: string, x: number, y: number, w: number, h: number, extraParams: Record<string, unknown>): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: w, height: h, label: "Frame",
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        params: { width: w, height: h, clipContents: false, ...extraParams },
    }
}

/** A stroked circle made an open 60 degree arc from `start`, as its Arc
 *  fields leave it. */
function arc(id: string, start: number, frameId: string): VectorPath {
    const arcSpec = { start, sweep: 60, ratio: 1 }
    const { anchors, closed } = arcAnchors({ cx: C.x, cy: C.y, rx: R, ry: R }, arcSpec)
    return { id, anchors, closed, arc: arcSpec, style: { fill: "none", stroke: "#ff0000", strokeWidth: 16 }, frameId }
}

const host: { graph?: Graph; act?: (a: NodeGraphAction) => void } = {}

function RoundTrip({ initial, log }: { initial: Graph; log: NodeGraphAction[] }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.graph = graph
    host.act = handleAction
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}

function tapAt(x: number, y: number, shift = false) {
    magerie.injectPointerEvent("down", x, y, shift ? SHIFT : undefined)
    magerie.injectPointerEvent("up", x, y, shift ? SHIFT : undefined)
    flushAll()
}

function tapCentre(testID: string, shift = false) {
    const r = getElement(testID)!.getScreenRect()
    tapAt(r.x + r.width / 2, r.y + r.height / 2, shift)
}

function typeField(valueTestID: string, text: string): void {
    click(valueTestID)
    flushAll()
    expect(elementExists("number-control-edit")).toBe(true)
    clearInput("number-control-edit")
    type("number-control-edit", text)
    pressKey("Enter", "Enter")
    flushAll()
}

/** The scrub's write: the playhead param, through the host. */
function scrubTo(t: number) {
    const node = host.graph!.nodes.find(n => n.id === "vf1")!
    const params = node.params as unknown as VectorFrameParams
    const next = setKeyframePlayhead(params, t)
    host.act!({ type: "paramChange", nodeId: "vf1", paramKey: "keyframes", value: next.keyframes, previousValue: params.keyframes, interim: false })
    flushAll()
}

function probe(deg: number): boolean {
    const r = deg * Math.PI / 180
    const p = pixelAt(Math.round(C.x + R * Math.cos(r)), Math.round(C.y + R * Math.sin(r)))
    return p.r > 200 && p.g < 80 && p.b < 80
}

function lastKeyframes(log: NodeGraphAction[]): FrameKeyframes {
    for (let i = log.length - 1; i >= 0; i--) {
        const a = log[i]
        if (a.type === "paramChange" && a.paramKey === "keyframes") return a.value as FrameKeyframes
    }
    throw new Error("no keyframes write")
}

describe("the disk: four arcs grouped from Contents, Rotation 360, Linear (#993)", () => {
    test("the group turns the four arcs as one, at a constant rate", () => {
        const log: NodeGraphAction[] = []
        const arcs = [0, 1, 2, 3].map(k => arc(`arc${k}`, 90 * k, "vf1"))
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 400, 400, { animationMode: "keyframes", keyframes: { tracks: {}, playhead: 1 } })],
            connections: [],
            annotations: { strokes: [], paths: arcs },
        }
        magerie.setWindowSize(1100, 1000)
        mountTestHarness(<RoundTrip initial={graph} log={log} />)
        flushAll()
        // Liveness for the probes: on an arc at 120, in a gap at 75.
        expect(probe(120)).toBe(true)
        expect(probe(75)).toBe(false)

        // 1. Contents: click, Shift-click three, Group.
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        showFrameContents()
        flushAll()
        tapCentre("vfrow-arc0")
        for (const k of [1, 2, 3]) tapCentre(`vfrow-arc${k}`, true)
        click("vector-frame-group-btn-vf1")
        flushAll()
        const made = log.find(a => a.type === "createVectorGroup") as Extract<NodeGraphAction, { type: "createVectorGroup" }>
        expect([...made.childPathIds].sort()).toEqual(["arc0", "arc1", "arc2", "arc3"])
        const gid = made.group.id

        // 2. The group's row, its Rotation 360 at the end (playhead 1).
        tapCentre(`vfrow-${gid}`)
        expectElement("frame-group-fields-vf1").toBeVisible()
        typeField("frame-group-rotation-vf1", "360")
        const keyed = lastKeyframes(log).tracks[gid]
        expect(keyed.rotation!.map(k => k.t)).toEqual([0, 1])
        expect(Math.abs(keyed.pivot!.x - (C.x - 100)) < 1).toBe(true)
        expect(Math.abs(keyed.pivot!.y - (C.y - 100)) < 1).toBe(true)

        // 3. The timeline: open the group's row, click its key at 0, Linear.
        click("vector-frame-tab-states-vf1")
        flushAll()
        click(`frame-kf-expand-${gid}-vf1`)
        flushAll()
        const k0 = getElement(`frame-kf-key-${gid}-rotation-0-vf1`)!.getScreenRect()
        tapAt(k0.x + k0.width / 2, k0.y + k0.height / 2)
        click("frame-kf-ease-linear-vf1")
        flushAll()
        expect(lastKeyframes(log).tracks[gid].rotation![0].ease).toEqual({ kind: "linear" })

        // 4. The board: at rest, then a constant-rate 45 degrees at 0.125 s.
        scrubTo(0)
        expect(probe(120)).toBe(true)
        expect(probe(75)).toBe(false)
        scrubTo(0.125)
        expect(probe(120)).toBe(false)
        expect(probe(75)).toBe(true)
        // And a full turn lands back where it started.
        scrubTo(1)
        expect(probe(120)).toBe(true)
        expect(probe(75)).toBe(false)
    })
})
