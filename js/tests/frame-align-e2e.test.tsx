// Frame alignment: align, distribute and arrow nudge on Frame members
// (docs/frame-alignment-design.md). The board's own round trip: NodeGraph
// emits, useGraphActions applies and keeps the history, the graph flows back.
// Each gesture must land as ONE undo entry, and Cmd+Z must put every member
// back. The engine's arithmetic is frame-snap-align.test.ts; this file is the
// wiring: selection -> boxes -> deltas -> moves -> history.

import React, { useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, elementExists, expectElement, auditLayout, getRect, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { getPathBounds, hideFrameContents } from "./node-graph-utils"
import { useGraphActions } from "../src/node-graph"
import type { GraphCommandBridge, NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorGroup } from "../src/graph-model"
import { CMD, registerAppCommands, CommandRegistry, type AppCommandContext } from "../src/commands"
import type { AlignMode, DistributeAxis } from "../src/frame-snap"
import { TooltipProvider } from "../src/tooltip"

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

// Three members of different sizes, nothing lined up: p1 at the left, p2 low
// and to the right, p3 further right and higher.
const P1 = rect("p1", 130, 140, 60, 60)
const P2 = rect("p2", 230, 280, 40, 40)
const P3 = rect("p3", 360, 180, 80, 50)

interface Host { graph: Graph; undo: () => void; cursor: () => number; bridge: GraphCommandBridge | null }
/** The board's pan down, screen px; tapAt adds it to world y. */
let viewY = 0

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
                initialViewport={{ x: 0, y: viewY, scale: 1 }}
            />
        </TooltipProvider>
    )
}

/** `panY`: the board panned down, for a style panel, which opens upward from
 *  the bar and never flips, to have room above it. */
function mount(paths: VectorPath[] = [P1, P2, P3], groups?: VectorGroup[], panY = 0): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    viewY = panY
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={{ nodes: [frame()], connections: [], annotations: { strokes: [], paths, ...(groups ? { groups } : {}) } }} host={host} />)
    flushAll()
    hideFrameContents()
    return host
}

function tapAt(x: number, y: number, shift = false) {
    magerie.injectPointerEvent("down", x, y + viewY, shift ? SHIFT : undefined)
    magerie.injectPointerEvent("up", x, y + viewY, shift ? SHIFT : undefined)
    flushAll()
}

/** Cmd+Shift: adds a grouped member itself to the selection (#993). */
function deepAdd(x: number, y: number) {
    const modifiers = magerie.Modifier.Shift | primaryModifier()
    magerie.injectPointerEvent("down", x, y, { modifiers })
    magerie.injectPointerEvent("up", x, y, { modifiers })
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

function align(host: { current: Host | null }, mode: AlignMode) {
    expect(host.current!.bridge).toBeTruthy()
    host.current!.bridge!.alignMembers(mode)
    flushAll()
}

function distribute(host: { current: Host | null }, axis: DistributeAxis) {
    host.current!.bridge!.distributeMembers(axis)
    flushAll()
}

function undo(host: { current: Host | null }) {
    host.current!.undo()
    flushAll()
}

describe("frame align: several members align to their joint box", () => {
    test("Align Left: every member's left edge lands on the leftmost; one undo entry puts them back", () => {
        const host = mount()
        selectPaths(P1, P2, P3)
        expectElement("vector-path-selection-p3").toHaveNonZeroSize()
        const before = host.current!.cursor()

        align(host, "left")

        expect(liveBox(host, "p1").minX).toBe(130)
        expect(liveBox(host, "p2").minX).toBe(130)
        expect(liveBox(host, "p3").minX).toBe(130)
        // Vertical positions untouched.
        expect(liveBox(host, "p2").minY).toBe(280)
        expect(liveBox(host, "p3").minY).toBe(180)
        expect(host.current!.cursor()).toBe(before + 1)

        undo(host)
        expect(liveBox(host, "p2").minX).toBe(230)
        expect(liveBox(host, "p3").minX).toBe(360)
    })

    test("Align Bottom and Align Vertical Centers use the joint box", () => {
        const host = mount()
        selectPaths(P1, P2, P3)
        align(host, "bottom")
        // Joint bottom = p2's 320.
        for (const id of ["p1", "p2", "p3"]) expect(liveBox(host, id).maxY).toBe(320)

        align(host, "vcenter")
        // After bottom, the joint box is 260..320 (p1 is the tallest, 60), centre 290.
        for (const id of ["p1", "p2", "p3"]) {
            const b = liveBox(host, id)
            expect((b.minY + b.maxY) / 2).toBe(290)
        }
    })

    test("a selection already aligned writes nothing and leaves no undo entry", () => {
        const host = mount([rect("p1", 130, 140, 60, 60), rect("p2", 130, 280, 40, 40)])
        selectPaths(rect("p1", 130, 140, 60, 60), rect("p2", 130, 280, 40, 40))
        expectElement("vector-path-selection-p2").toHaveNonZeroSize()
        const before = host.current!.cursor()
        align(host, "left")
        expect(host.current!.cursor()).toBe(before)
        // The liveness half: the same selection does move on another mode.
        align(host, "right")
        expect(host.current!.cursor()).toBe(before + 1)
    })
})

describe("frame align: one member aligns to its Frame", () => {
    test("Align Right puts a lone member against the Frame's right edge", () => {
        const host = mount()
        selectPaths(P2)
        align(host, "right")
        // Frame: x 100, width 400.
        expect(liveBox(host, "p2").maxX).toBe(500)
        align(host, "top")
        expect(liveBox(host, "p2").minY).toBe(100)
        align(host, "hcenter")
        const b = liveBox(host, "p2")
        expect((b.minX + b.maxX) / 2).toBe(300)
        // Others untouched.
        expect(liveBox(host, "p1").minX).toBe(130)
    })
})

describe("frame align: through a group's transform (#993)", () => {
    test("a member in a scaled group moves by the Frame-space delta taken back into its stored space", () => {
        // g1 scales 2x about Frame-local (150, 50) = world (250, 150). p4 is
        // stored at world 250..270, so through the group it is 250..290.
        const g1: VectorGroup = {
            id: "g1", frameId: "vf1", order: 0,
            transform: { pivot: { x: 150, y: 50 }, translate: { x: 0, y: 0 }, scale: { x: 2, y: 2 }, rotation: 0, opacity: 1 },
        }
        const p4: VectorPath = { ...rect("p4", 250, 150, 20, 20), parentId: "g1" }
        const host = mount([P1, p4], [g1])
        selectPaths(P1)
        // Inside both its stored and its transformed box. Cmd+Shift adds the
        // grouped member itself (a Shift-tap alone adds its group, #993).
        const deepShift = { modifiers: magerie.Modifier.Shift | primaryModifier() }
        magerie.injectPointerEvent("down", 260, 160, deepShift)
        magerie.injectPointerEvent("up", 260, 160, deepShift)
        flushAll()
        expectElement("vector-path-selection-p4").toHaveNonZeroSize()

        align(host, "left")
        // Its left goes 250 -> 130, a Frame-space -120; through the 2x scale
        // the stored anchors move -60 (an as-is delta would store 130).
        expect(liveBox(host, "p4").minX).toBe(190)
        expect(liveBox(host, "p1").minX).toBe(130)
    })
})

describe("frame align: a selected group is one box (Figma)", () => {
    // g2 holds q1 (300..340) and q2 (360..400): one box 300..400.
    const g2: VectorGroup = { id: "g2", frameId: "vf1", order: 3 }
    const Q1: VectorPath = { ...rect("q1", 300, 220, 40, 40), parentId: "g2" }
    const Q2: VectorPath = { ...rect("q2", 360, 260, 40, 40), parentId: "g2" }

    test("Align Left moves the group as one box beside a member; one undo entry", () => {
        const host = mount([P1, Q1, Q2], [g2])
        selectPaths(P1)
        tapAt(320, 240, true)
        const before = host.current!.cursor()
        align(host, "left")
        expect([liveBox(host, "q1").minX, liveBox(host, "q2").minX, liveBox(host, "p1").minX]).toEqual([130, 190, 130])
        expect(host.current!.cursor()).toBe(before + 1)
        undo(host)
        expect([liveBox(host, "q1").minX, liveBox(host, "q2").minX]).toEqual([300, 360])
    })

    test("a lone selected group aligns to its Frame", () => {
        const host = mount([P1, Q1, Q2], [g2])
        tapAt(320, 240)
        align(host, "left")
        expect([liveBox(host, "q1").minX, liveBox(host, "q2").minX, liveBox(host, "p1").minX]).toEqual([100, 160, 130])
    })

    test("Distribute Horizontal spaces the group as one box", () => {
        const p5 = rect("p5", 460, 150, 30, 30)
        const host = mount([P1, Q1, Q2, p5], [g2])
        selectPaths(P1, p5)
        tapAt(320, 240, true)
        distribute(host, "horizontal")
        // Span 130..490, sizes 60 + 100 + 30, two gaps of 85.
        expect([liveBox(host, "q1").minX, liveBox(host, "q2").minX, liveBox(host, "p5").minX]).toEqual([275, 335, 460])
    })
})

describe("frame distribute: equal gaps between 3+", () => {
    test("Distribute Horizontal evens the gaps, ends stay; one undo entry", () => {
        const host = mount()
        selectPaths(P1, P2, P3)
        const before = host.current!.cursor()
        distribute(host, "horizontal")
        // Span 130..440, sizes 60 + 40 + 80 = 180, two gaps of 65.
        expect(liveBox(host, "p1").minX).toBe(130)
        expect(liveBox(host, "p3").maxX).toBe(440)
        expect(liveBox(host, "p2").minX).toBe(255)
        expect(host.current!.cursor()).toBe(before + 1)
        undo(host)
        expect(liveBox(host, "p2").minX).toBe(230)
    })

    test("two members do not distribute (no entry)", () => {
        const host = mount()
        selectPaths(P1, P2)
        expectElement("vector-path-selection-p2").toHaveNonZeroSize()
        const before = host.current!.cursor()
        distribute(host, "vertical")
        expect(host.current!.cursor()).toBe(before)
    })
})

describe("frame align: the commands", () => {
    const KEYS: Array<[string, string]> = [
        [CMD.ALIGN_LEFT, "Alt+A"], [CMD.ALIGN_HCENTER, "Alt+H"], [CMD.ALIGN_RIGHT, "Alt+D"],
        [CMD.ALIGN_TOP, "Alt+W"], [CMD.ALIGN_VCENTER, "Alt+V"], [CMD.ALIGN_BOTTOM, "Alt+S"],
        [CMD.DISTRIBUTE_H, "Shift+Alt+H"], [CMD.DISTRIBUTE_V, "Shift+Alt+V"],
    ]

    test("Figma's Alt keys, on the board, each claimed by one command", () => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        for (const [type, key] of KEYS) {
            const c = r.get(type)
            expect(c).toBeTruthy()
            expect(c!.shortcut).toBe(key)
            expect(c!.scope).toBe("board")
            expect(r.getAll().filter(x => x.shortcut === key).map(x => x.type)).toEqual([type])
        }
    })

    test("each command calls the bridge with its mode or axis", () => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        const calls: string[] = []
        const ctx = {
            alignMembers: (m: AlignMode) => calls.push(`align:${m}`),
            distributeMembers: (a: DistributeAxis) => calls.push(`distribute:${a}`),
        } as unknown as AppCommandContext
        for (const [type] of KEYS) r.deserialize({ type } as never)!.execute(ctx)
        expect(calls).toEqual([
            "align:left", "align:hcenter", "align:right", "align:top", "align:vcenter", "align:bottom",
            "distribute:horizontal", "distribute:vertical",
        ])
    })
})

describe("frame nudge: arrows move the selected members", () => {
    test("an arrow press moves 1, Shift 10, each press its own undo entry", () => {
        const host = mount()
        selectPaths(P1, P2)
        expectElement("vector-path-selection-p2").toHaveNonZeroSize()
        const before = host.current!.cursor()

        magerie.injectKey("ArrowRight", "ArrowRight")
        flushAll()
        expect(liveBox(host, "p1").minX).toBe(131)
        expect(liveBox(host, "p2").minX).toBe(231)

        magerie.injectKey("ArrowDown", "ArrowDown", { modifiers: magerie.Modifier.Shift })
        flushAll()
        expect(liveBox(host, "p1").minY).toBe(150)
        expect(liveBox(host, "p2").minY).toBe(290)
        expect(host.current!.cursor()).toBe(before + 2)

        undo(host)
        expect(liveBox(host, "p1").minY).toBe(140)
        expect(liveBox(host, "p1").minX).toBe(131)
    })

    test("a held arrow (repeats until one key-up) is ONE undo entry", () => {
        const host = mount()
        // Two members: a lone one swaps to edit chrome, without vector-path-<id>.
        selectPaths(P1, P2)
        const before = host.current!.cursor()
        const drawnBefore = getPathBounds("vector-path-p1")
        expect(drawnBefore).toBeTruthy()
        for (let i = 0; i < 5; i++) magerie.injectKeyboardEvent("down", "ArrowLeft", "ArrowLeft")
        flushAll()
        // Mid-hold the member already DRAWS moved (the live preview), with
        // nothing in the history yet.
        expect(getPathBounds("vector-path-p1")!.x).toBe(drawnBefore!.x - 5)
        expect(host.current!.cursor()).toBe(before)
        magerie.injectKeyboardEvent("up", "ArrowLeft", "ArrowLeft")
        flushAll()
        expect(liveBox(host, "p1").minX).toBe(125)
        expect(host.current!.cursor()).toBe(before + 1)
        undo(host)
        expect(liveBox(host, "p1").minX).toBe(130)
    })

    // #993: a press moves along the screen's axes; a member under a scaled or
    // turned group takes that delta back into its stored space
    // (worldDeltaToLocal). p4 is centred on the group's pivot, world
    // (250, 150), so it covers that point drawn with or without the group's
    // transform; Cmd+Shift adds the member itself (a Shift-tap adds its group).
    const quarter: VectorGroup = {
        id: "g1", frameId: "vf1", order: 0,
        transform: { pivot: { x: 150, y: 50 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: Math.PI / 2, opacity: 1 },
    }
    const doubled: VectorGroup = { ...quarter, transform: { ...quarter.transform!, rotation: 0, scale: { x: 2, y: 2 } } }

    test("under a 2x group a press moves the stored geometry half as far, in the same undo entry", () => {
        const p4: VectorPath = { ...rect("p4", 240, 140, 20, 20), parentId: "g1" }
        const host = mount([P1, p4], [doubled])
        selectPaths(P1)
        deepAdd(250, 150)
        expectElement("vector-path-selection-p4").toHaveNonZeroSize()
        const before = host.current!.cursor()
        magerie.injectKey("ArrowRight", "ArrowRight", { modifiers: magerie.Modifier.Shift })
        flushAll()
        expect(liveBox(host, "p1").minX).toBe(140)
        // 10 on screen is 5 in the 2x group's space.
        expect(liveBox(host, "p4").minX).toBe(245)
        expect(liveBox(host, "p4").minY).toBe(140)
        expect(host.current!.cursor()).toBe(before + 1)
        undo(host)
        expect(liveBox(host, "p1").minX).toBe(130)
        expect(liveBox(host, "p4").minX).toBe(240)
    })

    test("under a quarter-turned group a held Right moves the stored geometry up, one undo entry", () => {
        const p4: VectorPath = { ...rect("p4", 240, 140, 20, 20), parentId: "g1" }
        const host = mount([P1, p4], [quarter])
        selectPaths(P1)
        deepAdd(250, 150)
        expectElement("vector-path-selection-p4").toHaveNonZeroSize()
        const before = host.current!.cursor()
        for (let i = 0; i < 5; i++) magerie.injectKeyboardEvent("down", "ArrowRight", "ArrowRight")
        flushAll()
        expect(host.current!.cursor()).toBe(before)
        magerie.injectKeyboardEvent("up", "ArrowRight", "ArrowRight")
        flushAll()
        expect(liveBox(host, "p1").minX).toBe(135)
        // The group turns its space a quarter: screen +x is its -y.
        const b = liveBox(host, "p4")
        expect(Math.abs(b.minX - 240) < 1e-9).toBe(true)
        expect(Math.abs(b.minY - 135) < 1e-9).toBe(true)
        expect(host.current!.cursor()).toBe(before + 1)
        undo(host)
        expect(liveBox(host, "p4").minY).toBe(140)
    })

    test("with nothing selected an arrow moves no member", () => {
        const host = mount()
        // The liveness half: the same press moves a selected member.
        selectPaths(P1)
        magerie.injectKey("ArrowUp", "ArrowUp")
        flushAll()
        expect(liveBox(host, "p1").minY).toBe(139)
        // Deselect (a tap on empty board), then press again.
        tapAt(900, 800)
        expect(elementExists("vector-path-selection-p1")).toBe(false)
        const before = host.current!.cursor()
        magerie.injectKey("ArrowUp", "ArrowUp")
        flushAll()
        expect(liveBox(host, "p1").minY).toBe(139)
        expect(host.current!.cursor()).toBe(before)
    })
})

describe("frame align: the inspector's Align section", () => {
    test("picked members show the 6 align, 2 distribute and Tidy up buttons in the inspector, no press first; a press aligns", () => {
        const host = mount(undefined, undefined, 200)
        selectPaths(P1, P2, P3)
        expectElement("frame-inspector-align").toBeInsideOf("frame-inspector-panel-vf1")
        for (const id of ["left", "hcenter", "right", "top", "vcenter", "bottom", "distribute-h", "distribute-v", "tidy"]) {
            expectElement(`vector-align-${id}`).toBeVisible()
            expectElement(`vector-align-${id}`).toBeInsideOf("frame-inspector-align")
        }
        click("vector-align-top")
        flushAll()
        for (const id of ["p1", "p2", "p3"]) expect(liveBox(host, id).minY).toBe(140)
        click("vector-align-distribute-h")
        flushAll()
        expect(liveBox(host, "p2").minX).toBe(255)
    })

    test("the section lays out clean: six aligns, then distribute and Tidy up under them", () => {
        mount()
        selectPaths(P1, P2)
        expect(auditLayout("frame-inspector-align").filter(i => i.severity === "error")).toHaveLength(0)
        const left = getRect("vector-align-left"), bottom = getRect("vector-align-bottom")
        const dh = getRect("vector-align-distribute-h"), tidy = getRect("vector-align-tidy")
        expect(left.height).toBe(26)
        expect(Math.abs(left.y - bottom.y)).toBeLessThanOrEqual(0.5)
        // The second row starts under the first, a row gap below.
        expect(Math.abs(dh.x - left.x)).toBeLessThanOrEqual(0.5)
        expect(dh.y).toBeGreaterThan(left.y + left.height)
        expect(Math.abs(tidy.y - dh.y)).toBeLessThanOrEqual(0.5)
        for (const id of ["bottom", "distribute-v", "tidy"]) expectElement(`vector-align-${id}`).toBeInsideOf("frame-inspector-align")
    })

    test("a loose path (no Frame) gets no Align chip on its bar", () => {
        // Right of the inspector that P1's pick puts right of the Frame.
        const loose = { ...rect("q1", 850, 500, 60, 60) }
        delete (loose as { frameId?: string }).frameId
        mount([P1, loose])
        // The liveness half: a Frame member does get Align, in the inspector.
        selectPaths(P1)
        expectElement("frame-inspector-align").toBeVisible()
        selectPaths(loose)
        expectElement("vector-style-toolbar").toBeVisible()
        expect(elementExists("vector-fmt-align")).toBe(false)
        expect(elementExists("frame-inspector-align")).toBe(false)
    })
})
