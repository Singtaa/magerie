// The path box (docs/frame-path-box-design.md, phase 2): a selected path in a
// Frame shows a box, like an image. At base a turn adds to its rest rotation
// and a scale bakes into its anchors in its own turned axes. Its points open
// on Enter or a double-click and close on Enter, Shift+Enter or Escape, or
// when the selection moves on.

import React, { useRef, useState } from "react"
import { describe, test, expect, mountTestHarness, flushAll, pointerSequence, elementExists, getElement, getText, pressKey, primaryModifier } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { TooltipProvider } from "../src/tooltip"
import { pathRestAffine, affineApply, trsAffine, bakePathAffine } from "../src/pipeline-core"
import { useGraphActions, applyGraphAction, pathBoxSeed, pathBoxAffine, overridePivotsFollow } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { VectorFrameParams } from "../src/node-types"
import type { Graph, GraphNode, VectorAnchor, VectorPath } from "../src/graph-model"
import type { DesignTool } from "../src/components"

const DEG30 = Math.PI / 6
const SHIFT = magerie.Modifier.Shift
const CMD = primaryModifier()

const corner = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const rect = (x0: number, y0: number, x1: number, y1: number) => [corner(x0, y0), corner(x1, y0), corner(x1, y1), corner(x0, y1)]
function turn(p: { x: number; y: number }, c: { x: number; y: number }, angle: number) {
    const cos = Math.cos(angle), sin = Math.sin(angle)
    return { x: c.x + cos * (p.x - c.x) - sin * (p.y - c.y), y: c.y + sin * (p.x - c.x) + cos * (p.y - c.y) }
}
function drawn(p: { rotation?: number; anchors: readonly VectorAnchor[] }) {
    const m = pathRestAffine(p)
    return p.anchors.map(a => affineApply(m, a.x, a.y))
}
function expectNear(a: { x: number; y: number }, b: { x: number; y: number }, tol = 1e-9) {
    if (!(Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol)) throw new Error(`(${a.x}, ${a.y}) is not near (${b.x}, ${b.y})`)
}

const FRAME: GraphNode = {
    id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
    inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
    params: { width: 400, height: 300, clipContents: false },
}
// World 200..280 x 180..220, centre (240, 200); Frame-local 100..180 x 80..120.
const BAR: VectorPath = {
    id: "p1", anchors: rect(200, 180, 280, 220), closed: true, rotation: DEG30,
    style: { fill: "#ff8800", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
}
const FLAT: VectorPath = { ...BAR, rotation: undefined }
const C = { x: 240, y: 200 }
/** The bar's own x axis, where it draws. */
const AXIS = { x: Math.cos(DEG30), y: Math.sin(DEG30) }

describe("path box: the seed and the bake", () => {
    test("the seed draws the box where the path draws, a bulging curve included", () => {
        // A handle bulges the box past the anchors, so the box's centre is
        // not the centre the turn is about.
        const bulge: VectorPath = { ...BAR, anchors: [corner(200, 180), { ...corner(280, 180), outDx: 0, outDy: 30 }, corner(280, 220), corner(200, 220)] }
        const seed = pathBoxSeed(bulge)!
        expect(seed.rect).toEqual({ minX: 200, minY: 180, maxX: 280, maxY: 220 })
        const m = trsAffine(seed.transformation)
        const want = drawn(bulge)
        bulge.anchors.forEach((a, i) => expectNear(affineApply(m, a.x, a.y), want[i]))
    })

    test("a rectangle widened by its right edge gets exact anchors", () => {
        const seed = pathBoxSeed(FLAT)!
        // 1.5 wide about the left edge.
        const next = { ...seed.transformation, pivot: { x: 200, y: 200 }, translate: { x: 0, y: 0 }, scale: { x: 1.5, y: 1 } }
        const r = bakePathAffine(FLAT, pathBoxAffine(seed.transformation, next))
        expect(r.rotation).toBe(undefined)
        r.anchors.forEach((a, i) => expectNear(a, rect(200, 180, 320, 220)[i]))
    })

    test("a 30 degree rectangle widened by its edge grows along its own side", () => {
        const seed = pathBoxSeed(BAR)!
        // About the left edge's middle (stored), which holds where it draws.
        const left = turn({ x: 200, y: 200 }, C, DEG30)
        const next = { pivot: { x: 200, y: 200 }, translate: { x: left.x - 200, y: left.y - 200 }, scale: { x: 1.25, y: 1 }, rotation: DEG30 }
        const r = bakePathAffine(BAR, pathBoxAffine(seed.transformation, next))
        expect(Math.abs(r.rotation! - DEG30) < 1e-12).toBe(true)
        // The left corners stay where they drew; the right ones move 20 out
        // along the bar's own x axis.
        const was = BAR.anchors.map(a => turn(a, C, DEG30))
        const now = drawn({ rotation: r.rotation, anchors: r.anchors })
        expectNear(now[0], was[0], 1e-9)
        expectNear(now[3], was[3], 1e-9)
        expectNear(now[1], { x: was[1].x + 20 * AXIS.x, y: was[1].y + 20 * AXIS.y }, 1e-9)
        expectNear(now[2], { x: was[2].x + 20 * AXIS.x, y: was[2].y + 20 * AXIS.y }, 1e-9)
        // Stored, it is still a straight rectangle: 100 by 40.
        expect(Math.abs(r.anchors[1].x - r.anchors[0].x - 100) < 1e-9).toBe(true)
        expect(Math.abs(r.anchors[1].y - r.anchors[0].y) < 1e-9).toBe(true)
    })

    test("a turn adds to the rotation and leaves the anchors", () => {
        const seed = pathBoxSeed(BAR)!
        const next = { ...seed.transformation, rotation: DEG30 + Math.PI / 12 }
        const r = bakePathAffine(BAR, pathBoxAffine(seed.transformation, next))
        expect(Math.abs(r.rotation! - (DEG30 + Math.PI / 12)) < 1e-12).toBe(true)
        r.anchors.forEach((a, i) => expectNear(a, BAR.anchors[i], 1e-9))
    })

    test("a flip past the opposite edge mirrors the anchors and keeps the rotation", () => {
        const seed = pathBoxSeed(FLAT)!
        const next = { ...seed.transformation, pivot: { x: 200, y: 200 }, translate: { x: 0, y: 0 }, scale: { x: -1, y: 1 } }
        const r = bakePathAffine(FLAT, pathBoxAffine(seed.transformation, next))
        expect(r.rotation).toBe(undefined)
        r.anchors.forEach((a, i) => expectNear(a, rect(200, 180, 120, 220)[i]))
    })
})

describe("path box: other states' pivots follow the box", () => {
    const o1 = { pivot: { x: 140, y: 100 }, translate: { x: 50, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0.5 }
    const STATES: VectorFrameParams = {
        width: 400, height: 300,
        states: [
            { id: "s0", holdSec: 0.5, overrides: {} },
            { id: "s1", holdSec: 0.5, overrides: { p1: { transform: o1, opacity: 0.5 }, other: { transform: o1 } } },
        ],
    } as unknown as VectorFrameParams
    // 1.25 wide about world x = 200.
    const M = [1.25, 0, 0, 1, -50, 0] as const

    test("each state's pivot maps through the box; translate, scale, rotation and opacity stay", () => {
        const next = overridePivotsFollow(STATES, "p1", M as never, { x: 100, y: 100 })
        const o = next.states![1].overrides.p1
        // World (240, 200) goes to (250, 200): Frame-local (150, 100).
        expect(o.transform!.pivot).toEqual({ x: 150, y: 100 })
        expect(o.transform!.translate).toEqual(o1.translate)
        expect(o.transform!.scale).toEqual(o1.scale)
        expect(o.transform!.rotation).toBe(o1.rotation)
        expect(o.opacity).toBe(0.5)
        // Another element's override is not this one's.
        expect(next.states![1].overrides.other.transform!.pivot).toEqual(o1.pivot)
    })

    test("a Keyframes track's pivot maps too", () => {
        const kf = { width: 400, height: 300, animationMode: "keyframes", keyframes: { fps: 10, duration: 1, playhead: 0, tracks: { p1: { pivot: { x: 140, y: 100 } } } } } as unknown as VectorFrameParams
        expect(overridePivotsFollow(kf, "p1", M as never, { x: 100, y: 100 }).keyframes!.tracks.p1.pivot).toEqual({ x: 150, y: 100 })
    })

    test("nothing to follow gives the same params", () => {
        expect(overridePivotsFollow(STATES, "nobody", M as never, { x: 100, y: 100 })).toBe(STATES)
    })
})

describe("path box: updateVectorPath carries the rotation", () => {
    const G: Graph = { nodes: [FRAME], connections: [], annotations: { strokes: [], paths: [BAR] } }
    test("a number sets it, null clears it, absent keeps it", () => {
        const set = applyGraphAction(G, { type: "updateVectorPath", pathId: "p1", anchors: BAR.anchors, rotation: 0.25 })
        expect(set.annotations!.paths![0].rotation).toBe(0.25)
        const cleared = applyGraphAction(G, { type: "updateVectorPath", pathId: "p1", anchors: BAR.anchors, rotation: null })
        expect("rotation" in cleared.annotations!.paths![0]).toBe(false)
        const kept = applyGraphAction(G, { type: "updateVectorPath", pathId: "p1", anchors: BAR.anchors })
        expect(kept.annotations!.paths![0].rotation).toBe(DEG30)
    })
})

interface Host { graph: Graph; undo: () => void; setTool: (t: DesignTool) => void }
function mount(frameParams: Record<string, unknown> = {}, paths: VectorPath[] = [BAR], log: NodeGraphAction[] = [], firstTool: DesignTool = "pointer"): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    function Board() {
        const { graph, handleAction, actionLog, undo } = useGraphActions({ nodes: [{ ...FRAME, params: { ...FRAME.params, snap: { shapes: false, frame: false, pixels: false }, ...frameParams } }], connections: [], annotations: { strokes: [], paths } })
        const [tool, setTool] = useState<DesignTool>(firstTool)
        const ref = useRef(host)
        ref.current.current = { graph, undo, setTool }
        return (
            <TooltipProvider>
                <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }} activeDesignTool={tool} initialViewport={{ x: 0, y: 0, scale: 1 }} />
            </TooltipProvider>
        )
    }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<Board />)
    flushAll()
    hideFrameContents()
    return host
}
const tap = (x: number, y: number) => pointerSequence([{ type: "down", x, y }, { type: "up", x, y }])
const centreOf = (testId: string) => {
    const r = getElement(testId)!.getScreenRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}
const stored = (host: { current: Host | null }, id = "p1") => host.current!.graph.annotations!.paths!.find(p => p.id === id)!
const boxShown = () => elementExists("lasso-transform-handle-corner-br")
const pointsShown = () => elementExists("vector-anchor-0")

describe("path box: the box at base", () => {
    test("a click on a path in a Frame shows its box, not its points; no pivot dot, as nothing stores one", () => {
        mount()
        tap(240, 200)
        expect(boxShown()).toBe(true)
        expect(pointsShown()).toBe(false)
        expect(elementExists("lasso-transform-hit-pivot")).toBe(false)
    })

    test("a drag from the middle of the box moves the path", () => {
        const host = mount({}, [FLAT])
        tap(240, 200)
        pointerSequence([{ type: "down", x: 240, y: 200 }, { type: "move", x: 250, y: 200 }, { type: "move", x: 270, y: 210 }, { type: "up", x: 270, y: 210 }])
        stored(host).anchors.forEach((a, i) => expectNear(a, { x: FLAT.anchors[i].x + 30, y: FLAT.anchors[i].y + 10 }, 1e-9))
    })

    test("a 30 degree bar widened by its right edge grows along its own side, in one entry", () => {
        const log: NodeGraphAction[] = []
        const host = mount({}, [BAR], log)
        tap(240, 200)
        const h = centreOf("lasso-transform-handle-edge-right")
        const was = BAR.anchors.map(a => turn(a, C, DEG30))
        expectNear(h, { x: (was[1].x + was[2].x) / 2, y: (was[1].y + was[2].y) / 2 }, 1)
        const before = log.length
        pointerSequence([
            { type: "down", x: h.x, y: h.y },
            { type: "move", x: h.x + 10 * AXIS.x, y: h.y + 10 * AXIS.y },
            { type: "move", x: h.x + 20 * AXIS.x, y: h.y + 20 * AXIS.y },
            { type: "up", x: h.x + 20 * AXIS.x, y: h.y + 20 * AXIS.y },
        ])
        const p = stored(host)
        expect(Math.abs(p.rotation! - DEG30) < 1e-9).toBe(true)
        const now = drawn(p)
        expectNear(now[0], was[0], 1e-3)
        expectNear(now[3], was[3], 1e-3)
        expectNear(now[1], { x: was[1].x + 20 * AXIS.x, y: was[1].y + 20 * AXIS.y }, 1e-3)
        expectNear(now[2], { x: was[2].x + 20 * AXIS.x, y: was[2].y + 20 * AXIS.y }, 1e-3)
        expect(log.slice(before).filter(a => a.type === "updateVectorPath")).toHaveLength(1)
        // The box after it is the new one, still turned.
        const h2 = centreOf("lasso-transform-handle-edge-right")
        expectNear(h2, { x: h.x + 20 * AXIS.x, y: h.y + 20 * AXIS.y }, 1)
        host.current!.undo(); flushAll()
        stored(host).anchors.forEach((a, i) => expectNear(a, BAR.anchors[i], 1e-9))
    })

    test("the rotate handle turns the path and keeps its box", () => {
        const host = mount({}, [FLAT])
        tap(240, 200)
        const r = centreOf("lasso-transform-hit-rotate")
        // Round the centre (240, 200) a quarter turn: from above to the right.
        const rad = C.y - r.y
        pointerSequence([
            { type: "down", x: r.x, y: r.y },
            { type: "move", x: C.x + rad * Math.SQRT1_2, y: C.y - rad * Math.SQRT1_2 },
            { type: "move", x: C.x + rad, y: C.y },
            { type: "up", x: C.x + rad, y: C.y },
        ])
        const p = stored(host)
        expect(Math.abs(p.rotation! - Math.PI / 2) < 0.02).toBe(true)
        p.anchors.forEach((a, i) => expectNear(a, FLAT.anchors[i], 1e-6))
        // The box turned with it: its right edge's handle sits below the centre.
        expectNear(centreOf("lasso-transform-handle-edge-right"), { x: 240, y: 240 }, 2)
    })

    test("in States at base, a resize moves the other state's pivot with the box, in the same entry", () => {
        const o1 = { pivot: { x: 140, y: 100 }, translate: { x: 50, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0.5 }
        const host = mount({
            states: [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: { p1: { transform: o1 } } }],
            activeState: 0,
        }, [FLAT])
        tap(240, 200)
        const h = centreOf("lasso-transform-handle-edge-right")
        pointerSequence([
            { type: "down", x: h.x, y: h.y },
            { type: "move", x: h.x + 10, y: h.y },
            { type: "move", x: h.x + 20, y: h.y },
            { type: "up", x: h.x + 20, y: h.y },
        ])
        const params = () => host.current!.graph.nodes.find(n => n.id === "vf1")!.params as unknown as VectorFrameParams
        stored(host).anchors.forEach((a, i) => expectNear(a, rect(200, 180, 300, 220)[i], 1e-3))
        expectNear(params().states![1].overrides.p1.transform!.pivot, { x: 150, y: 100 }, 1e-3)
        expect(params().states![1].overrides.p1.transform!.translate).toEqual(o1.translate)
        host.current!.undo(); flushAll()
        stored(host).anchors.forEach((a, i) => expectNear(a, FLAT.anchors[i], 1e-9))
        expect(params().states![1].overrides.p1.transform!.pivot).toEqual(o1.pivot)
    })

    test("a path keyed only in its shape shows the box too; its points open on Enter", () => {
        const zero = corner(0, 0)
        mount({ animationMode: "keyframes", keyframes: { fps: 10, duration: 1, playhead: 0.5, tracks: { p1: { anchors: [{ t: 0, v: [zero, corner(0, -20), zero, zero] }] } } } }, [FLAT])
        tap(240, 205)
        expect(boxShown()).toBe(true)
        expect(pointsShown()).toBe(false)
        pressKey("Enter", "Enter")
        expect(pointsShown()).toBe(true)
        expect(boxShown()).toBe(false)
    })
})

// #722: the box writes only the channels it changed, plus any already keyed.
// A channel with no keys whose value the gesture left alone takes no key
// (no identity scale / rotation diamonds, no single-key Lottie tracks).
describe("path box: in Keyframes, the box keys only what it changes (#722)", () => {
    const kfParams = (playhead: number, tracks: Record<string, unknown> = {}) =>
        ({ animationMode: "keyframes", keyframes: { fps: 10, duration: 1, playhead, tracks } })
    const tracksOf = (host: { current: Host | null }) =>
        (host.current!.graph.nodes.find(n => n.id === "vf1")!.params as unknown as VectorFrameParams).keyframes!.tracks.p1
    /** A quarter turn on the rotate handle, round the bar's centre. */
    function quarterTurn() {
        const r = centreOf("lasso-transform-hit-rotate")
        const rad = C.y - r.y
        pointerSequence([
            { type: "down", x: r.x, y: r.y },
            { type: "move", x: C.x + rad * Math.SQRT1_2, y: C.y - rad * Math.SQRT1_2 },
            { type: "move", x: C.x + rad, y: C.y },
            { type: "up", x: C.x + rad, y: C.y },
        ])
    }

    test("at 0, a turn on a member keyed in translate keys rotation only", () => {
        const translate = [{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 40, y: 0 } }]
        const host = mount(kfParams(0, { p1: { translate } }), [FLAT])
        tap(240, 200)
        expect(boxShown()).toBe(true)
        quarterTurn()
        const tr = tracksOf(host)
        expect(tr.rotation).toHaveLength(1)
        expect(Math.abs(tr.rotation![0].v - Math.PI / 2) < 0.02).toBe(true)
        expect(tr.scale).toBe(undefined)
        expect(tr.translate).toEqual(translate)
    })

    test("past 0, a turn on an unkeyed member keys rotation only: no identity translate or scale pairs", () => {
        const host = mount(kfParams(0.5), [FLAT])
        tap(240, 200)
        expect(boxShown()).toBe(true)
        quarterTurn()
        const tr = tracksOf(host)
        expect(tr.rotation!.map(k => k.t)).toEqual([0, 0.5])
        expect(tr.rotation![0].v).toBe(0)
        expect(Math.abs(tr.rotation![1].v - Math.PI / 2) < 0.02).toBe(true)
        expect(tr.translate).toBe(undefined)
        expect(tr.scale).toBe(undefined)
    })

    test("past 0, a drag inside the box on an unkeyed member keys translate only", () => {
        const host = mount(kfParams(0.5), [FLAT])
        tap(240, 200)
        expect(boxShown()).toBe(true)
        // A guard, not a #722 pin: a drag inside the box is the body drag
        // (translateKeyAt), which already keyed translate alone. Off the
        // centre: in Keyframes the box has a pivot dot there.
        expect(magerie.hitTestPath(215, 195).includes("lasso-transform-hit-pivot")).toBe(false)
        pointerSequence([{ type: "down", x: 215, y: 195 }, { type: "move", x: 225, y: 195 }, { type: "move", x: 245, y: 205 }, { type: "up", x: 245, y: 205 }])
        const tr = tracksOf(host)
        expect(tr.translate!.map(k => k.t)).toEqual([0, 0.5])
        expectNear(tr.translate![1].v, { x: 30, y: 10 }, 1e-6)
        expect(tr.scale).toBe(undefined)
        expect(tr.rotation).toBe(undefined)
        // The base path never moved: the move is the key.
        stored(host).anchors.forEach((a, i) => expectNear(a, FLAT.anchors[i], 1e-9))
    })
})

// Drawn with the tool, then picked with the pointer on its outline (a new
// shape has a stroke and no fill).
function drawThenPick(tool: DesignTool, from: { x: number; y: number }, to: { x: number; y: number }, pick: { x: number; y: number }) {
    const host = mount({}, [], [], tool)
    pointerSequence([{ type: "down", ...from }, { type: "move", x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, { type: "move", ...to }, { type: "up", ...to }])
    const drawnPath = host.current!.graph.annotations!.paths!
    expect(drawnPath).toHaveLength(1)
    expect(drawnPath[0].frameId).toBe("vf1")
    host.current!.setTool("pointer"); flushAll()
    // Back on the pointer, the tab is there to press (mount's could not).
    hideFrameContents()
    tap(pick.x, pick.y)
    return { host, id: drawnPath[0].id }
}
function anchorSpan(p: VectorPath) {
    const xs = p.anchors.map(a => a.x), ys = p.anchors.map(a => a.y)
    return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }
}

describe("path box: shapes drawn with O and R", () => {
    test("a circle from O shows the box, a Shift corner drag keeps it a circle, and Enter opens its points", () => {
        // 200..280 x 150..230: centre (240, 190), radius 40; its top at (240, 150).
        const { host, id } = drawThenPick("ellipse", { x: 200, y: 150 }, { x: 280, y: 230 }, { x: 240, y: 150 })
        expect(boxShown()).toBe(true)
        expect(pointsShown()).toBe(false)
        const was = anchorSpan(stored(host, id))
        expect(Math.abs(was.w - 80) < 1e-6 && Math.abs(was.h - 80) < 1e-6).toBe(true)
        const h = centreOf("lasso-transform-handle-corner-br")
        expectNear(h, { x: 280, y: 230 }, 1)
        // Mostly sideways: unconstrained, this would be a wide ellipse.
        pointerSequence([
            { type: "down", x: h.x, y: h.y },
            { type: "move", x: h.x + 20, y: h.y + 4, modifiers: SHIFT },
            { type: "move", x: h.x + 40, y: h.y + 8, modifiers: SHIFT },
            { type: "up", x: h.x + 40, y: h.y + 8, modifiers: SHIFT },
        ])
        const now = anchorSpan(stored(host, id))
        expect(now.w).toBeGreaterThan(100)
        expect(Math.abs(now.w - now.h) < 1e-6).toBe(true)
        // Still a box, not points, after the resize.
        expect(boxShown()).toBe(true)
        pressKey("Enter", "Enter")
        expect(pointsShown()).toBe(true)
        expect(boxShown()).toBe(false)
    })

    test("without Shift the same corner drag stretches it: the Shift is what kept it round", () => {
        const { host, id } = drawThenPick("ellipse", { x: 200, y: 150 }, { x: 280, y: 230 }, { x: 240, y: 150 })
        const h = centreOf("lasso-transform-handle-corner-br")
        pointerSequence([
            { type: "down", x: h.x, y: h.y },
            { type: "move", x: h.x + 20, y: h.y + 4 },
            { type: "move", x: h.x + 40, y: h.y + 8 },
            { type: "up", x: h.x + 40, y: h.y + 8 },
        ])
        const now = anchorSpan(stored(host, id))
        expect(Math.abs(now.w - 120) < 1e-3).toBe(true)
        expect(Math.abs(now.h - 88) < 1e-3).toBe(true)
    })

    test("a rectangle from R: its box; a drag from inside moves it; a double-click inside opens its points", () => {
        // 160..300 x 140..200; its top edge at y 140. No fill: inside it
        // there is only the box, which takes the press as the shape.
        const { host, id } = drawThenPick("rect", { x: 160, y: 140 }, { x: 300, y: 200 }, { x: 230, y: 140 })
        expect(boxShown()).toBe(true)
        expect(pointsShown()).toBe(false)
        const was = stored(host, id).anchors
        // Straight after the pick: a drag is a move, never the second tap.
        pointerSequence([{ type: "down", x: 230, y: 170 }, { type: "move", x: 240, y: 175 }, { type: "move", x: 250, y: 180 }, { type: "up", x: 250, y: 180 }])
        stored(host, id).anchors.forEach((a, i) => expectNear(a, { x: was[i].x + 20, y: was[i].y + 10 }, 1e-6))
        expect(pointsShown()).toBe(false)
        expect(boxShown()).toBe(true)
        tap(250, 180)
        tap(250, 180)
        expect(pointsShown()).toBe(true)
        expect(boxShown()).toBe(false)
    })
})

describe("path box: points mode in and out", () => {
    test("Enter opens the points and Enter closes them back to the box", () => {
        mount()
        tap(240, 200)
        pressKey("Enter", "Enter")
        expect(pointsShown()).toBe(true)
        expect(boxShown()).toBe(false)
        pressKey("Enter", "Enter")
        expect(pointsShown()).toBe(false)
        expect(boxShown()).toBe(true)
    })

    test("a double-click opens the points", () => {
        mount()
        // At its centre: a box at base has no pivot dot there to take it.
        tap(240, 200)
        tap(240, 200)
        expect(pointsShown()).toBe(true)
    })

    test("Shift+Enter closes the points and keeps the path selected", () => {
        mount()
        tap(240, 200)
        pressKey("Enter", "Enter")
        pressKey("Enter", "Enter", SHIFT)
        expect(pointsShown()).toBe(false)
        expect(boxShown()).toBe(true)
    })

    test("Escape closes the points first; the next Escape clears the selection", () => {
        mount()
        tap(240, 200)
        pressKey("Enter", "Enter")
        pressKey("Escape", "Escape")
        expect(pointsShown()).toBe(false)
        expect(boxShown()).toBe(true)
        pressKey("Escape", "Escape")
        expect(boxShown()).toBe(false)
    })

    test("a click off the path closes the points, and selecting it again shows the box", () => {
        mount()
        tap(240, 200)
        pressKey("Enter", "Enter")
        tap(450, 350)
        expect(pointsShown()).toBe(false)
        tap(240, 200)
        expect(boxShown()).toBe(true)
        expect(pointsShown()).toBe(false)
    })

    test("selecting another path closes the points", () => {
        const other: VectorPath = { ...FLAT, id: "p2", anchors: rect(300, 250, 340, 270) }
        mount({}, [BAR, other])
        tap(240, 200)
        pressKey("Enter", "Enter")
        tap(320, 260)
        expect(pointsShown()).toBe(false)
        expect(boxShown()).toBe(true)
    })

    test("Enter opens no points with two paths selected", () => {
        const other: VectorPath = { ...FLAT, id: "p2", anchors: rect(300, 250, 340, 270) }
        mount({}, [BAR, other])
        tap(240, 200)
        pointerSequence([{ type: "down", x: 320, y: 260, modifiers: SHIFT }, { type: "up", x: 320, y: 260, modifiers: SHIFT }])
        // Liveness: both are selected.
        expect(elementExists("vector-path-selection-p1") && elementExists("vector-path-selection-p2")).toBe(true)
        pressKey("Enter", "Enter")
        expect(pointsShown()).toBe(false)
    })

    test("Cmd+Enter is the bake now, so it opens no points", () => {
        mount()
        tap(240, 200)
        pressKey("Enter", "Enter", CMD)
        expect(pointsShown()).toBe(false)
        expect(boxShown()).toBe(true)
    })
})

describe("path box: the inspector's read-out", () => {
    test("the box counts the path's points: 4 pts, closed", () => {
        mount()
        tap(240, 200)
        expect(boxShown()).toBe(true)
        expect(getText("frame-inspector-info")).toBe("4 pts · closed")
    })

    test("held out: an open line's box reads 2 pts, open", () => {
        const line: VectorPath = { ...FLAT, anchors: [corner(200, 200), corner(280, 200)], closed: false, style: { fill: "none", stroke: "#000000", strokeWidth: 6 } }
        mount({}, [line])
        tap(240, 200)
        expect(boxShown()).toBe(true)
        expect(getText("frame-inspector-info")).toBe("2 pts · open")
    })

    test("held out: with the points open it reads the same", () => {
        mount()
        tap(240, 200)
        pressKey("Enter", "Enter")
        expect(pointsShown()).toBe(true)
        expect(getText("frame-inspector-info")).toBe("4 pts · closed")
    })
})
