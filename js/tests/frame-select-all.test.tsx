// Select All at the selection's level (Figma's Cmd+A): with a Frame member or
// group selected, Cmd+A and the Edit menu's Select All both pick everything
// beside it, in its group or at the Frame's top, leaving out what is hidden or
// locked. With nothing in a Frame selected, Select All takes every node as
// before. The key runs the board's real path: keybindings -> graph.selectAll
// -> the bridge.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300; an empty Frame vf2 beside it.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, expectElement, elementExists, advanceFrames, getElement, pointerSequence, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, GraphCommandBridge } from "../src/node-graph"
import { frameLevelPick, type FrameSelectionIds } from "../src/node-graph/frame/frameSelectLevel"
import type { Graph, GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../src/graph-model"
import { PlaybackStore } from "../src/pipeline"

const CMD = primaryModifier()

function frame(id: string, x: number, width: number): GraphNode {
    return {
        id, type: "vectorFrame", x, y: 100, width, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        // Snapping off: the nudges land exactly.
        params: { width, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number, order: number, parentId?: string, frameId = "vf1"): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true, order,
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId, ...(parentId ? { parentId } : {}),
    }
}

// Top level: P1, G (P2, P3 and G2 with P6), I1, T1, the locked L (P4) and
// the hidden H (P5).
const G: VectorGroup = { id: "g1", frameId: "vf1", order: 1 }
const G2: VectorGroup = { id: "g2", frameId: "vf1", parentId: "g1", order: 2 }
const L: VectorGroup = { id: "l1", frameId: "vf1", order: 4, locked: true }
const H: VectorGroup = { id: "h1", frameId: "vf1", order: 5, visible: false }
const PATHS = [
    rect("p1", 130, 140, 60, 60, 0),
    rect("p2", 230, 140, 40, 40, 0, "g1"), rect("p3", 290, 140, 40, 40, 1, "g1"), rect("p6", 350, 140, 30, 30, 0, "g2"),
    rect("p4", 130, 330, 30, 30, 0, "l1"), rect("p5", 200, 330, 30, 30, 0, "h1"),
]
const I1: FrameImageElement = { id: "i1", frameId: "vf1", x: 300, y: 250, width: 60, height: 60, source: { kind: "node", nodeId: "src1" }, order: 2 }
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const T1: TextObject = { id: "t1", x: 420, y: 160, text: "Hi", fontFamily: "Helvetica", fontSize: 24, color: "#000000", frameId: "vf1", order: 3 }

const ids = (o: Partial<Record<keyof FrameSelectionIds, string[]>>): FrameSelectionIds => ({
    paths: new Set(o.paths), images: new Set(o.images), texts: new Set(o.texts), groups: new Set(o.groups),
})

describe("frame select all: the level beside the selection", () => {
    const src = (paths: VectorPath[] = PATHS, textRect = (id: string) => (id === "t1" ? { x: 420, y: 160, width: 30, height: 28 } : undefined)) => ({
        nodes: [frame("vf1", 100, 400), frame("vf2", 600, 200)], paths, groups: [G, G2, L, H], images: [I1], texts: [T1], textRect,
    })

    test("beside a top-level member: the Frame's top level, a group as one, locked and hidden left out", () => {
        expect(frameLevelPick(src(), ids({ paths: ["p1"] }))).toEqual({ paths: ["p1"], images: ["i1"], texts: ["t1"], groups: ["g1"], entered: null })
    })
    test("inside a group: its children, with that group entered", () => {
        expect(frameLevelPick(src(), ids({ paths: ["p2"] }))).toEqual({ paths: ["p2", "p3"], images: [], texts: [], groups: ["g2"], entered: "g1" })
    })
    test("a selected group's level is the one it sits in", () => {
        expect(frameLevelPick(src(), ids({ groups: ["g2"] }))).toEqual({ paths: ["p2", "p3"], images: [], texts: [], groups: ["g2"], entered: "g1" })
    })
    test("a selection in two Frames: each one's own level", () => {
        const q = [rect("q1", 620, 140, 20, 20, 0, undefined, "vf2"), rect("q2", 660, 140, 20, 20, 1, undefined, "vf2")]
        expect(frameLevelPick(src([...PATHS, ...q]), ids({ paths: ["p2", "q1"] }))).toEqual({ paths: ["p2", "p3", "q1", "q2"], images: [], texts: [], groups: ["g2"], entered: "g1" })
    })
    test("inside a locked group: nothing to pick", () => {
        expect(frameLevelPick(src(), ids({ paths: ["p4"] }))).toEqual({ paths: [], images: [], texts: [], groups: [], entered: "l1" })
    })
    test("a text with no measured box is not drawn, so it stays out", () => {
        expect(frameLevelPick(src(PATHS, () => undefined), ids({ paths: ["p1"] }))?.texts).toEqual([])
    })
    test("nothing selected in a Frame: no level (the board's Select All)", () => {
        expect(frameLevelPick(src([...PATHS, { ...rect("loose", 700, 500, 20, 20, 0), frameId: undefined }]), ids({ paths: ["loose"] }))).toBe(null)
        expect(frameLevelPick(src(), ids({}))).toBe(null)
    })
})

// On the board

function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

interface Host { graph: Graph; cursor: () => number; bridge: GraphCommandBridge | null }
function RoundTrip({ initial, host, store }: { initial: Graph; host: { current: Host }; store: PlaybackStore }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.current.graph = graph
    host.current.cursor = () => actionLog.getCursor()
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            onBridgeReady={b => { host.current.bridge = b }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            playbackStore={store}
        />
    )
}

function mount(): { current: Host } {
    const host: { current: Host } = { current: { graph: { nodes: [], connections: [] }, cursor: () => 0, bridge: null } }
    magerie.setWindowSize(1100, 900)
    const annotations = { strokes: [], paths: PATHS, groups: [G, G2, L, H], images: [I1], texts: [T1] }
    mountTestHarness(<RoundTrip initial={{ nodes: [frame("vf1", 100, 400), frame("vf2", 600, 200)], connections: [], annotations }} host={host} store={texturedStore()} />)
    flushAll()
    return host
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

function selectAllKey() {
    const receipt = magerie.injectKey("a", "KeyA", { modifiers: CMD })
    flushAll()
    return receipt
}

/** The members an arrow press moves: the selection. */
function nudged(host: { current: Host }): string[] {
    const left = () => {
        const a = host.current.graph.annotations!
        const out: Record<string, number> = {}
        for (const p of a.paths ?? []) out[p.id] = Math.min(...p.anchors.map(q => q.x))
        for (const e of a.images ?? []) out[e.id] = e.x
        for (const t of a.texts ?? []) out[t.id] = t.x
        return out
    }
    const before = left()
    magerie.injectKey("ArrowRight", "ArrowRight")
    flushAll()
    const after = left()
    return Object.keys(after).filter(id => after[id] !== before[id]).sort()
}

describe("frame select all: Cmd+A on the board", () => {
    test("beside a top-level shape: the Frame's top level, shown selected, with no undo entry", () => {
        const host = mount()
        clickAt(160, 170)
        expect(pickedBox("p1")).toEqual([130, 140, 60, 60])
        const before = host.current.cursor()

        expect(selectAllKey()?.to).toBe("shortcut")
        expect(host.current.cursor()).toBe(before)
        expectElement("frame-image-bounds-i1").toBeVisible()
        expectElement("text-object-bounds-t1").toBeVisible()
        expect(host.current.bridge!.getSelectedNodeIds()).toEqual([])
        // G moves its whole subtree; the locked L and the hidden H stay.
        expect(nudged(host)).toEqual(["i1", "p1", "p2", "p3", "p6", "t1"])
    })

    test("inside a group: its children", () => {
        const host = mount()
        clickAt(250, 160, CMD)
        expect(pickedBox("p2")).toEqual([230, 140, 40, 40])

        selectAllKey()
        expect(nudged(host)).toEqual(["p2", "p3", "p6"])
    })

    test("the Edit menu's Select All picks the same level", () => {
        const host = mount()
        clickAt(160, 170)
        expect(pickedBox("p1")).toEqual([130, 140, 60, 60])

        host.current.bridge!.selectAll()
        flushAll()
        expect(host.current.bridge!.getSelectedNodeIds()).toEqual([])
        expect(nudged(host)).toEqual(["i1", "p1", "p2", "p3", "p6", "t1"])
    })

    test("nothing in a Frame selected: every node, as before", () => {
        const host = mount()
        selectAllKey()
        expect(host.current.bridge!.getSelectedNodeIds().sort()).toEqual(["vf1", "vf2"])
    })

    test("a text member being edited keeps Cmd+A for its text", () => {
        const host = mount()
        const r = getElement("text-object-t1").getScreenRect()
        const c = { x: r.x + Math.max(4, r.width / 2), y: r.y + Math.max(4, r.height / 2) }
        clickAt(c.x, c.y)
        clickAt(c.x, c.y)
        advanceFrames(1)
        expect(elementExists("text-edit-input")).toBe(true)

        expect(selectAllKey()?.testId).toBe("text-edit-input")
        expect(host.current.bridge!.getSelectedNodeIds()).toEqual([])
        expect(elementExists("vector-path-selection-p1")).toBe(false)
    })
})
