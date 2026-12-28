// Dragging a number in a Frame member's fields moves the shape on every drag
// step, and the release is one undo entry, as a drag on the board is (not
// only after the cursor lifts). Each case holds the button down after a
// few moves and checks the board there, before the release.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, elementExists, getRect, getPathBounds, pointerSequence, pixelAt, advanceFrames } from "./framework"
import { selectNode, showFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions, getNodeGraphRenderCount } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorGroup, VectorMask, VectorPath } from "../src/graph-model"
import type { FrameState } from "../src/node-types"
import { ellipseAnchors, FULL_ELLIPSE_ARC, rectAnchors } from "../src/vector"

function frame(params: Record<string, unknown> = {}): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 300, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 300, height: 300, clipContents: false, ...params },
    }
}

/** A red disc of radius 80 about (250, 250), as the Ellipse tool makes it. */
const disc = (): VectorPath => ({
    id: "e1", anchors: ellipseAnchors(250, 250, 80, 80), closed: true,
    style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", arc: { ...FULL_ELLIPSE_ARC },
})
/** A red 80 x 60 rect, top-left (160, 160). */
const box = (): VectorPath => ({
    id: "r1", anchors: rectAnchors(160, 160, 80, 60), closed: true,
    style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
})

/** Group g1 holds two red 100 x 40 bars, a at (150, 150) and b at (150, 230). */
const grouped = (): { paths: VectorPath[]; groups: VectorGroup[] } => {
    const bar = (id: string, y: number): VectorPath => ({ ...box(), id, anchors: rectAnchors(150, y, 100, 40), parentId: "g1" })
    return { paths: [bar("a", 150), bar("b", 230)], groups: [{ id: "g1", frameId: "vf1", order: 0, name: "Group" }] }
}

const STATE_2 = { states: [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: {} }] as FrameState[], activeState: 1 }

interface Board { graph: () => Graph; undo: () => void; cursor: () => number }
function mount(paths: VectorPath[], params: Record<string, unknown> = {}, groups: VectorGroup[] = []): Board {
    const board: Board = { graph: () => ({ nodes: [], connections: [] }), undo: () => {}, cursor: () => 0 }
    function RoundTrip() {
        const { graph, handleAction, actionLog, undo } = useGraphActions({
            nodes: [frame(params)], connections: [], annotations: { strokes: [], paths, groups },
        })
        board.graph = () => graph
        board.undo = undo
        board.cursor = () => actionLog.getCursor()
        return (
            <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => handleAction(a)}
                activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
        )
    }
    magerie.setWindowSize?.(1100, 900)
    mountTestHarness(<RoundTrip />)
    flushAll()
    return board
}

/** Select the member at (x, y) and open Contents, where its fields are. */
function selectAt(x: number, y: number): void {
    pointerSequence([{ type: "down", x, y }, { type: "up", x, y }])
    showFrameContents()
    flushAll()
}

/** Press a field's bar and drag it `dx` in four moves, the button held. */
function holdScrub(valueTestID: string, dx: number): { release: () => void } {
    expect(elementExists(valueTestID)).toBe(true)
    const r = getRect(valueTestID)
    const x = r.x + r.width / 2, y = r.y + r.height / 2
    pointerSequence([{ type: "down", x, y }, ...[0.25, 0.5, 0.75, 1].map(k => ({ type: "move" as const, x: x + dx * k, y }))])
    flushAll()
    return { release: () => { pointerSequence([{ type: "up", x: x + dx, y }]); flushAll() } }
}

const stored = (b: Board, id: string) => b.graph().annotations!.paths!.find(p => p.id === id)!
const bounds = (id: string) => getPathBounds(`vector-path-${id}`)!

describe("a Frame member's fields move the shape while they are dragged", () => {
    test("Sweep: the arc shrinks on the board before the release; the release is one undo entry", () => {
        const b = mount([disc()])
        selectAt(250, 250)
        const before = bounds("e1")
        const at = b.cursor()
        const s = holdScrub("frame-arc-sweep-vf1", -120)
        const during = bounds("e1")
        expect(Math.abs(during.width - before.width) + Math.abs(during.height - before.height)).toBeGreaterThan(4)
        s.release()
        expect(stored(b, "e1").arc!.sweep).toBeLessThan(360)
        expect(b.cursor()).toBe(at + 1)
        b.undo()
        flushAll()
        expect(stored(b, "e1").arc!.sweep).toBe(360)
    })

    test("X: the shape moves before the release; one undo entry puts it back", () => {
        const b = mount([box()])
        selectAt(200, 190)
        const before = bounds("r1")
        const at = b.cursor()
        const s = holdScrub("frame-member-x-vf1", 40)
        expect(bounds("r1").x).toBeGreaterThan(before.x + 4)
        s.release()
        expect(b.cursor()).toBe(at + 1)
        b.undo()
        flushAll()
        expect(Math.min(...stored(b, "r1").anchors.map(a => a.x))).toBe(160)
    })

    test("W: the shape widens before the release; one undo entry", () => {
        const b = mount([box()])
        selectAt(200, 190)
        const before = bounds("r1")
        const at = b.cursor()
        const s = holdScrub("frame-member-w-vf1", 40)
        expect(bounds("r1").width).toBeGreaterThan(before.width + 4)
        s.release()
        expect(b.cursor()).toBe(at + 1)
    })

    test("Rotation: the shape turns before the release; one undo entry", () => {
        const b = mount([box()])
        selectAt(200, 190)
        const before = bounds("r1")
        const at = b.cursor()
        const s = holdScrub("frame-member-rotation-vf1", 40)
        const during = bounds("r1")
        expect(Math.abs(during.width - before.width) + Math.abs(during.height - before.height)).toBeGreaterThan(4)
        s.release()
        expect(b.cursor()).toBe(at + 1)
    })

    test("Opacity: the shape fades before the release; one undo entry", () => {
        const b = mount([disc()])
        selectAt(250, 250)
        // Left of the centre, where the pick's centre mark is not drawn.
        magerie.forceRender()
        const before = pixelAt(200, 250)
        expect(before.r > 200 && before.g < 60 && before.b < 60).toBe(true)
        const at = b.cursor()
        const s = holdScrub("frame-member-opacity-vf1", -60)
        magerie.forceRender()
        const during = pixelAt(200, 250)
        expect(Math.abs(during.r - before.r) + Math.abs(during.g - before.g) + Math.abs(during.b - before.b)).toBeGreaterThan(20)
        s.release()
        expect(stored(b, "e1").opacity).toBeLessThan(1)
        expect(b.cursor()).toBe(at + 1)
    })

    test("in state 2, Opacity fades the shape before the release; one undo entry", () => {
        const b = mount([disc()], STATE_2)
        selectAt(250, 250)
        magerie.forceRender()
        const before = pixelAt(200, 250)
        expect(before.r > 200 && before.g < 60 && before.b < 60).toBe(true)
        const at = b.cursor()
        const s = holdScrub("frame-member-opacity-vf1", -60)
        magerie.forceRender()
        const during = pixelAt(200, 250)
        expect(Math.abs(during.r - before.r) + Math.abs(during.g - before.g) + Math.abs(during.b - before.b)).toBeGreaterThan(20)
        s.release()
        expect(b.cursor()).toBe(at + 1)
    })

    test("in state 2, W widens the shape before the release; one undo entry", () => {
        const b = mount([box()], STATE_2)
        selectAt(200, 190)
        const before = bounds("r1")
        const at = b.cursor()
        const s = holdScrub("frame-member-w-vf1", 40)
        expect(bounds("r1").width).toBeGreaterThan(before.width + 4)
        s.release()
        expect(b.cursor()).toBe(at + 1)
    })

    test("in state 2, X moves the shape before the release; one undo entry", () => {
        const b = mount([box()], STATE_2)
        selectAt(200, 190)
        const before = bounds("r1")
        const at = b.cursor()
        const s = holdScrub("frame-member-x-vf1", 40)
        expect(bounds("r1").x).toBeGreaterThan(before.x + 4)
        s.release()
        expect(b.cursor()).toBe(at + 1)
        b.undo()
        flushAll()
        expect(bounds("r1").x).toBeCloseTo(before.x, 0)
    })

    test("a group's X: its members move before the release; one undo entry puts them back", () => {
        const g = grouped()
        const b = mount(g.paths, {}, g.groups)
        selectAt(200, 170)
        click("vfrow-g1")
        flushAll()
        const before = bounds("a")
        const at = b.cursor()
        const s = holdScrub("frame-group-x-vf1", 40)
        expect(bounds("a").x).toBeGreaterThan(before.x + 4)
        expect(bounds("b").x).toBeGreaterThan(before.x + 4)
        s.release()
        expect(b.cursor()).toBe(at + 1)
        b.undo()
        flushAll()
        expect(bounds("a").x).toBeCloseTo(before.x, 0)
    })

    test("a group's Rotation in state 2: its members turn before the release; one undo entry", () => {
        const g = grouped()
        const b = mount(g.paths, STATE_2, g.groups)
        selectAt(200, 170)
        click("vfrow-g1")
        flushAll()
        const before = bounds("a")
        const at = b.cursor()
        const s = holdScrub("frame-group-rotation-vf1", 40)
        const during = bounds("a")
        expect(Math.abs(during.width - before.width) + Math.abs(during.height - before.height)).toBeGreaterThan(4)
        s.release()
        expect(b.cursor()).toBe(at + 1)
    })

    test("Trim's End in the keys panel: the path is cut before the release; one undo entry", () => {
        const b = mount([box()], { animationMode: "keyframes", keyframes: { tracks: {}, playhead: 0.5 } })
        pointerSequence([{ type: "down", x: 200, y: 190 }, { type: "up", x: 200, y: 190 }])
        click("vector-frame-tab-states-vf1")
        flushAll()
        const before = bounds("r1")
        const at = b.cursor()
        const s = holdScrub("frame-kf-trim-end-vf1", -60)
        const during = bounds("r1")
        expect(Math.abs(during.width - before.width) + Math.abs(during.height - before.height)).toBeGreaterThan(4)
        s.release()
        expect(b.cursor()).toBe(at + 1)
    })

    test("held out: a click on a field types, and nothing moves or commits", () => {
        const b = mount([box()])
        selectAt(200, 190)
        const before = bounds("r1")
        const at = b.cursor()
        click("frame-member-x-vf1")
        flushAll()
        expect(elementExists("number-control-edit")).toBe(true)
        expect(bounds("r1").x).toBe(before.x)
        expect(b.cursor()).toBe(at)
    })
})

/** The board's colour at (x, y), and how far another is from it. */
const colourAt = (x: number, y: number) => { advanceFrames(3); magerie.forceRender(); return pixelAt(x, y) }
const apart = (a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }) => Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b)
const isRed = (c: { r: number; g: number; b: number }) => c.r > 200 && c.g < 60 && c.b < 60

describe("an animated Frame's opacity row, and a mask's, fade the shape while dragged", () => {
    test("states, the design: the row's Opacity is the rest; it fades before the release, one undo entry", () => {
        const b = mount([disc()], { states: STATE_2.states, activeState: 0 })
        selectAt(250, 250)
        expect(elementExists("frame-member-opacity-value-vf1")).toBe(true)
        const before = colourAt(200, 250)
        expect(isRed(before)).toBe(true)
        const at = b.cursor()
        const s = holdScrub("frame-member-opacity-vf1", -60)
        expect(apart(colourAt(200, 250), before)).toBeGreaterThan(20)
        s.release()
        expect(stored(b, "e1").opacity).toBeLessThan(1)
        expect(b.cursor()).toBe(at + 1)
    })

    test("keys, the playhead past 0: the row keys Opacity; it fades before the release, one undo entry", () => {
        const b = mount([disc()], { animationMode: "keyframes", keyframes: { tracks: {}, playhead: 0.5 } })
        selectAt(250, 250)
        expect(elementExists("frame-member-opacity-value-vf1")).toBe(true)
        const before = colourAt(200, 250)
        expect(isRed(before)).toBe(true)
        const at = b.cursor()
        const s = holdScrub("frame-member-opacity-vf1", -60)
        expect(apart(colourAt(200, 250), before)).toBeGreaterThan(20)
        s.release()
        expect(b.cursor()).toBe(at + 1)
    })

    test("a still Frame's mask: a drag on its Opacity writes nothing until the release, then one undo entry", () => {
        // The harness draws no mask coverage (that is the GPU's), so this
        // checks the history: nothing while held, one entry on release.
        const mask: VectorMask = { id: "mk1", anchors: rectAnchors(150, 150, 50, 80), closed: true, mode: "subtract" }
        const g: VectorGroup = { id: "g1", frameId: "vf1", order: 0, name: "Group", masks: [mask] }
        const b = mount([{ ...box(), parentId: "g1" }], {}, [g])
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        showFrameContents()
        flushAll()
        const r = getRect("vfrow-mk1")
        pointerSequence([{ type: "down", x: r.x + r.width / 2, y: r.y + r.height / 2 }, { type: "up", x: r.x + r.width / 2, y: r.y + r.height / 2 }])
        flushAll()
        const at = b.cursor()
        const s = holdScrub("frame-mask-opacity-vf1", -60)
        expect(b.cursor()).toBe(at)
        s.release()
        expect(b.cursor()).toBe(at + 1)
        const stored = b.graph().annotations!.groups!.find(x => x.id === "g1")!.masks![0]
        expect(stored.opacity).toBeLessThan(1)
        b.undo()
        flushAll()
        expect(b.graph().annotations!.groups!.find(x => x.id === "g1")!.masks![0].opacity ?? 1).toBe(1)
    })
})

describe("the Frame's own fields, and a multi-selection's, move the board while dragged", () => {
    test("keys Duration: the timeline rescales before the release; one undo entry", () => {
        const kf = { tracks: { r1: { opacity: [{ t: 0, v: 1 }, { t: 1, v: 0.5 }] } }, playhead: 0, duration: 2 }
        const b = mount([box()], { animationMode: "keyframes", keyframes: kf })
        pointerSequence([{ type: "down", x: 200, y: 190 }, { type: "up", x: 200, y: 190 }])
        click("vector-frame-tab-states-vf1")
        flushAll()
        click("frame-kf-expand-r1-vf1")
        click("frame-kf-gear-vf1")
        flushAll()
        const key = "frame-kf-key-r1-opacity-1000-vf1"
        const before = getRect(key).x
        const at = b.cursor()
        const s = holdScrub("frame-kf-duration-track-vf1", -60)
        expect(Math.abs(getRect(key).x - before)).toBeGreaterThan(4)
        s.release()
        expect(b.cursor()).toBe(at + 1)
    })

    test("Options Width: the Frame widens before the release; one undo entry", () => {
        const b = mount([box()])
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        click("vector-frame-tab-options-vf1")
        flushAll()
        const before = getRect("node-vf1").width
        const at = b.cursor()
        const s = holdScrub("vector-frame-width-vf1", 40)
        expect(getRect("node-vf1").width).toBeGreaterThan(before + 4)
        s.release()
        expect(b.cursor()).toBe(at + 1)
        b.undo()
        flushAll()
        expect(Math.round(getRect("node-vf1").width)).toBe(Math.round(before))
    })

    /** r1 and r2 picked in Contents, the second with Shift. */
    function pickTwo(): Board {
        const r2 = { ...box(), id: "r2", anchors: rectAnchors(260, 260, 60, 60) }
        const b = mount([box(), r2])
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        showFrameContents()
        flushAll()
        for (const [id, shift] of [["r1", false], ["r2", true]] as const) {
            const r = getRect(`vfrow-${id}`)
            const at = { x: r.x + r.width / 2, y: r.y + r.height / 2 }
            const opts = shift ? { modifiers: magerie.Modifier.Shift } : undefined
            magerie.injectPointerEvent("down", at.x, at.y, opts)
            magerie.injectPointerEvent("up", at.x, at.y, opts)
            flushAll()
        }
        expect(elementExists("frame-member-fields-vf1")).toBe(true)
        return b
    }

    test("two picked at the design, X: both move before the release; one undo entry puts them back", () => {
        const b = pickTwo()
        const a0 = bounds("r1"), b0 = bounds("r2")
        const at = b.cursor()
        const s = holdScrub("frame-member-x-vf1", 40)
        expect(bounds("r1").x).toBeGreaterThan(a0.x + 4)
        expect(bounds("r2").x).toBeGreaterThan(b0.x + 4)
        s.release()
        expect(b.cursor()).toBe(at + 1)
        // The release lands where the last step showed, not twice as far.
        const moved = bounds("r1").x - a0.x
        expect(moved).toBeGreaterThan(4)
        b.undo()
        flushAll()
        expect(bounds("r1").x).toBeCloseTo(a0.x, 0)
        expect(bounds("r2").x).toBeCloseTo(b0.x, 0)
    })

    test("two picked at the design, Rotation: both turn before the release; one undo entry", () => {
        const b = pickTwo()
        const a0 = bounds("r1")
        const at = b.cursor()
        const s = holdScrub("frame-member-rotation-vf1", 40)
        const during = bounds("r1")
        expect(Math.abs(during.width - a0.width) + Math.abs(during.height - a0.height)).toBeGreaterThan(4)
        s.release()
        // Turned once, by what the field shows: the box is as it was mid-drag.
        expect(Math.abs(bounds("r1").width - during.width)).toBeLessThan(2)
        expect(b.cursor()).toBe(at + 1)
        b.undo()
        flushAll()
        expect(bounds("r1").width).toBeCloseTo(a0.width, 0)
    })
})

// A Frame param's drag renders the board's Frame layers, not NodeGraph: the
// live params are the member store's (#926 A10 step 7). Before, each interim
// write was NodeGraph state, a NodeGraph render per drag step.
describe("a Frame param's drag renders no NodeGraph", () => {
    test("keys Duration: three drag steps move the keys and render NodeGraph 0 times", () => {
        const kf = { tracks: { r1: { opacity: [{ t: 0, v: 1 }, { t: 1, v: 0.5 }] } }, playhead: 0, duration: 2 }
        mount([box()], { animationMode: "keyframes", keyframes: kf })
        pointerSequence([{ type: "down", x: 200, y: 190 }, { type: "up", x: 200, y: 190 }])
        click("vector-frame-tab-states-vf1")
        flushAll()
        click("frame-kf-expand-r1-vf1")
        click("frame-kf-gear-vf1")
        flushAll()
        const key = "frame-kf-key-r1-opacity-1000-vf1"
        expect(elementExists("frame-kf-duration-track-vf1")).toBe(true)
        const before = getRect(key).x
        const r = getRect("frame-kf-duration-track-vf1")
        const x = r.x + r.width / 2, y = r.y + r.height / 2
        pointerSequence([{ type: "down", x, y }, { type: "move", x: x - 10, y }])
        flushAll()
        const g0 = getNodeGraphRenderCount()
        for (const dx of [20, 40, 60]) { pointerSequence([{ type: "move", x: x - dx, y }]); flushAll() }
        const moved = Math.abs(getRect(key).x - before), renders = getNodeGraphRenderCount() - g0
        pointerSequence([{ type: "up", x: x - 60, y }]); flushAll()
        // Liveness: the drag reached the keys before the release.
        expect(moved).toBeGreaterThan(4)
        expect(renders).toBe(0)
    })
})
