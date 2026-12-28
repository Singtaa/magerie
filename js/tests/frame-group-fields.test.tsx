// A selected Frame GROUP's fields under Contents (#993): X / Y (where its pivot
// is drawn), Scale, Rotation, Opacity, Pivot X / Y. THE RULE: at the design a
// typed value is the group's rest transform (one setVectorGroupProps); at the
// playhead it keys the group's own track, in a later state its override (one
// paramChange). A pivot edit leaves the drawing where it is.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, type, pressKey, clearInput, elementExists, expectElement, getText, auditLayout } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode, showFrameContents } from "./node-graph-utils"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorGroupTransform } from "../src/graph-model"
import type { FrameKeyframes, FrameState } from "../src/node-types"

const DEG = Math.PI / 180

function frame(id: string, x: number, y: number, w: number, h: number, extraParams: Record<string, unknown> = {}): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: w, height: h, label: "Frame",
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        params: { width: w, height: h, clipContents: false, ...extraParams },
    }
}

function bar(id: string, x: number, y: number, frameId: string, parentId?: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id,
        anchors: [a(x, y), a(x + 100, y), a(x + 100, y + 40), a(x, y + 40)],
        closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
        frameId, parentId,
    }
}

function RoundTrip({ initial, log }: { initial: Graph; log: NodeGraphAction[] }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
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

/** Group g1 holds bars a (150..250 x 150..190) and b (150..250 x 230..270)
 *  in a Frame at (100, 100): its bounds centre is (100, 110), Frame space.
 *  Contents open, g1's row picked. */
function mountGroup(extraParams: Record<string, unknown>, transform?: VectorGroupTransform): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const graph: Graph = {
        nodes: [frame("vf1", 100, 100, 400, 300, extraParams)],
        connections: [],
        annotations: {
            strokes: [],
            paths: [bar("a", 150, 150, "vf1", "g1"), bar("b", 150, 230, "vf1", "g1")],
            groups: [{ id: "g1", frameId: "vf1", order: 0, name: "Group", ...(transform ? { transform } : {}) }],
        },
    }
    mountTestHarness(<RoundTrip initial={graph} log={log} />)
    flushAll()
    expect(selectNode("vf1")).toBe(true)
    flushAll()
    showFrameContents()
    flushAll()
    click("vfrow-g1")
    flushAll()
    return log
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

function entries(log: NodeGraphAction[], from: number): NodeGraphAction[] {
    return log.slice(from).filter(a => !("interim" in a && a.interim))
        .filter(a => a.type === "paramChange" || a.type === "setVectorGroupProps")
}

function restWrite(log: NodeGraphAction[], from: number): VectorGroupTransform {
    const made = entries(log, from)
    expect(made.length).toBe(1)
    const a = made[0] as Extract<NodeGraphAction, { type: "setVectorGroupProps" }>
    expect(a.type).toBe("setVectorGroupProps")
    expect(a.groupId).toBe("g1")
    return a.transform!
}

function near(a: number, b: number) { return Math.abs(a - b) < 1e-6 }

describe("group fields (#993) - the design", () => {
    test("picking a group's row shows its fields, at its bounds centre", () => {
        mountGroup({})
        expectElement("frame-group-fields-vf1").toBeVisible()
        expect(getText("frame-group-x-vf1")).toBe("100")
        expect(getText("frame-group-y-vf1")).toBe("110")
        expect(getText("frame-group-scale-vf1")).toBe("100%")
        expect(getText("frame-group-rotation-vf1")).toBe("0°")
        expect(getText("frame-group-opacity-vf1")).toBe("100%")
        expect(getText("frame-group-pivot-x-vf1")).toBe("100")
        expect(getText("frame-group-pivot-y-vf1")).toBe("110")
        for (const id of ["frame-group-rotation-vf1", "frame-group-pivot-y-vf1"]) {
            expectElement(id).toBeInsideOf("frame-group-fields-vf1")
            expectElement(id).toMeetWCAG("AA")
        }
        expect(auditLayout("frame-group-fields-vf1").filter(i => i.severity === "error")).toHaveLength(0)
        // A group's fields replace the member fields: no member is picked.
        expect(elementExists("frame-member-fields-vf1")).toBe(false)
    })

    test("picking a group's row selects the group on the board too: its box shows; a member's row shows the member's", () => {
        mountGroup({})
        expectElement("frame-group-fields-vf1").toBeVisible()
        expect(elementExists("lasso-transform-bbox")).toBe(true)
        // The group's box stores its pivot, so it shows the dot.
        expect(elementExists("lasso-transform-hit-pivot")).toBe(true)
        // A member row picks the member again: its own box (no dot at base,
        // nothing stores one) replaces the group's.
        click("vfrow-a")
        flushAll()
        expect(elementExists("lasso-transform-bbox")).toBe(true)
        expect(elementExists("lasso-transform-hit-pivot")).toBe(false)
        expect(elementExists("frame-group-fields-vf1")).toBe(false)
    })

    test("Rotation sets the rest transform about the bounds centre, one entry", () => {
        const log = mountGroup({})
        const n = log.length
        typeField("frame-group-rotation-vf1", "90")
        const t = restWrite(log, n)
        expect(t.pivot).toEqual({ x: 100, y: 110 })
        expect(t.translate).toEqual({ x: 0, y: 0 })
        expect(near(t.rotation, 90 * DEG)).toBe(true)
        expect(t.scale).toEqual({ x: 1, y: 1 })
        expect(t.opacity).toBe(1)
        expect(getText("frame-group-rotation-vf1")).toBe("90°")
    })

    test("X moves the group by the difference", () => {
        const log = mountGroup({})
        const n = log.length
        typeField("frame-group-x-vf1", "130")
        expect(restWrite(log, n).translate).toEqual({ x: 30, y: 0 })
        expect(getText("frame-group-x-vf1")).toBe("130")
    })

    test("Pivot X moves the pivot and keeps a rotated group where it is drawn", () => {
        const log = mountGroup({}, { pivot: { x: 100, y: 110 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 90 * DEG, opacity: 1 })
        expect(getText("frame-group-rotation-vf1")).toBe("90°")
        const n = log.length
        typeField("frame-group-pivot-x-vf1", "150")
        const t = restWrite(log, n)
        expect(t.pivot).toEqual({ x: 150, y: 110 })
        // t' = t + (R - I)(p' - p): R(90)(50, 0) = (0, 50), minus (50, 0).
        expect(near(t.translate.x, -50)).toBe(true)
        expect(near(t.translate.y, 50)).toBe(true)
        expect(near(t.rotation, 90 * DEG)).toBe(true)
    })
})

describe("group fields (#993) - past the design", () => {
    test("the disk path: Rotation 360 at the end key keys the group's own track", () => {
        const log = mountGroup({ keyframes: { tracks: {}, playhead: 1 } })
        expect(getText("frame-group-rotation-vf1")).toBe("0°")
        const n = log.length
        typeField("frame-group-rotation-vf1", "360")
        const made = entries(log, n)
        expect(made.length).toBe(1)
        const w = made[0] as Extract<NodeGraphAction, { type: "paramChange" }>
        expect(w.paramKey).toBe("keyframes")
        const tr = (w.value as FrameKeyframes).tracks.g1
        expect(tr.rotation!.length).toBe(2)
        expect(tr.rotation![0]).toEqual({ t: 0, v: 0 })
        expect(tr.rotation![1].t).toBe(1)
        expect(near(tr.rotation![1].v, 360 * DEG)).toBe(true)
        expect(tr.pivot).toEqual({ x: 100, y: 110 })
        // The members are untouched: the parent is what turns.
        expect("a" in (w.value as FrameKeyframes).tracks).toBe(false)
        expect(getText("frame-group-rotation-vf1")).toBe("360°")
    })

    test("Opacity at the playhead keys the group's opacity", () => {
        const log = mountGroup({ keyframes: { tracks: {}, playhead: 1 } })
        typeField("frame-group-opacity-vf1", "50")
        const w = entries(log, 0).pop() as Extract<NodeGraphAction, { type: "paramChange" }>
        expect((w.value as FrameKeyframes).tracks.g1.opacity!.find(k => k.t === 1)!.v).toBe(0.5)
        expect(getText("frame-group-opacity-vf1")).toBe("50%")
    })

    test("in a later state, Scale writes the group's override, one entry", () => {
        const states: FrameState[] = [{ id: "s0", name: "Base", holdSec: 0, overrides: {} }, { id: "s1", name: "Two", holdSec: 0, overrides: {} }]
        const log = mountGroup({ states, activeState: 1 })
        const n = log.length
        typeField("frame-group-scale-vf1", "50")
        const made = entries(log, n)
        expect(made.length).toBe(1)
        const w = made[0] as Extract<NodeGraphAction, { type: "paramChange" }>
        expect(w.paramKey).toBe("states")
        const ov = (w.value as FrameState[])[1].overrides.g1
        expect(ov.transform!.scale).toEqual({ x: 0.5, y: 0.5 })
        expect(ov.transform!.pivot).toEqual({ x: 100, y: 110 })
        expect(getText("frame-group-scale-vf1")).toBe("50%")
    })
})
