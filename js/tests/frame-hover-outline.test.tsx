// Figma's hover outline: pointing at a Frame member outlines what a click
// there would pick, before the click. A grouped member shows its group (the
// member itself with Cmd, or inside an entered group), a locked one nothing,
// a selected one nothing more than its selection; a press clears the outline
// and a drag shows none.
// A moved group's member is outlined, hovered or selected, where the group
// draws it. A shape's own outline, pixel by pixel: frame-hover-path-outline.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, expectElement, elementExists, advanceFrames, getRect, getElement, getPathBounds, pointerSequence, primaryModifier } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph, GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../src/graph-model"
import { PlaybackStore } from "../src/pipeline"

const CMD = primaryModifier()

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number, order: number, parentId?: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true, order,
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", ...(parentId ? { parentId } : {}),
    }
}

// P1 loose; G holds P2 and P3; the locked L holds P4; I1 and T1 loose.
const G: VectorGroup = { id: "g1", frameId: "vf1", order: 1 }
const L: VectorGroup = { id: "l1", frameId: "vf1", order: 4, locked: true }
const PATHS = [rect("p1", 130, 140, 60, 60, 0), rect("p2", 230, 140, 40, 40, 0, "g1"), rect("p3", 290, 140, 40, 40, 1, "g1"), rect("p4", 130, 330, 30, 30, 0, "l1")]
const I1: FrameImageElement = { id: "i1", frameId: "vf1", x: 300, y: 250, width: 60, height: 60, source: { kind: "node", nodeId: "src1" }, order: 2 }
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const T1: TextObject = { id: "t1", x: 420, y: 160, text: "Hi", fontFamily: "Helvetica", fontSize: 24, color: "#000000", frameId: "vf1", order: 3 }
const EVERY = ["p1", "p2", "p3", "p4", "g1", "l1", "i1", "t1"]

function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

function RoundTrip({ initial, store }: { initial: Graph; store: PlaybackStore }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            playbackStore={store}
        />
    )
}

function mount() {
    magerie.injectModifierState(0)
    magerie.setWindowSize(1100, 900)
    const annotations = { strokes: [], paths: PATHS, groups: [G, L], images: [I1], texts: [T1] }
    mountTestHarness(<RoundTrip initial={{ nodes: [frame()], connections: [], annotations }} store={texturedStore()} />)
    flushAll()
    hideFrameContents()
}

/** The pointer at (x, y), no button down. */
function point(x: number, y: number, modifiers?: number) {
    pointerSequence([{ type: "move", x, y, modifiers, buttons: 0 }])
    advanceFrames(1)
}

/** The one picked path's box as [x, y, width, height], from its corner handles, or null. */
function pickedBox(id: string): [number, number, number, number] | null {
    if (!elementExists(`vector-path-selection-${id}`) || !elementExists("lasso-transform-handle-corner-tl")) return null
    const centre = (testId: string) => { const r = getElement(testId).getScreenRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }
    const tl = centre("lasso-transform-handle-corner-tl"), br = centre("lasso-transform-handle-corner-br")
    return [Math.round(tl.x), Math.round(tl.y), Math.round(br.x - tl.x), Math.round(br.y - tl.y)]
}

function clickAt(x: number, y: number, modifiers?: number) {
    pointerSequence([{ type: "down", x, y, modifiers }, { type: "up", x, y, modifiers }])
}

/** A path's outline (its own shape) as [x, y, width, height]: the drawn
 *  bounds less the 1 pt line's half and the 1 pt AA fringe they include. */
function pathOutline(id: string): number[] | null {
    const b = getPathBounds(`frame-hover-${id}`)
    return b ? [b.x + 1.5, b.y + 1.5, b.width - 3, b.height - 3].map(v => Math.round(v)) : null
}

/** Which ids have an outline now. */
function outlined(): string[] {
    return EVERY.filter(id => elementExists(`frame-hover-${id}`))
}

// Empty board, right of the Frame.
const OFF = [700, 500] as const

describe("frame hover outline", () => {
    test("a loose shape: its own outline, gone when the pointer leaves", () => {
        mount()
        point(160, 170)
        expect(outlined()).toEqual(["p1"])
        expect(pathOutline("p1")).toEqual([130, 140, 60, 60])

        point(...OFF)
        expect(outlined()).toEqual([])
    })

    test("a grouped shape: the group's box, what a click selects", () => {
        mount()
        point(250, 160)
        expect(outlined()).toEqual(["g1"])
        const r = getRect("frame-hover-g1")
        expect([r.x, r.y, r.width, r.height]).toEqual([230, 140, 100, 40])
        // Moving to the other member keeps the group's outline.
        point(310, 160)
        expect(outlined()).toEqual(["g1"])
    })

    test("with Cmd: the shape itself", () => {
        mount()
        point(250, 160, CMD)
        expect(outlined()).toEqual(["p2"])
    })

    test("Cmd pressed and let go with the pointer still: the shape, then its group", () => {
        mount()
        point(250, 160)
        expect(outlined()).toEqual(["g1"])
        magerie.injectModifierState(CMD)
        flushAll()
        expect(outlined()).toEqual(["p2"])
        magerie.injectModifierState(0)
        flushAll()
        expect(outlined()).toEqual(["g1"])
    })

    test("inside an entered group: the shape itself", () => {
        mount()
        // A double-click enters G and selects P2; P3 is now what a click picks.
        clickAt(250, 160)
        clickAt(250, 160)
        expect(pickedBox("p2")).toEqual([230, 140, 40, 40])
        point(310, 160)
        expect(outlined()).toEqual(["p3"])
    })

    test("an image and a text: outlined in their own view", () => {
        mount()
        point(330, 280)
        expect(outlined()).toEqual(["i1"])
        expectElement("frame-hover-i1").toBeInsideOf("frame-image-i1")

        const t = getRect("text-object-t1")
        point(t.x + t.width / 2, t.y + t.height / 2)
        expect(outlined()).toEqual(["t1"])
        expectElement("frame-hover-t1").toBeInsideOf("text-object-t1")
    })

    test("a locked group's shape: no outline", () => {
        mount()
        point(160, 170)
        expect(outlined()).toEqual(["p1"])
        point(145, 345)
        expect(outlined()).toEqual([])
    })

    test("a selected shape: its selection, no outline", () => {
        mount()
        clickAt(160, 170)
        expect(pickedBox("p1")).toEqual([130, 140, 60, 60])
        point(330, 280)
        expect(outlined()).toEqual(["i1"])
        point(160, 170)
        expect(outlined()).toEqual([])
    })

    test("a press clears it, and a drag over other members shows none", () => {
        mount()
        point(330, 280)
        expect(outlined()).toEqual(["i1"])

        pointerSequence([{ type: "down", x: 330, y: 280 }])
        expect(outlined()).toEqual([])
        for (const [x, y] of [[300, 240], [250, 190], [200, 175], [160, 170]] as const) {
            pointerSequence([{ type: "move", x, y }])
            advanceFrames(1)
            expect(outlined()).toEqual([])
        }
        pointerSequence([{ type: "up", x: 160, y: 170 }])
    })

    test("a marquee from empty board shows none over the shapes it crosses", () => {
        mount()
        point(160, 170)
        expect(outlined()).toEqual(["p1"])
        point(...OFF)
        pointerSequence([{ type: "down", x: 520, y: 410 }])
        for (const [x, y] of [[420, 300], [320, 220], [250, 160], [160, 170]] as const) {
            pointerSequence([{ type: "move", x, y }])
            advanceFrames(1)
            expect(outlined()).toEqual([])
        }
        pointerSequence([{ type: "up", x: 160, y: 170 }])
    })
})

// G dragged by P2 from (250, 160) to (290, 200): the group's rest transform
// moves P2 to (270, 180) and P3 to (330, 180), its anchors untouched.
function dragGroup() {
    point(250, 160)
    pointerSequence([{ type: "down", x: 250, y: 160 }])
    for (const [x, y] of [[260, 170], [270, 180], [290, 200]] as const) {
        pointerSequence([{ type: "move", x, y }])
        advanceFrames(1)
    }
    pointerSequence([{ type: "up", x: 290, y: 200 }])
    advanceFrames(2)
}

describe("frame hover outline - a moved group's members", () => {
    test("after a group drag, a member's outline sits where the group drew it", () => {
        mount()
        dragGroup()
        // The drag selected G, so only Cmd outlines a member of it; the
        // pointer comes back onto P2 at its new place.
        point(...OFF)
        point(290, 200, CMD)
        expect(outlined()).toEqual(["p2"])
        expect(pathOutline("p2")).toEqual([270, 180, 40, 40])
    })

    test("a moved group's member in a multi-selection: its selection box where the group drew it", () => {
        mount()
        dragGroup()
        clickAt(290, 200, CMD)
        clickAt(160, 170, CMD | magerie.Modifier.Shift)
        advanceFrames(1)
        // Liveness: both are selected, so neither is the edit path.
        expect(elementExists("vector-path-selection-p1")).toBe(true)
        const r = getRect("vector-path-selection-p2")
        expect([r.x, r.y, r.width, r.height]).toEqual([270, 180, 40, 40])
    })
})
