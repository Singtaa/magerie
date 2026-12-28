// Frame multi-point select (docs/frame-multi-point-design.md): with a path's
// points open, Shift+click adds a point or takes it out, Alt+drag on the
// Frame's empty area boxes points (Shift+Alt adds), Cmd+A takes them all, and
// a drag of any selected point moves them all, the dragged one snapped. The
// arrows and Delete act on every selected point, each one undo entry. The
// board's own round trip, as frame-points.test.tsx; one point's edits are
// there.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, getRect, pressKey, pointerSequence, primaryModifier } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorAnchor } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"
import { arcAnchors, fitEllipseFrame, morphAnchors } from "../src/vector"
import { TooltipProvider } from "../src/tooltip"

function frame(params: Record<string, unknown> = {}): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, ...params },
    }
}
const A = (x: number, y: number, h: Partial<VectorAnchor> = {}): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0, ...h })
// 150..250 x 150..250.
const S: VectorPath = {
    id: "s", anchors: [[150, 150], [250, 150], [250, 250], [150, 250]].map(([x, y]) => A(x, y, { corner: true })),
    closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
}
// A second member, right of the square, for the member box.
const T: VectorPath = { ...S, id: "t", anchors: S.anchors.map(a => ({ ...a, x: a.x + 200 })) }

interface Host { graph: Graph; undo: () => void; cursor: () => number }
function RoundTrip({ initial, host }: { initial: Graph; host: { current: Host | null } }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    host.current = { graph, undo, cursor: () => actionLog.getCursor() }
    return (
        <TooltipProvider>
            <NodeGraphTestWrapper
                initialGraph={graph}
                actionLog={actionLog}
                onAction={(a: NodeGraphAction) => handleAction(a)}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />
        </TooltipProvider>
    )
}
function mount(paths: VectorPath[] = [S], frameParams: Record<string, unknown> = {}): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.injectModifierState(0)
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={{ nodes: [frame(frameParams)], connections: [], annotations: { strokes: [], paths } }} host={host} />)
    flushAll()
    hideFrameContents()
    return host
}

const SHIFT = () => magerie.Modifier.Shift
const ALT = () => magerie.Modifier.Alt
const tap = (x: number, y: number, modifiers = 0) => pointerSequence([{ type: "down", x, y, modifiers }, { type: "up", x, y, modifiers }])
/** Selects the path and opens its points (a click shows its box). */
const open = (x: number, y: number) => { tap(x, y); pressKey("Enter", "Enter") }
/** A frame between moves, as a hand gives (frame-body-marquee.test.tsx). */
function drag(from: { x: number; y: number }, to: { x: number; y: number }, modifiers = 0) {
    pointerSequence([{ type: "down", x: from.x, y: from.y, modifiers }])
    for (const k of [0.25, 0.5, 0.75, 1]) pointerSequence([{ type: "move", x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, modifiers }])
    pointerSequence([{ type: "up", x: to.x, y: to.y, modifiers }])
}
const pathOf = (host: { current: Host | null }, id: string) => host.current!.graph.annotations?.paths?.find(p => p.id === id)
const anchorsOf = (host: { current: Host | null }, id: string) => pathOf(host, id)!.anchors.map(a => [Math.round(a.x * 1000) / 1000, Math.round(a.y * 1000) / 1000])
/** Which points show the selected ring. */
const ringed = (n: number) => Array.from({ length: n }, (_, i) => i).filter(i => elementExists(`vector-anchor-selected-${i}`))
function centreOf(id: string) { const r = getRect(id); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }

describe("frame multi-point - selecting", () => {
    test("Shift+click adds a point, and again takes it out", () => {
        mount()
        open(200, 200)
        tap(150, 150)
        expect(ringed(4)).toEqual([0])
        tap(250, 150, SHIFT())
        expect(ringed(4)).toEqual([0, 1])
        tap(250, 250, SHIFT())
        expect(ringed(4)).toEqual([0, 1, 2])
        tap(250, 150, SHIFT())
        expect(ringed(4)).toEqual([0, 2])
        // Held out: a plain click picks one point again.
        tap(150, 250)
        expect(ringed(4)).toEqual([3])
    })

    test("Alt+drag on the Frame's empty area boxes the points inside, and Shift+Alt adds", () => {
        mount()
        open(200, 200)
        // From below right, clear of the path's style bar above it.
        drag({ x: 270, y: 190 }, { x: 130, y: 130 }, ALT())
        expect(ringed(4)).toEqual([0, 1])
        // Still in points mode, the path still selected.
        expect(elementExists("vector-anchor-0")).toBe(true)
        drag({ x: 130, y: 230 }, { x: 170, y: 270 }, ALT() | SHIFT())
        expect(ringed(4)).toEqual([0, 1, 3])
        // Held out: a plain Alt box replaces the selection.
        // From clear of the points box's turn zone round its corner (250, 250).
        drag({ x: 300, y: 300 }, { x: 230, y: 230 }, ALT())
        expect(ringed(4)).toEqual([2])
    })

    test("held out: with the points shut, Alt+drag still boxes members", () => {
        const host = mount([S, T])
        // From well clear of any box's handles.
        drag({ x: 110, y: 390 }, { x: 480, y: 140 }, ALT())
        // Both selected: an arrow moves both.
        magerie.injectKey("ArrowRight", "ArrowRight")
        flushAll()
        expect([anchorsOf(host, "s")[0][0], anchorsOf(host, "t")[0][0]]).toEqual([151, 351])
    })

    test("held out: in points mode a plain drag on the empty area still moves the Frame", () => {
        const host = mount()
        open(200, 200)
        drag({ x: 450, y: 350 }, { x: 470, y: 360 })
        const f = host.current!.graph.nodes[0]
        expect([f.x, f.y]).toEqual([120, 110])
    })

    test("Cmd+A takes every point", () => {
        mount()
        open(200, 200)
        tap(150, 150)
        pressKey("a", "KeyA", primaryModifier())
        expect(ringed(4)).toEqual([0, 1, 2, 3])
    })
})

describe("frame multi-point - moving", () => {
    test("a drag of one selected point moves them all, in one undo entry; the rest stay", () => {
        const host = mount()
        open(200, 200)
        tap(150, 150)
        tap(250, 150, SHIFT())
        const before = host.current!.cursor()
        drag({ x: 150, y: 150 }, { x: 170, y: 163 })
        expect(anchorsOf(host, "s")).toEqual([[170, 163], [270, 163], [250, 250], [150, 250]])
        expect(host.current!.cursor()).toBe(before + 1)
        expect(ringed(4)).toEqual([0, 1])
        host.current!.undo()
        flushAll()
        expect(anchorsOf(host, "s")).toEqual([[150, 150], [250, 150], [250, 250], [150, 250]])
    })

    test("Shift+press on an unselected point adds it, and the drag moves the set", () => {
        const host = mount()
        open(200, 200)
        tap(150, 150)
        drag({ x: 250, y: 150 }, { x: 270, y: 163 }, SHIFT())
        expect(anchorsOf(host, "s")).toEqual([[170, 163], [270, 163], [250, 250], [150, 250]])
    })

    test("held out: a selected point does not snap to another selected point", () => {
        const host = mount()
        open(200, 200)
        tap(150, 150)
        tap(250, 150, SHIFT())
        // 2 px below where point 1 started: a point not moving would pull it to 150.
        drag({ x: 150, y: 150 }, { x: 200, y: 152 })
        expect(anchorsOf(host, "s")).toEqual([[200, 152], [300, 152], [250, 250], [150, 250]])
    })

    test("held out: a handle drag moves that one handle, and the selection stays", () => {
        const curve: VectorPath = { ...S, anchors: S.anchors.map((a, i) => (i === 0 ? { ...a, corner: false, outDx: 30, outDy: 0, inDx: 0, inDy: 30 } : a)) }
        const host = mount([curve])
        open(200, 200)
        tap(150, 150)
        tap(250, 150, SHIFT())
        drag({ x: 180, y: 150 }, { x: 190, y: 140 })
        const p = pathOf(host, "s")!
        expect([p.anchors[0].x, p.anchors[0].y]).toEqual([150, 150])
        expect([p.anchors[1].x, p.anchors[1].y]).toEqual([250, 150])
        expect(ringed(4)).toEqual([0, 1])
    })

    test("the arrows move every selected point, each press one undo entry", () => {
        const host = mount()
        open(200, 200)
        tap(150, 150)
        tap(150, 250, SHIFT())
        const before = host.current!.cursor()
        magerie.injectKey("ArrowRight", "ArrowRight")
        flushAll()
        magerie.injectKey("ArrowDown", "ArrowDown", { modifiers: magerie.Modifier.Shift })
        flushAll()
        expect(anchorsOf(host, "s")).toEqual([[151, 160], [250, 150], [250, 250], [151, 260]])
        expect(host.current!.cursor()).toBe(before + 2)
        expect(Math.abs(centreOf("vector-anchor-selected-3").x - 151)).toBeLessThan(0.6)
    })

    test("Cmd+A then a drag moves the whole circle, and its arc still fits", () => {
        const arc = { start: 0, sweep: 360, ratio: 0 }
        const made = arcAnchors({ cx: 200, cy: 200, rx: 50, ry: 50 }, arc)
        const circle: VectorPath = { id: "c", anchors: made.anchors, closed: made.closed, arc, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }
        const host = mount([circle])
        open(200, 200)
        pressKey("a", "KeyA", primaryModifier())
        drag({ x: 250, y: 200 }, { x: 263, y: 211 })
        const p = pathOf(host, "c")!
        expect(Math.round(p.anchors[0].x)).toBe(263)
        expect(fitEllipseFrame(p.anchors, p.arc!)).not.toBe(null)
    })
})

describe("frame multi-point - Delete", () => {
    test("Delete removes every selected point in one undo entry", () => {
        const pent: VectorPath = { ...S, anchors: [...S.anchors, A(200, 120, { corner: true })] }
        const host = mount([pent])
        open(200, 200)
        tap(150, 150)
        tap(250, 250, SHIFT())
        const before = host.current!.cursor()
        pressKey("Delete", "Delete")
        flushAll()
        expect(anchorsOf(host, "s")).toEqual([[250, 150], [150, 250], [200, 120]])
        expect(host.current!.cursor()).toBe(before + 1)
        expect(ringed(5)).toEqual([])
        host.current!.undo()
        flushAll()
        expect(pathOf(host, "s")!.anchors.length).toBe(5)
    })

    test("Delete with every point selected deletes the path", () => {
        const host = mount()
        open(200, 200)
        pressKey("a", "KeyA", primaryModifier())
        expect(ringed(4)).toEqual([0, 1, 2, 3])
        pressKey("Delete", "Delete")
        flushAll()
        expect(pathOf(host, "s")).toBe(undefined)
        // Held out: not the board's select-all, which takes the Frame too.
        expect(host.current!.graph.nodes.map(n => n.id)).toEqual(["vf1"])
    })

    test("under a Shape key the key's deltas follow the points left", () => {
        const D = (h: Partial<VectorAnchor> = {}): VectorAnchor => A(0, 0, h)
        const LIFT: VectorAnchor[] = [D(), D({ y: 20 }), D(), D({ x: 5 })]
        const keyframes: FrameKeyframes = { tracks: { s: { anchors: [{ t: 0, v: [] }, { t: 1, v: LIFT }] } }, playhead: 0 }
        const host = mount([S], { animationMode: "keyframes", keyframes })
        open(200, 200)
        tap(150, 150)
        tap(250, 250, SHIFT())
        pressKey("Delete", "Delete")
        flushAll()
        const kf = (host.current!.graph.nodes[0].params as { keyframes: FrameKeyframes }).keyframes
        const v = kf.tracks.s.anchors![1].v
        expect(v.length).toBe(2)
        expect(morphAnchors(pathOf(host, "s")!.anchors, v).map(a => [a.x, a.y])).toEqual([[250, 170], [155, 250]])
    })

    test("Escape drops every selected point at once, then the points", () => {
        mount()
        open(200, 200)
        tap(150, 150)
        tap(250, 150, SHIFT())
        expect(ringed(4)).toEqual([0, 1])
        pressKey("Escape", "Escape")
        flushAll()
        expect(ringed(4)).toEqual([])
        expect(elementExists("vector-anchor-0")).toBe(true)
        pressKey("Escape", "Escape")
        flushAll()
        expect(elementExists("vector-anchor-0")).toBe(false)
    })
})
