// Tidy up (Figma's Ctrl+Alt+T) and smart selection (spacing and swap) on
// Frame members, through the board's round trip: selection -> boxes ->
// deltas -> one undo entry. The arithmetic is frame-snap-tidy.test.ts; this
// is the wiring.

import React, { useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, expectElement, elementExists, getRect, getText, auditLayout } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { hideFrameContents } from "./node-graph-utils"
import { useGraphActions } from "../src/node-graph"
import type { GraphCommandBridge, NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorGroup } from "../src/graph-model"
import { CMD, registerAppCommands, CommandRegistry, type AppCommandContext } from "../src/commands"
import { TooltipProvider } from "../src/tooltip"
import { boardCommandContext } from "../src/app/testing"

const SHIFT = { modifiers: magerie.Modifier.Shift }

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
    }
}

// A messy row: gaps 37 and 33 (mean 35), tops at 140, 150 and 135.
const P1 = rect("p1", 130, 140, 60, 60)
const P2 = rect("p2", 227, 150, 60, 60)
const P3 = rect("p3", 320, 135, 60, 60)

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

function mount(paths: VectorPath[] = [P1, P2, P3], groups?: VectorGroup[]): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={{ nodes: [frame()], connections: [], annotations: { strokes: [], paths, ...(groups ? { groups } : {}) } }} host={host} />)
    flushAll()
    // Contents, left of a Frame this near the board's edge, would cover it.
    hideFrameContents()
    return host
}

function tapAt(x: number, y: number, shift = false) {
    magerie.injectPointerEvent("down", x, y, shift ? SHIFT : undefined)
    magerie.injectPointerEvent("up", x, y, shift ? SHIFT : undefined)
    flushAll()
}

/** Plain tap on the first, Shift on the rest: a board multi-selection. */
function selectPaths(...paths: VectorPath[]) {
    paths.forEach((p, i) => {
        const b = boxOf(p)
        tapAt((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, i > 0)
    })
}

function boxOf(p: VectorPath) {
    const xs = p.anchors.map(a => a.x), ys = p.anchors.map(a => a.y)
    return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) }
}

/** The member's box in the LIVE graph (after the round trip). */
function liveBox(host: { current: Host | null }, id: string) {
    const p = (host.current!.graph.annotations?.paths ?? []).find(q => q.id === id)
    expect(p).toBeTruthy()
    return boxOf(p!)
}

function tidy(host: { current: Host | null }) {
    expect(host.current!.bridge).toBeTruthy()
    host.current!.bridge!.tidyMembers()
    flushAll()
}

function undo(host: { current: Host | null }) {
    host.current!.undo()
    flushAll()
}

describe("frame tidy up", () => {
    test("a messy row: even gaps at their mean, one top line; one undo entry puts it back", () => {
        const host = mount()
        selectPaths(P1, P2, P3)
        const before = host.current!.cursor()
        tidy(host)
        expect(["p1", "p2", "p3"].map(id => liveBox(host, id).minX)).toEqual([130, 225, 320])
        expect(["p1", "p2", "p3"].map(id => liveBox(host, id).minY)).toEqual([135, 135, 135])
        expect(host.current!.cursor()).toBe(before + 1)
        undo(host)
        expect(["p1", "p2", "p3"].map(id => liveBox(host, id).minX)).toEqual([130, 227, 320])
        expect(liveBox(host, "p2").minY).toBe(150)
    })

    test("an already tidy row writes nothing and leaves no undo entry", () => {
        const host = mount([rect("p1", 130, 140, 60, 60), rect("p2", 220, 140, 60, 60), rect("p3", 310, 140, 60, 60)])
        selectPaths(rect("p1", 130, 140, 60, 60), rect("p2", 220, 140, 60, 60), rect("p3", 310, 140, 60, 60))
        expectElement("vector-path-selection-p3").toHaveNonZeroSize()
        const before = host.current!.cursor()
        tidy(host)
        expect(host.current!.cursor()).toBe(before)
    })

    test("Ctrl+Alt+T, on the board, claimed by Tidy up alone; it calls the bridge", () => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        const c = r.get(CMD.TIDY_UP)
        expect(c?.shortcut).toBe("Ctrl+Alt+T")
        expect(c?.scope).toBe("board")
        expect(c?.category).toBe("Arrange")
        expect(r.getAll().filter(x => x.shortcut === "Ctrl+Alt+T").map(x => x.type)).toEqual([CMD.TIDY_UP])
        let calls = 0
        r.deserialize({ type: CMD.TIDY_UP } as never)!.execute({ tidyMembers: () => { calls++ } } as unknown as AppCommandContext)
        expect(calls).toBe(1)
    })

    test("the app's board context hands Tidy up the bridge's tidy, so Ctrl+Alt+T tidies in the app", () => {
        const host = mount()
        selectPaths(P1, P2, P3)
        expectElement("vector-path-selection-p3").toHaveNonZeroSize()
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        const ctx = boardCommandContext(host.current!.bridge) as AppCommandContext
        expect(r.deserialize({ type: CMD.TIDY_UP } as never)!.execute(ctx).success).toBe(true)
        flushAll()
        expect(["p1", "p2", "p3"].map(id => liveBox(host, id).minX)).toEqual([130, 225, 320])
    })

    test("the inspector's Align section has Tidy up after Distribute, and it tidies", () => {
        const host = mount()
        selectPaths(P1, P2, P3)
        expectElement("vector-align-tidy").toBeVisible()
        expectElement("vector-align-tidy").toBeInsideOf("frame-inspector-align")
        click("vector-align-tidy")
        flushAll()
        expect(["p1", "p2", "p3"].map(id => liveBox(host, id).minX)).toEqual([130, 225, 320])
    })
})

// An even row: gaps of 30.
const E1 = rect("p1", 130, 140, 60, 60)
const E2 = rect("p2", 220, 140, 60, 60)
const E3 = rect("p3", 310, 140, 60, 60)

const centre = (id: string) => { const r = getRect(id); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }

/** Press on a handle, move by (dx, dy) in steps, and (unless `hold`) let go. */
function dragHandle(id: string, dx: number, dy: number, hold = false) {
    const c = centre(id)
    magerie.injectPointerEvent("down", c.x, c.y)
    flushAll()
    for (let i = 1; i <= 4; i++) {
        magerie.injectPointerEvent("move", c.x + (dx * i) / 4, c.y + (dy * i) / 4)
        flushAll()
    }
    if (!hold) {
        magerie.injectPointerEvent("up", c.x + dx, c.y + dy)
        flushAll()
    }
}

describe("frame smart selection: spacing handles", () => {
    test("3 evenly spaced shapes: a pink handle at the centre of each gap", () => {
        mount([E1, E2, E3])
        selectPaths(E1, E2, E3)
        for (const [key, x0, x1] of [["x-0-0", 190, 220], ["x-0-1", 280, 310]] as const) {
            const c = centre(`frame-spacing-handle-${key}`)
            // Anchors are world units; the viewport is 1:1 at the origin.
            expect(c.x).toBe((x0 + x1) / 2)
            expect(c.y).toBe(170)
            expect(magerie.hitTestPath(Math.round(c.x), Math.round(c.y))).toContain(`frame-spacing-handle-${key}`)
        }
        expect(auditLayout("frame-spacing-handles").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("uneven spacing, or two shapes: no handles", () => {
        mount([P1, P2, P3])
        selectPaths(P1, P2, P3)
        expectElement("vector-path-selection-p3").toHaveNonZeroSize()
        expect(elementExists("frame-spacing-handle-x-0-0")).toBe(false)
        mount([E1, E2, E3])
        selectPaths(E1, E2)
        expectElement("vector-path-selection-p2").toHaveNonZeroSize()
        expect(elementExists("frame-spacing-handle-x-0-0")).toBe(false)
    })

    test("dragging a handle sets every gap at once, with a pill and tinted gaps; one undo entry", () => {
        const host = mount([E1, E2, E3])
        selectPaths(E1, E2, E3)
        const before = host.current!.cursor()
        dragHandle("frame-spacing-handle-x-0-1", 12, 3, true)
        // Mid-drag: both gaps 42, the first shape stays.
        expect(getText("frame-spacing-pill-label")).toBe("42")
        expectElement("frame-spacing-pill-label").toMeetWCAG("AA")
        expect(centre("frame-spacing-handle-x-0-0").x).toBe(190 + 21)
        expect(host.current!.cursor()).toBe(before)
        const c = centre("frame-spacing-handle-x-0-1")
        magerie.injectPointerEvent("up", c.x, c.y)
        flushAll()
        expect(["p1", "p2", "p3"].map(id => liveBox(host, id).minX)).toEqual([130, 232, 334])
        expect(host.current!.cursor()).toBe(before + 1)
        expect(elementExists("frame-spacing-pill")).toBe(false)
        undo(host)
        expect(["p1", "p2", "p3"].map(id => liveBox(host, id).minX)).toEqual([130, 220, 310])
    })

    test("a column: the handle drags the vertical gaps", () => {
        const col = [rect("p1", 200, 110, 60, 40), rect("p2", 200, 160, 60, 40), rect("p3", 200, 210, 60, 40)]
        const host = mount(col)
        selectPaths(...col)
        dragHandle("frame-spacing-handle-y-0-0", 0, -6)
        expect(["p1", "p2", "p3"].map(id => liveBox(host, id).minY)).toEqual([110, 154, 198])
    })

    test("gaps never go below zero", () => {
        const host = mount([E1, E2, E3])
        selectPaths(E1, E2, E3)
        dragHandle("frame-spacing-handle-x-0-0", -80, 0)
        expect(["p1", "p2", "p3"].map(id => liveBox(host, id).minX)).toEqual([130, 190, 250])
    })
})

/** A member's selection box on the board: it shows the live preview, which the graph does not hold. */
const boardX = (id: string) => getRect(`vector-path-selection-${id}`).x

describe("frame smart selection: swap handles", () => {
    test("a handle at the centre of each shape", () => {
        mount([E1, E2, E3])
        selectPaths(E1, E2, E3)
        for (const [id, x] of [["p1", 160], ["p2", 250], ["p3", 340]] as const) {
            const c = centre(`frame-spacing-swap-${id}`)
            expect(c.x).toBe(x)
            expect(c.y).toBe(170)
            expect(magerie.hitTestPath(Math.round(c.x), Math.round(c.y))).toContain(`frame-spacing-swap-${id}`)
        }
        expectElement("frame-spacing-swap-p2").toBeInsideOf("frame-spacing-handles")
    })

    test("dragging the first past the last swaps it there; the rest close up; one undo entry", () => {
        const host = mount([E1, E2, E3])
        selectPaths(E1, E2, E3)
        const before = host.current!.cursor()
        const x0 = ["p1", "p2", "p3"].map(boardX)
        dragHandle("frame-spacing-swap-p1", 185, 4, true)
        // Mid-drag, on the board only: the dragged shape follows, the others already in their new slots.
        expect(["p1", "p2", "p3"].map((id, i) => boardX(id) - x0[i])).toEqual([185, -90, -90])
        expect(["p1", "p2", "p3"].map(id => liveBox(host, id).minX)).toEqual([130, 220, 310])
        expect(magerie.hitTestPath(205, 170)).not.toContain("frame-spacing-handle-x-0-0")
        expect(host.current!.cursor()).toBe(before)
        magerie.injectPointerEvent("up", 160 + 185, 170 + 4)
        flushAll()
        expect(["p1", "p2", "p3"].map(id => liveBox(host, id).minX)).toEqual([310, 130, 220])
        expect(["p1", "p2", "p3"].map((id, i) => boardX(id) - x0[i])).toEqual([180, -90, -90])
        expect(liveBox(host, "p1").minY).toBe(140)
        expect(host.current!.cursor()).toBe(before + 1)
        undo(host)
        expect(["p1", "p2", "p3"].map(id => liveBox(host, id).minX)).toEqual([130, 220, 310])
    })

    test("mid-drag the dragged shape draws over the one it crosses; the stored order stays", () => {
        const host = mount([E1, E2, E3])
        selectPaths(E1, E2, E3)
        // p1 at 260..320 still takes the middle slot, so p3 stays at 310: they overlap at 310..320.
        dragHandle("frame-spacing-swap-p1", 130, 0, true)
        const hit = magerie.hitTestPath(315, 170)
        expect(hit).toContain("vector-path-p1")
        expect(hit).not.toContain("vector-path-p3")
        magerie.injectPointerEvent("up", 160 + 130, 170)
        flushAll()
        expect(["p1", "p2", "p3"].map(id => liveBox(host, id).minX)).toEqual([220, 130, 310])
        expect((host.current!.graph.annotations?.paths ?? []).map(p => p.id)).toEqual(["p1", "p2", "p3"])
    })

    test("a short drag settles back and leaves no undo entry", () => {
        const host = mount([E1, E2, E3])
        selectPaths(E1, E2, E3)
        const before = host.current!.cursor()
        const x0 = boardX("p2")
        dragHandle("frame-spacing-swap-p2", 20, 0, true)
        expect(boardX("p2") - x0).toBe(20)
        magerie.injectPointerEvent("up", 250 + 20, 170)
        flushAll()
        expect(["p1", "p2", "p3"].map(id => liveBox(host, id).minX)).toEqual([130, 220, 310])
        expect(boardX("p2")).toBe(x0)
        expect(host.current!.cursor()).toBe(before)
    })
})
