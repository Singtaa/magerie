// Members of a quarter-turned group (#993) on the board's own round trip:
// pressed where they draw (#1001), and snapped, aligned and nudged in
// FRAME space (docs/frame-alignment-design.md), so a step right moves the
// art right on screen though the member's stored axes are turned. The
// group's box is the turned content. Every check reads the LIVE graph
// through frame-hierarchy, the same bounds the board draws from.

import React, { useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, getPathBounds, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { GraphCommandBridge, NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorGroup, TextObject } from "../src/graph-model"
import { elementFrameBounds, elementWorldBounds, type FrameScene } from "../src/frame-hierarchy"
import { TooltipProvider } from "../src/tooltip"

// The key that picks a grouped member: Cmd on Mac, Ctrl elsewhere.
const DEEP = primaryModifier()
const SHIFT = magerie.Modifier.Shift

const FRAME: GraphNode = {
    id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
    inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
    params: { width: 400, height: 300, clipContents: false },
}

function rect(id: string, x: number, y: number, w: number, h: number): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", parentId: "g1",
    }
}

// Turned a quarter about Frame-local (150, 100), world (250, 200). Stored
// 40 x 20 bars draw 20 x 40: a at x 280..300, y 150..190; b at x 210..230,
// y 230..270. Each draws wholly outside its stored box.
const G1: VectorGroup = {
    id: "g1", frameId: "vf1", order: 0, name: "Turned",
    transform: { pivot: { x: 150, y: 100 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: Math.PI / 2, opacity: 1 },
}
const A = rect("a", 200, 150, 40, 20)
const B = rect("b", 280, 220, 40, 20)
// A sized member in the same Frame, far from the bars: without it a 0x0 path
// layer was never pruned, so the presses below would pass for the wrong
// reason (#1002).
const T0: TextObject = { id: "t0", frameId: "vf1", x: 440, y: 350, text: "x", fontFamily: "Helvetica", fontSize: 24, color: "#ffffff" }

interface Host { graph: Graph; undo: () => void; cursor: () => number; bridge: GraphCommandBridge | null }
function RoundTrip({ initial, host }: { initial: Graph; host: { current: Host | null } }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    host.current = { graph, undo, cursor: () => actionLog.getCursor(), bridge: bridgeRef.current }
    return (
        <TooltipProvider>
            <NodeGraphTestWrapper
                initialGraph={graph}
                actionLog={actionLog}
                onAction={(a: NodeGraphAction) => handleAction(a)}
                onBridgeReady={(b: GraphCommandBridge | null) => { bridgeRef.current = b; if (host.current) host.current.bridge = b }}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />
        </TooltipProvider>
    )
}

type HostRef = { current: Host | null }

/** `snap: false` turns the Frame's snapping off (its ⋮ settings). */
function mount(snap = true): HostRef {
    const host: HostRef = { current: null }
    magerie.setWindowSize(1100, 900)
    const frame = snap ? FRAME : { ...FRAME, params: { ...FRAME.params, snap: { shapes: false, frame: false, pixels: false } } }
    mountTestHarness(<RoundTrip initial={{ nodes: [frame], connections: [], annotations: { strokes: [], paths: [A, B], groups: [G1], texts: [T0] } }} host={host} />)
    flushAll()
    return host
}

function scene(host: HostRef): FrameScene {
    const g = host.current!.graph
    // The text has no measured box here, so it is left out: the bars only.
    return { frame: g.nodes[0], paths: g.annotations?.paths ?? [], groups: g.annotations?.groups ?? [], images: [], texts: [] }
}

/** The member's box in Frame space, from the live graph. */
function frameBox(host: HostRef, id: string) {
    const b = elementFrameBounds(scene(host), id)
    if (!b) throw new Error(`no Frame box for ${id}`)
    return b
}

/** Where the member draws on screen (world = screen at scale 1). */
function drawnCentre(host: HostRef, id: string) {
    const b = elementWorldBounds(scene(host), id)!
    return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }
}

function tap(x: number, y: number, modifiers = 0) {
    magerie.injectPointerEvent("down", x, y, { modifiers }); flushAll()
    magerie.injectPointerEvent("up", x, y, { modifiers }); flushAll()
    magerie.forceRender(); flushAll()
}

/** A drag by `dx` along x in steps, the same modifiers throughout. */
function drag(x: number, y: number, dx: number, modifiers = 0) {
    magerie.injectPointerEvent("down", x, y, { modifiers }); flushAll()
    const steps = [0.15, 0.3, 0.45, 0.6, 0.75, 0.9, 1]
    for (const f of steps) { magerie.injectPointerEvent("move", x + dx * f, y, { modifiers }); flushAll() }
    magerie.injectPointerEvent("up", x + dx, y, { modifiers }); flushAll()
    magerie.forceRender(); flushAll()
}

function pick(host: HostRef, id: string, additive = false) {
    const c = drawnCentre(host, id)
    tap(c.x, c.y, DEEP | (additive ? SHIFT : 0))
}

const close = (a: number, b: number, what: string, tol = 0.01) => {
    if (Math.abs(a - b) > tol) throw new Error(`${what}: ${a}, want ${b}`)
    return true
}

describe("frame rotated group - the scene is what the tests assume", () => {
    test("each bar draws turned, outside its stored box, and is pressed there", () => {
        const host = mount()
        const a = elementWorldBounds(scene(host), "a")!
        expect(close(a.minX, 280, "a minX") && close(a.maxX, 300, "a maxX")).toBe(true)
        expect(close(a.minY, 150, "a minY") && close(a.maxY, 190, "a maxY")).toBe(true)
        const c = drawnCentre(host, "a")
        expect(magerie.hitTestPath(c.x, c.y).includes("vector-path-a")).toBe(true)
        // Its stored box's centre is empty board.
        expect(magerie.hitTestPath(220, 160).includes("vector-path-a")).toBe(false)
        // Liveness: the text is on the board.
        expect(elementExists("text-object-t0")).toBe(true)
    })
})

describe("frame rotated group - the group's box", () => {
    test("a click on a turned member selects the group: one box around the turned content", () => {
        const host = mount()
        const c = drawnCentre(host, "a")
        tap(c.x, c.y)
        expect(elementExists("lasso-transform-bbox")).toBe(true)
        // Content 120 x 90 stored, so 90 x 120 drawn, at x 210..300, y 150..270.
        const b = getPathBounds("lasso-transform-bbox")!
        expect(close(b.width, 90, "box width", 4) && close(b.height, 120, "box height", 4)).toBe(true)
        expect(close(b.x + b.width / 2, 255, "box centre x", 2) && close(b.y + b.height / 2, 210, "box centre y", 2)).toBe(true)
    })

    test("a drag on a turned member moves the group along the screen's x", () => {
        const host = mount()
        const c = drawnCentre(host, "a")
        drag(c.x, c.y, 20)
        const t = host.current!.graph.annotations!.groups!.find(g => g.id === "g1")!.transform!
        expect(close(t.translate.x, 20, "translate x", 0.5) && close(t.translate.y, 0, "translate y", 0.5)).toBe(true)
        expect(close(t.rotation, Math.PI / 2, "rotation", 1e-9)).toBe(true)
        // The members' stored geometry is untouched: the group moved.
        expect(host.current!.graph.annotations!.paths!.find(p => p.id === "a")!.anchors[0].x).toBe(200)
    })
})

describe("frame rotated group - snapping in Frame space", () => {
    test("a deep drag (Cmd, Ctrl on Windows) near its sibling's edge: the drawn edges meet exactly", () => {
        const host = mount()
        const b = frameBox(host, "b")
        const before = frameBox(host, "a")
        const c = drawnCentre(host, "a")
        // 67 left takes a's drawn left edge to 3 px from b's: it snaps to 70.
        drag(c.x, c.y, -67, DEEP)
        const after = frameBox(host, "a")
        expect(close(after.minX, b.minX, "a minX")).toBe(true)
        expect(close(after.minY, before.minY, "a minY")).toBe(true)
        expect(close(after.maxX - after.minX, 20, "a width")).toBe(true)
    })

    test("with the Frame's snapping off the same drag is not snapped, and the art follows the pointer exactly", () => {
        const host = mount(false)
        const before = frameBox(host, "a")
        const c = drawnCentre(host, "a")
        drag(c.x, c.y, -67, DEEP)
        const after = frameBox(host, "a")
        expect(close(after.minX, before.minX - 67, "a minX")).toBe(true)
        expect(close(after.minY, before.minY, "a minY")).toBe(true)
    })
})

describe("frame rotated group - align in Frame space", () => {
    test("Align Left on two turned members: their drawn left edges meet; one undo puts them back", () => {
        const host = mount()
        pick(host, "a")
        pick(host, "b", true)
        const a0 = frameBox(host, "a"), b0 = frameBox(host, "b")
        const before = host.current!.cursor()
        expect(host.current!.bridge).toBeTruthy()
        host.current!.bridge!.alignMembers("left")
        flushAll()
        const a = frameBox(host, "a"), b = frameBox(host, "b")
        const left = Math.min(a0.minX, b0.minX)
        expect(close(a.minX, left, "a minX") && close(b.minX, left, "b minX")).toBe(true)
        // Only x moved, in Frame space.
        expect(close(a.minY, a0.minY, "a minY") && close(b.minY, b0.minY, "b minY")).toBe(true)
        expect(host.current!.cursor()).toBe(before + 1)
        host.current!.undo(); flushAll()
        expect(close(frameBox(host, "a").minX, a0.minX, "a minX after undo")).toBe(true)
    })

    test("Align Top on a lone turned member: it meets its group's drawn top", () => {
        const host = mount()
        pick(host, "b")
        const b0 = frameBox(host, "b")
        host.current!.bridge!.alignMembers("top")
        flushAll()
        const b = frameBox(host, "b")
        // The group draws from y 150 (world), Frame-local 50.
        expect(close(b.minY, 50, "b minY")).toBe(true)
        expect(close(b.minX, b0.minX, "b minX")).toBe(true)
    })
})

describe("frame rotated group - nudge in Frame space", () => {
    test("Right moves a turned member 1 right on screen, Shift+Down 10 down", () => {
        const host = mount()
        pick(host, "a")
        const a0 = frameBox(host, "a")
        magerie.injectKey("ArrowRight", "ArrowRight"); flushAll()
        const a1 = frameBox(host, "a")
        expect(close(a1.minX, a0.minX + 1, "a minX") && close(a1.minY, a0.minY, "a minY")).toBe(true)
        magerie.injectKey("ArrowDown", "ArrowDown", { modifiers: SHIFT }); flushAll()
        const a2 = frameBox(host, "a")
        expect(close(a2.minX, a1.minX, "a minX") && close(a2.minY, a1.minY + 10, "a minY")).toBe(true)
    })
})
