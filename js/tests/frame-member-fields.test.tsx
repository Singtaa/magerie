// Typed Transform fields for a selected Frame member (Position / Scale /
// Rotation, under the Contents tree), and the Frame popover staying on screen.
//
// Pins:
//   - the writer seam (setMemberLinear): ONE channel per typed field in
//     Keyframes (THE RULE, two-key rule, the stored pivot wins), a re-pivoted
//     override in States, nothing on a base edit, rotation unbounded;
//   - e2e through NodeGraph, per mode: Keyframes at the playhead keys only the
//     typed channel and the member redraws; a path's design takes Position
//     only; a state override takes Scale; an image's design takes Rotation;
//   - a Frame that fills the view opens its Contents and Animate popovers
//     inside the board instead of below the window.

import React from "react"
import {
    describe,
    describeIf,
    test,
    expect,
    mountTestHarness,
    flushAll,
    click,
    type,
    pressKey,
    clearInput,
    elementExists,
    expectElement,
    getRect,
    getText,
    getPathBounds,
    auditLayout,
    pointerSequence,
} from "./framework"
import { showFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { setMemberLinear, setMemberOverrideTransform, translateMemberOverride, setMemberOpacity, memberEditTarget, useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, FrameImageElement } from "../src/graph-model"
import type { FrameKeyframes, FrameState, VectorFrameParams } from "../src/node-types"
import { PlaybackStore, isGPUAvailable } from "../src/pipeline"
import { applyTransformation } from "../src/lasso"

const DEG = Math.PI / 180

function frame(id: string, x: number, y: number, w: number, h: number, extraParams: Record<string, unknown> = {}): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: w, height: h, label: "Frame",
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        params: { width: w, height: h, clipContents: false, ...extraParams },
    }
}

/** A filled 100x40 bar: a quarter turn visibly swaps its width and height. */
function bar(id: string, x: number, y: number, frameId: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id,
        anchors: [a(x, y), a(x + 100, y), a(x + 100, y + 40), a(x, y + 40)],
        closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
        frameId,
    }
}

// Writer seam

describe("member fields - setMemberLinear", () => {
    const pivot = { x: 50, y: 20 }
    const kf = (playhead: number, tracks: FrameKeyframes["tracks"] = {}): VectorFrameParams =>
        ({ width: 300, height: 300, keyframes: { tracks, playhead } }) as VectorFrameParams

    test("Keyframes at 0 with no keys is a base edit: nothing written", () => {
        const p = kf(0)
        expect(setMemberLinear(p, "m1", { rotation: 1 }, pivot)).toBe(p)
    })

    test("Keyframes past 0: two rotation keys, the pivot stored, no other channel", () => {
        const next = setMemberLinear(kf(1), "m1", { rotation: 720 * DEG }, pivot)
        const tr = next.keyframes!.tracks.m1
        expect(tr.rotation).toEqual([{ t: 0, v: 0 }, { t: 1, v: 720 * DEG }])
        expect(tr.pivot).toEqual(pivot)
        expect(tr.translate).toBe(undefined)
        expect(tr.scale).toBe(undefined)
    })

    test("a stored track pivot wins over the one passed in", () => {
        const next = setMemberLinear(kf(1, { m1: { pivot: { x: 5, y: 6 } } }), "m1", { scale: { x: 2, y: 2 } }, pivot)
        expect(next.keyframes!.tracks.m1.pivot).toEqual({ x: 5, y: 6 })
        expect(next.keyframes!.tracks.m1.scale).toEqual([{ t: 0, v: { x: 1, y: 1 } }, { t: 1, v: { x: 2, y: 2 } }])
    })

    test("States: the override re-pivots on the member before scaling (the member stays put)", () => {
        // A body-drag override pivots at the frame corner (0, 0); scaling it
        // there would fling the member. Re-expressed about the member centre,
        // the centre maps where it did.
        const states: FrameState[] = [
            { id: "s0", holdSec: 0.5, overrides: {} },
            { id: "s1", holdSec: 0.5, overrides: { m1: { transform: { pivot: { x: 0, y: 0 }, translate: { x: 10, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 } } } },
        ]
        const p = { width: 300, height: 300, states, activeState: 1 } as VectorFrameParams
        const next = setMemberLinear(p, "m1", { scale: { x: 0.5, y: 0.5 } }, pivot)
        const xf = next.states![1].overrides!.m1.transform!
        expect(xf.scale).toEqual({ x: 0.5, y: 0.5 })
        const c = applyTransformation(xf, pivot)
        expect(Math.abs(c.x - (pivot.x + 10))).toBeLessThan(1e-9)
        expect(Math.abs(c.y - pivot.y)).toBeLessThan(1e-9)
    })

    test("States base state (0) and a still frame write nothing", () => {
        const states: FrameState[] = [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: {} }]
        const base = { width: 300, height: 300, states, activeState: 0 } as VectorFrameParams
        expect(setMemberLinear(base, "m1", { rotation: 1 }, pivot)).toBe(base)
        const still = { width: 300, height: 300 } as VectorFrameParams
        expect(setMemberLinear(still, "m1", { rotation: 1 }, pivot)).toBe(still)
    })
})

// A member that already has keys is routed to the OVERRIDE by memberEditTarget
// at any playhead. Its writers must then write one: at t=0, a channel with no
// keys of its own used to fall into THE RULE's "no keys, t=0 -> base edit"
// exit and return params unchanged, so the write vanished (neither a key nor a
// base edit - the router had already chosen the override). Now it lands as a
// single key at 0, which plays exactly as a base edit would and reads back.
describe("keyframes at t=0 on a member that already has keys", () => {
    const pivot = { x: 50, y: 20 }
    const keyed = (): VectorFrameParams => ({
        width: 300, height: 300,
        keyframes: { playhead: 0, tracks: { m1: { translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 30, y: 0 } }] } } },
    }) as VectorFrameParams

    test("premise: the router sends this member to the override", () => {
        expect(memberEditTarget(keyed(), "m1")).toBe("override")
    })

    test("a typed Rotation keys rotation at 0", () => {
        const next = setMemberLinear(keyed(), "m1", { rotation: 90 * DEG }, pivot)
        expect(next.keyframes!.tracks.m1.rotation).toEqual([{ t: 0, v: 90 * DEG }])
        expect(next.keyframes!.tracks.m1.translate!.length).toBe(2)
    })

    test("the box's whole-TRS write keys its rotation at 0", () => {
        const next = setMemberOverrideTransform(keyed(), "m1", { pivot, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0.5 })
        expect(next.keyframes!.tracks.m1.rotation).toEqual([{ t: 0, v: 0.5 }])
    })

    test("a body drag on a member keyed only in rotation keys translate at 0", () => {
        const p = { width: 300, height: 300, keyframes: { playhead: 0, tracks: { m1: { rotation: [{ t: 1, v: 1 }] } } } } as VectorFrameParams
        expect(memberEditTarget(p, "m1")).toBe("override")
        const next = translateMemberOverride(p, "m1", 12, 0)
        expect(next.keyframes!.tracks.m1.translate).toEqual([{ t: 0, v: { x: 12, y: 0 } }])
    })

    test("opacity (no design value to fall back to) keys at 0", () => {
        const next = setMemberOpacity(keyed(), "m1", 0.4)
        expect(next.keyframes!.tracks.m1.opacity).toEqual([{ t: 0, v: 0.4 }])
    })

    test("a member with NO keys at t=0 is still a design edit (THE RULE's base case)", () => {
        const p = { width: 300, height: 300, keyframes: { playhead: 0, tracks: {} } } as VectorFrameParams
        expect(memberEditTarget(p, "m1")).toBe("base")
        expect(setMemberLinear(p, "m1", { rotation: 1 }, pivot)).toBe(p)
        expect(translateMemberOverride(p, "m1", 5, 0)).toBe(p)
    })
})

// e2e through NodeGraph

function lastParamChange(log: NodeGraphAction[], key: string) {
    for (let i = log.length - 1; i >= 0; i--) {
        const a = log[i]
        if (a.type === "paramChange" && a.paramKey === key) return a
    }
    return undefined
}

/** The host round trip, as in the app: NodeGraph emits, useGraphActions
 *  applies, and the new graph flows back in - so a committed key redraws. */
function RoundTrip({ initial, log, playbackStore }: { initial: Graph; log: NodeGraphAction[]; playbackStore?: PlaybackStore }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            playbackStore={playbackStore}
        />
    )
}

function mountPath(extraParams: Record<string, unknown>): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const graph: Graph = {
        nodes: [frame("vf1", 100, 100, 300, 300, extraParams)],
        connections: [],
        annotations: { strokes: [], paths: [bar("m1", 150, 150, "vf1")] },
    }
    mountTestHarness(<RoundTrip initial={graph} log={log} />)
    flushAll()
    // Tap-select the member (the bar spans 150..250 x 150..190).
    expect(magerie.hitTestPath(200, 170).includes("vector-path-m1")).toBe(true)
    pointerSequence([
        { type: "down", x: 200, y: 170 },
        { type: "up", x: 200, y: 170 },
    ])
    showFrameContents()
    flushAll()
    return log
}

/** Click a field's value, type, Enter - the person's path. */
function typeField(valueTestID: string, text: string): void {
    click(valueTestID)
    flushAll()
    expect(elementExists("number-control-edit")).toBe(true)
    clearInput("number-control-edit")
    type("number-control-edit", text)
    pressKey("Enter", "Enter")
    flushAll()
}

/** The bar as drawn: the committed layer's path, or - while its design is
 *  being edited - the edit overlay's own copy (the committed layer skips it). */
function barBounds() {
    return getPathBounds("vector-path-m1") ?? getPathBounds("vector-body")
}

/** Is the board pixel at (x, y) the bar's red (the frame fill is white)? */
function isRed(x: number, y: number): boolean {
    magerie.forceRender()
    const p = magerie.readPixel(x, y)
    if (!p) throw new Error(`readPixel(${x}, ${y}) failed`)
    return p.r > 200 && p.g < 80 && p.b < 80
}

describe("member fields e2e - Keyframes", () => {
    test("typing Rotation 450 at 1s keys rotation only, and the bar turns", () => {
        const log = mountPath({ keyframes: { tracks: {}, playhead: 1 } })
        expectElement("frame-member-fields-vf1").toBeVisible()
        expect(getText("frame-member-rotation-vf1")).toBe("0°")
        expect(getText("frame-member-scale-vf1")).toBe("100%")
        // Liveness: the bar is drawn where the pixel probes expect it.
        expect(isRed(160, 170)).toBe(true)
        expect(isRed(200, 210)).toBe(false)

        typeField("frame-member-rotation-vf1", "450")

        const write = lastParamChange(log, "keyframes")
        expect(write).toBeTruthy()
        expect(write!.interim).toBe(false)
        const tr = (write!.value as FrameKeyframes).tracks.m1
        expect(tr.rotation!.length).toBe(2)
        expect(tr.rotation![0]).toEqual({ t: 0, v: 0 })
        expect(tr.rotation![1].t).toBe(1)
        expect(Math.abs(tr.rotation![1].v - 450 * DEG)).toBeLessThan(1e-9)
        // Frame-local centre of the bar.
        expect(tr.pivot).toEqual({ x: 100, y: 70 })
        expect(tr.translate).toBe(undefined)
        expect(tr.scale).toBe(undefined)
        // The member redrew a quarter turn over (450 = 360 + 90), and the
        // field reads the unwrapped value back.
        expect(isRed(200, 210)).toBe(true)
        expect(isRed(160, 170)).toBe(false)
        expect(getText("frame-member-rotation-vf1")).toBe("450°")
    })

    test("typing X at 1s keys translate only, and the bar moves by exactly the difference", () => {
        const log = mountPath({ keyframes: { tracks: {}, playhead: 1 } })
        expect(getText("frame-member-x-vf1")).toBe("100")
        expect(isRed(165, 170)).toBe(true)
        expect(isRed(265, 170)).toBe(false)
        typeField("frame-member-x-vf1", "130")
        const tr = (lastParamChange(log, "keyframes")!.value as FrameKeyframes).tracks.m1
        expect(tr.translate).toEqual([{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 30, y: 0 } }])
        expect(tr.rotation).toBe(undefined)
        expect(tr.scale).toBe(undefined)
        expect(isRed(265, 170)).toBe(true)
        expect(isRed(165, 170)).toBe(false)
        expect(getText("frame-member-x-vf1")).toBe("130")
    })
})

describe("member fields e2e - Keyframes at 0 on a keyed member", () => {
    test("typing Rotation at t=0 on a member keyed in Position keys rotation at 0, and the bar turns", () => {
        const log = mountPath({ keyframes: { playhead: 0, tracks: { m1: { translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 30, y: 0 } }] } } } })
        expect(elementExists("frame-member-rotation-vf1")).toBe(true)
        expect(isRed(160, 170)).toBe(true)
        typeField("frame-member-rotation-vf1", "90")
        const write = lastParamChange(log, "keyframes")
        expect(write).toBeTruthy()
        const tr = (write!.value as FrameKeyframes).tracks.m1
        expect(tr.rotation!.length).toBe(1)
        expect(tr.rotation![0].t).toBe(0)
        expect(Math.abs(tr.rotation![0].v - 90 * DEG)).toBeLessThan(1e-9)
        expect(isRed(200, 210)).toBe(true)
        expect(isRed(160, 170)).toBe(false)
        expect(getText("frame-member-rotation-vf1")).toBe("90°")
    })
})

describe("keyed member at t=0 - the board draws the keyed pose", () => {
    test("dragging a Position-keyed member at t=0 moves it on screen, not just in the key", () => {
        const log = mountPath({ keyframes: { playhead: 0, tracks: { m1: { translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 30, y: 0 } }] } } } })
        expect(isRed(160, 170)).toBe(true)
        expect(isRed(270, 170)).toBe(false)
        // Off the centre: the box's pivot dot sits there.
        pointerSequence([
            { type: "down", x: 170, y: 178 },
            { type: "move", x: 210, y: 178 },
        ])
        pointerSequence([{ type: "up", x: 210, y: 178 }])
        const tr = (lastParamChange(log, "keyframes")!.value as FrameKeyframes).tracks.m1
        expect(tr.translate![0].t).toBe(0)
        expect(tr.translate![0].v.x > 0).toBe(true)
        expect(isRed(270, 170)).toBe(true)
        expect(isRed(160, 170)).toBe(false)
    })
})

describe("member fields e2e - a path's design", () => {
    test("a still frame offers Position and Rotation; typing Y moves the path itself", () => {
        const log = mountPath({})
        expectElement("frame-member-fields-vf1").toBeVisible()
        expect(elementExists("frame-member-y-vf1")).toBe(true)
        expect(elementExists("frame-member-rotation-vf1")).toBe(true)
        expect(elementExists("frame-member-scale-vf1")).toBe(false)
        const before = barBounds()!
        typeField("frame-member-y-vf1", "90")
        expect(log.some(a => a.type === "updateVectorPath")).toBe(true)
        expect(lastParamChange(log, "keyframes")).toBe(undefined)
        expect(lastParamChange(log, "states")).toBe(undefined)
        const after = barBounds()!
        expect(Math.abs(after.y - before.y - 20)).toBeLessThan(0.5)
        expect(getText("frame-member-y-vf1")).toBe("90")
    })
})

describe("member fields e2e - a path's rest rotation", () => {
    test("typing Rotation 30 turns the path itself: its rotation, the anchors as they were", () => {
        const log = mountPath({})
        typeField("frame-member-rotation-vf1", "30")
        const w = log.filter((e): e is Extract<NodeGraphAction, { type: "updateVectorPath" }> => e.type === "updateVectorPath").pop()!
        expect(Math.abs(w.rotation! - Math.PI / 6)).toBeLessThan(1e-9)
        const was = bar("m1", 150, 150, "vf1").anchors
        w.anchors.forEach((q, i) => expect(Math.abs(q.x - was[i].x) + Math.abs(q.y - was[i].y)).toBeLessThan(1e-9))
        expect(lastParamChange(log, "states")).toBe(undefined)
        expect(getText("frame-member-rotation-vf1")).toBe("30°")
    })
})

describe("member fields e2e - States", () => {
    test("typing Scale 50 in state 2 writes that state's override, and the bar halves", () => {
        const states: FrameState[] = [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: {} }]
        const log = mountPath({ states, activeState: 1 })
        expect(isRed(160, 170)).toBe(true)
        typeField("frame-member-scale-vf1", "50")
        const next = lastParamChange(log, "states")!.value as FrameState[]
        const xf = next[1].overrides!.m1.transform!
        expect(xf.scale.x).toBeCloseTo(0.5)
        expect(xf.scale.y).toBeCloseTo(0.5)
        expect(next[0].overrides).toEqual({})
        expect(isRed(160, 170)).toBe(false)
        // Inside the halved bar, clear of the box's pivot dot at its centre.
        expect(isRed(188, 174)).toBe(true)
        expect(getText("frame-member-scale-vf1")).toBe("50%")
    })
})

function nodeImage(id: string, x: number, y: number, size: number, frameId: string, sourceNodeId: string): FrameImageElement {
    return { id, frameId, x, y, width: size, height: size, source: { kind: "node", nodeId: sourceNodeId } }
}

describeIf(isGPUAvailable(), "member fields e2e - an image's design", () => {
    test("Rotation writes the image's own rotation; Scale is not offered on the design", () => {
        const log: NodeGraphAction[] = []
        const store = new PlaybackStore()
        const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
        store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300)],
            connections: [],
            annotations: { strokes: [], images: [nodeImage("i1", 150, 150, 80, "vf1", "src1")] },
        }
        mountTestHarness(<RoundTrip initial={graph} log={log} playbackStore={store} />)
        flushAll()
        pointerSequence([
            { type: "down", x: 190, y: 190 },
            { type: "up", x: 190, y: 190 },
        ])
        showFrameContents()
        flushAll()
        expect(elementExists("frame-member-rotation-vf1")).toBe(true)
        expect(elementExists("frame-member-scale-vf1")).toBe(false)
        typeField("frame-member-rotation-vf1", "30")
        const upd = log.filter(a => a.type === "updateFrameImage") as Array<Extract<NodeGraphAction, { type: "updateFrameImage" }>>
        expect(upd.length).toBe(1)
        expect(Math.abs((upd[0].rotation ?? 0) - 30 * DEG)).toBeLessThan(1e-6)
        // Rotation about the centre: the rect itself did not move.
        expect(Math.abs(upd[0].x - 150)).toBeLessThan(1e-6)
        expect(Math.abs(upd[0].width - 80)).toBeLessThan(1e-6)
        expect(getText("frame-member-rotation-vf1")).toBe("30°")
        magerie.gpu!.releaseTexture(tex)
    })
})

// Layout: the fields, and the popover on screen

describe("member fields - layout", () => {
    test("the fields sit inside the inspector beside the Frame, readable and untruncated", () => {
        mountPath({ keyframes: { tracks: {}, playhead: 1 } })
        for (const f of ["x", "y", "scale", "rotation"]) {
            const id = `frame-member-${f}-vf1`
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("frame-inspector-panel-vf1")
            expectElement(id).toNotBeTruncated()
            expectElement(id).toMeetWCAG("AA")
        }
        expect(auditLayout("frame-inspector-panel-vf1").filter(i => i.severity === "error")).toHaveLength(0)
    })
})

describe("frame popover placement", () => {
    function mountFillingFrame(): void {
        // The frame covers the board but for a margin, the way Fit leaves it:
        // its pill sits near the bottom edge with no room below.
        const board = { w: 1280, h: 800 }
        const graph: Graph = {
            nodes: [frame("vf1", 20, 20, board.w - 80, board.h - 110, { keyframes: { tracks: {}, playhead: 0 } })],
            connections: [],
            annotations: { strokes: [], paths: [bar("m1", 150, 150, "vf1")] },
        }
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={graph}
                onAction={() => {}}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />,
        )
        flushAll()
    }

    test("Contents opens left of the Frame, its top at the Frame's top, even with no room below the pill", () => {
        mountFillingFrame()
        const pill = getRect("node-title-pill-vf1")
        const board = getRect("node-graph")
        // Liveness: below the pill there is less room than the popover needs.
        expect(board.y + board.height - (pill.y + pill.height)).toBeLessThan(100)
        showFrameContents()
        flushAll()
        const f = getRect("node-vf1"), c = getRect("frame-contents-viewport-vf1")
        expect(c.x).toBeLessThan(f.x)
        expect(c.y).toBeLessThan(pill.y)
    })

    test("Animate opens south too", () => {
        mountFillingFrame()
        const pill = getRect("node-title-pill-vf1")
        click("vector-frame-tab-states-vf1")
        flushAll()
        expect(getRect("vector-frame-popover-vf1").y).toBeGreaterThanOrEqual(pill.y + pill.height)
    })
})
