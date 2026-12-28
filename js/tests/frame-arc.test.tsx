// Ellipse arcs on the board (Figma's Arc tool, vector/arc.ts): the Ellipse
// tool draws an ellipse with an arc, the Arc fields under Transform type
// Start, Sweep and Ratio, and the dots on the board drag them, each one undo
// entry; a resize keeps the arc; a point edit leaves a plain path. The
// geometry is pinned in vector-arc.test.tsx.

import React from "react"
import {
    describe, test, expect, mountTestHarness, flushAll, click, type, pressKey, clearInput, elementExists, getText, pointerSequence,
    getRect, primaryModifier,
} from "./framework"
import { showFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorGroup } from "../src/graph-model"
import { arcAnchors, ellipseAnchors, fitEllipseFrame, FULL_ELLIPSE_ARC, rectAnchors } from "../src/vector"
import { restDrawnAnchors } from "../src/pipeline-core"
import type { EllipseArc } from "../src/graph-model"

const deg = (d: number) => d * Math.PI / 180
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps

function frame(id: string, x: number, y: number, w: number, h: number): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: w, height: h, label: "Frame",
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        params: { width: w, height: h, clipContents: false },
    }
}

/** A red disc of radius 80 about (250, 250), as the Ellipse tool makes it. */
const disc = (): VectorPath => ({
    id: "e1", anchors: ellipseAnchors(250, 250, 80, 80), closed: true,
    style: { fill: "#ff0000", stroke: "#000000", strokeWidth: 2 }, frameId: "vf1", arc: { ...FULL_ELLIPSE_ARC },
})

interface Board { log: NodeGraphAction[]; graph: () => Graph; undo: () => void }

function mount(paths: VectorPath[], tool: "pointer" | "ellipse" = "pointer", groups?: VectorGroup[]): Board {
    const board: Board = { log: [], graph: () => ({ nodes: [], connections: [] }), undo: () => {} }
    function RoundTrip() {
        const { graph, handleAction, actionLog, undo } = useGraphActions({
            nodes: [frame("vf1", 100, 100, 300, 300)], connections: [], annotations: { strokes: [], paths, ...(groups ? { groups } : {}) },
        })
        board.graph = () => graph
        board.undo = undo
        return (
            <NodeGraphTestWrapper
                initialGraph={graph}
                actionLog={actionLog}
                onAction={(a: NodeGraphAction) => { board.log.push(a); handleAction(a) }}
                activeDesignTool={tool}
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />
        )
    }
    // Tall enough for the Contents panel's member fields (W and H above the arc).
    magerie.setWindowSize?.(1100, 900)
    mountTestHarness(<RoundTrip />)
    flushAll()
    return board
}

function tapAt(x: number, y: number) {
    pointerSequence([{ type: "down", x, y }, { type: "up", x, y }])
}

/** Select, then open the Frame's Contents tab, where the fields are. */
function selectAt(x: number, y: number) {
    tapAt(x, y)
    showFrameContents()
    flushAll()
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

/** The disc made into `arc`, as its fields would leave it. */
const discArc = (arc: EllipseArc, rotation?: number): VectorPath => {
    const made = arcAnchors({ cx: 250, cy: 250, rx: 80, ry: 80 }, arc)
    return { ...disc(), anchors: made.anchors, closed: made.closed, arc, ...(rotation ? { rotation } : {}) }
}

/** The disc's rim at `t` degrees, `r` out from (250, 250). */
const rim = (t: number, r = 80) => ({ x: 250 + r * Math.cos(deg(t)), y: 250 + r * Math.sin(deg(t)) })

/** A drag in a few steps; `hold` leaves the button down. */
function dragFrom(from: { x: number; y: number }, to: { x: number; y: number }, opts: { modifiers?: number; hold?: boolean } = {}) {
    const steps = [0.25, 0.5, 0.75, 1].map(k => ({ type: "move" as const, x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, ...(opts.modifiers ? { modifiers: opts.modifiers } : {}) }))
    pointerSequence([{ type: "down", x: from.x, y: from.y }, ...steps, ...(opts.hold ? [] : [{ type: "up" as const, x: to.x, y: to.y }])])
}

const stored = (b: Board, id = "e1") => b.graph().annotations!.paths!.find(p => p.id === id)!
const arcWrites = (b: Board) => b.log.filter(a => a.type === "setVectorPathArc")

describe("frame arc - the Ellipse tool", () => {
    test("an ellipse drawn with O carries a full arc", () => {
        const b = mount([], "ellipse")
        pointerSequence([
            { type: "down", x: 150, y: 150 },
            { type: "move", x: 200, y: 200 },
            { type: "move", x: 250, y: 230 },
            { type: "up", x: 250, y: 230 },
        ])
        const add = b.log.find((a): a is Extract<NodeGraphAction, { type: "addVectorPath" }> => a.type === "addVectorPath")
        expect(add).toBeTruthy()
        expect(add!.path.arc).toEqual(FULL_ELLIPSE_ARC)
    })
})

describe("frame arc - the Arc fields", () => {
    test("a selected ellipse shows Start 0°, Sweep 360°, Ratio 0%", () => {
        mount([disc()])
        selectAt(250, 250)
        expect(elementExists("frame-member-fields-vf1")).toBe(true)
        expect(getText("frame-arc-start-vf1")).toBe("0°")
        expect(getText("frame-arc-sweep-vf1")).toBe("360°")
        expect(getText("frame-arc-ratio-vf1")).toBe("0%")
    })

    test("typing Sweep 60 makes an exact 60° pie, one undo entry", () => {
        const b = mount([disc()])
        selectAt(250, 250)
        typeField("frame-arc-sweep-vf1", "60")
        expect(arcWrites(b)).toHaveLength(1)
        const p = stored(b)
        expect(p.arc).toEqual({ start: 0, sweep: 60, ratio: 0 })
        expect(p.closed).toBe(true)
        // The pie: the centre, then the rim from 0° to 60°.
        expect(near(p.anchors[0].x, 250) && near(p.anchors[0].y, 250)).toBe(true)
        const end = p.anchors[p.anchors.length - 1]
        expect(near(end.x, 250 + 80 * Math.cos(deg(60))) && near(end.y, 250 + 80 * Math.sin(deg(60)))).toBe(true)
        expect(getText("frame-arc-sweep-vf1")).toBe("60°")
        b.undo()
        flushAll()
        expect(stored(b).arc).toEqual(FULL_ELLIPSE_ARC)
        expect(stored(b).anchors).toHaveLength(4)
    })

    test("Ratio 100% is the open arc alone", () => {
        const b = mount([disc()])
        selectAt(250, 250)
        typeField("frame-arc-sweep-vf1", "60")
        typeField("frame-arc-ratio-vf1", "100")
        const p = stored(b)
        expect(p.closed).toBe(false)
        expect(p.anchors).toHaveLength(5)
        expect(getText("frame-arc-ratio-vf1")).toBe("100%")
    })

    test("Sweep takes a percent of the turn: 50% is 180°", () => {
        const b = mount([disc()])
        selectAt(250, 250)
        typeField("frame-arc-sweep-vf1", "50%")
        expect(stored(b).arc!.sweep).toBe(180)
    })

    test("Start turns the arc: Start 90 starts it at the bottom", () => {
        const b = mount([disc()])
        selectAt(250, 250)
        typeField("frame-arc-sweep-vf1", "60")
        typeField("frame-arc-start-vf1", "90")
        const rim0 = stored(b).anchors[1]
        expect(near(rim0.x, 250) && near(rim0.y, 330)).toBe(true)
    })

    test("held out: a rectangle has no Arc fields", () => {
        mount([{ id: "r1", anchors: rectAnchors(200, 200, 100, 100), closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }])
        selectAt(250, 250)
        // Liveness: the Transform fields are up.
        expect(elementExists("frame-member-fields-vf1")).toBe(true)
        expect(elementExists("frame-arc-sweep-vf1")).toBe(false)
    })
})

describe("frame arc - through edits", () => {
    // The keys go to the board, so the fields open only at the end.
    test("a point dragged off the ellipse leaves a plain path: no Arc fields", () => {
        const b = mount([disc()])
        tapAt(250, 250)
        // Points open (Enter), then the right point dragged out.
        pressKey("Enter", "Enter")
        flushAll()
        pointerSequence([
            { type: "down", x: 330, y: 250 },
            { type: "move", x: 345, y: 250 },
            { type: "move", x: 360, y: 250 },
            { type: "up", x: 360, y: 250 },
        ])
        pressKey("Escape", "Escape")
        flushAll()
        // Liveness: the point really moved.
        expect(stored(b).anchors.some(a => Math.abs(a.x - 360) < 1e-6)).toBe(true)
        selectAt(250, 250)
        expect(elementExists("frame-member-fields-vf1")).toBe(true)
        expect(elementExists("frame-arc-sweep-vf1")).toBe(false)
    })

    test("Enter then Escape keeps the arc", () => {
        mount([disc()])
        tapAt(250, 250)
        pressKey("Enter", "Enter")
        flushAll()
        pressKey("Escape", "Escape")
        flushAll()
        selectAt(250, 250)
        expect(getText("frame-arc-sweep-vf1")).toBe("360°")
    })
})

describe("frame arc - the dots on the board", () => {
    // A full disc: Sweep's dot sits 10 px inside the rim at 0°, Ratio's at the centre.
    test("Sweep's dot dragged to 60° makes a 60° pie, one undo entry, a pill while it moves", () => {
        const b = mount([disc()])
        tapAt(250, 250)
        expect(elementExists("frame-arc-handle-end")).toBe(true)
        expect(elementExists("frame-arc-handle-start")).toBe(false)
        dragFrom({ x: 320, y: 250 }, rim(60), { hold: true })
        expect(getText("frame-arc-pill-label")).toBe("Sweep 60°")
        pointerSequence([{ type: "up", x: rim(60).x, y: rim(60).y }])
        expect(arcWrites(b)).toHaveLength(1)
        const p = stored(b)
        // The pointer lands to a float's precision, not exactly on 60°.
        expect(near(p.arc!.sweep, 60, 0.05) && p.arc!.start === 0 && p.arc!.ratio === 0).toBe(true)
        expect(p.anchors).toHaveLength(6)
        expect(elementExists("frame-arc-pill")).toBe(false)
        b.undo()
        flushAll()
        expect(stored(b).arc).toEqual(FULL_ELLIPSE_ARC)
        expect(stored(b).anchors).toHaveLength(4)
    })

    test("an end near a quarter turn snaps to it; Shift steps 15°", () => {
        const b = mount([disc()])
        tapAt(250, 250)
        dragFrom({ x: 320, y: 250 }, rim(88))
        expect(stored(b).arc!.sweep).toBe(90)
        // Held out: from that pie's end, Shift lands 52° on 45°.
        dragFrom(rim(90, 70), rim(52), { modifiers: magerie.Modifier.Shift })
        expect(stored(b).arc!.sweep).toBe(45)
    })

    test("Start's dot moves the start; the end stays", () => {
        const b = mount([discArc({ start: 0, sweep: 90, ratio: 0 })])
        tapAt(270, 270)
        expect(elementExists("frame-arc-handle-start")).toBe(true)
        dragFrom({ x: 320, y: 250 }, rim(30))
        const a = stored(b).arc!
        expect(near(a.start, 30, 0.05) && near(a.sweep, 60, 0.05)).toBe(true)
        const end = stored(b).anchors[5]
        expect(near(end.x, 250, 1e-6) && near(end.y, 330, 1e-6)).toBe(true)
    })

    test("Ratio's dot drags out from the centre: half way is a ring", () => {
        const b = mount([disc()])
        tapAt(290, 250)
        // A full turn's middle is at 180°: out to the left.
        dragFrom({ x: 250, y: 250 }, { x: 210, y: 250 })
        const p = stored(b)
        expect(near(p.arc!.ratio, 0.5, 1e-6)).toBe(true)
        expect(p.anchors).toHaveLength(8)
        expect(arcWrites(b)).toHaveLength(1)
    })

    test("held out: a turned disc's end lands under the pointer", () => {
        const b = mount([disc()].map(p => ({ ...p, rotation: deg(30) })))
        tapAt(250, 250)
        // Drawn, the 0° point is at 30°; drag it to the drawn 120°.
        dragFrom(rim(30, 70), rim(120))
        const p = stored(b)
        expect(near(p.arc!.sweep, 90, 1e-6)).toBe(true)
        const drawn = restDrawnAnchors(p)
        const end = drawn[drawn.length - 1]
        expect(near(end.x, rim(120).x, 1e-6) && near(end.y, rim(120).y, 1e-6)).toBe(true)
    })

    test("a resize along an edge keeps the arc and its dots", () => {
        // The bottom half: its box runs 170..330 by 250..330.
        const b = mount([discArc({ start: 0, sweep: 180, ratio: 0 })])
        tapAt(250, 290)
        expect(elementExists("frame-arc-handle-end")).toBe(true)
        dragFrom({ x: 330, y: 290 }, { x: 370, y: 290 })
        const p = stored(b)
        // Liveness: the box really resized.
        expect(Math.max(...p.anchors.map(a => a.x))).toBeGreaterThan(360)
        const f = fitEllipseFrame(p.anchors, p.arc!)
        expect(f).not.toBe(null)
        expect(near(f!.rx, 100, 1e-6) && near(f!.ry, 80, 1e-6)).toBe(true)
        expect(elementExists("frame-arc-handle-end")).toBe(true)
    })

    test("held out: no dots on a rectangle", () => {
        mount([{ id: "r1", anchors: rectAnchors(200, 200, 100, 100), closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }])
        tapAt(250, 250)
        // Liveness: it is selected, its box is up.
        expect(elementExists("lasso-transform-handle-edge-right")).toBe(true)
        expect(elementExists("frame-arc-handles")).toBe(false)
    })

    test("held out: Enter opens the points and the dots go", () => {
        mount([disc()])
        tapAt(250, 250)
        expect(elementExists("frame-arc-handles")).toBe(true)
        pressKey("Enter", "Enter")
        flushAll()
        expect(elementExists("frame-arc-handles")).toBe(false)
        pressKey("Escape", "Escape")
        flushAll()
        expect(elementExists("frame-arc-handles")).toBe(true)
    })
})

// The dots draw through the ellipse's groups, as the ellipse does (they used
// to draw where the ellipse would be without them). The Ratio dot sits on the
// line from the centre to the arc's middle, as drawn; under a group that sizes
// x and y unevenly that line's drawn direction is not its stored one, so the
// pointer's nearest point is found where it is drawn. The dot stays at the
// point of its line nearest the pointer, to the pixel (its view sits on whole
// pixels), at every step of a drag.
describe("frame arc - the Ratio dot stays under the pointer through a group", () => {
    interface Case { name: string; scale: { x: number; y: number }; rotation: number; arc: EllipseArc }
    const cases: Case[] = [
        { name: "a 2:1 group, a quarter pie", scale: { x: 2, y: 1 }, rotation: 0, arc: { start: 0, sweep: 90, ratio: 0.5 } },
        { name: "a 1:2.5 group, 200° from 30°", scale: { x: 1, y: 2.5 }, rotation: 0, arc: { start: 30, sweep: 200, ratio: 0.5 } },
        { name: "a 2:1 group turned 30°, a full ring", scale: { x: 2, y: 1 }, rotation: deg(30), arc: { start: 0, sweep: 360, ratio: 0.5 } },
        { name: "an even group turned 20°, a mirrored sweep", scale: { x: 1.5, y: 1.5 }, rotation: deg(20), arc: { start: 120, sweep: -100, ratio: 0.5 } },
        { name: "held out: a group that moves nothing", scale: { x: 1, y: 1 }, rotation: 0, arc: { start: 0, sweep: 90, ratio: 0.5 } },
    ]
    // The group turns and sizes about the disc's centre: Frame-local (150, 150), world (250, 250).
    const P = { x: 250, y: 250 }
    const drawnAt = (c: Case, x: number, y: number) => {
        const cos = Math.cos(c.rotation), sin = Math.sin(c.rotation)
        const sx = (x - P.x) * c.scale.x, sy = (y - P.y) * c.scale.y
        return { x: P.x + cos * sx - sin * sy, y: P.y + sin * sx + cos * sy }
    }
    const dotAt = () => {
        const r = getRect("frame-arc-handle-ratio")
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    }
    /** The point of segment a-b nearest p. */
    const nearestOn = (a: { x: number; y: number }, b: { x: number; y: number }, p: { x: number; y: number }) => {
        const vx = b.x - a.x, vy = b.y - a.y
        const k = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / (vx * vx + vy * vy)))
        return { x: a.x + vx * k, y: a.y + vy * k }
    }

    for (const c of cases) {
        test(`${c.name}: the dot is the nearest point of its line at every step; one undo entry`, () => {
            const g1: VectorGroup = {
                id: "g1", frameId: "vf1", order: 0,
                transform: { pivot: { x: 150, y: 150 }, translate: { x: 0, y: 0 }, scale: c.scale, rotation: c.rotation, opacity: 1 },
            }
            const b = mount([{ ...discArc(c.arc), parentId: "g1" }], "pointer", [g1])
            // Cmd+Shift takes the grouped member itself (#993), on its fill
            // three quarters out along the arc's middle.
            const midT = c.arc.start + c.arc.sweep / 2
            const onFill = drawnAt(c, rim(midT, 60).x, rim(midT, 60).y)
            const modifiers = magerie.Modifier.Shift | primaryModifier()
            pointerSequence([{ type: "down", x: onFill.x, y: onFill.y, modifiers }, { type: "up", x: onFill.x, y: onFill.y, modifiers }])
            flushAll()
            expect(elementExists("frame-arc-handle-ratio")).toBe(true)

            const centre = drawnAt(c, P.x, P.y)
            const end = drawnAt(c, rim(midT).x, rim(midT).y)
            // Liveness: the dot is drawn where the group puts ratio 0.5.
            const start = dotAt()
            const atHalf = drawnAt(c, rim(midT, 40).x, rim(midT, 40).y)
            expect(Math.hypot(start.x - atHalf.x, start.y - atHalf.y)).toBeLessThanOrEqual(1)

            const vx = end.x - centre.x, vy = end.y - centre.y, len = Math.hypot(vx, vy)
            const across = { x: -vy / len, y: vx / len }
            const targets = [
                { x: start.x + across.x * 40, y: start.y + across.y * 40 },
                { x: start.x - across.x * 30 + vx / len * 15, y: start.y - across.y * 30 + vy / len * 15 },
                { x: centre.x + vx * 0.2 + 25, y: centre.y + vy * 0.2 - 35 },
                { x: centre.x + vx * 1.3, y: centre.y + vy * 1.3 },
                { x: centre.x - vx * 0.2 + across.x * 10, y: centre.y - vy * 0.2 + across.y * 10 },
            ]
            pointerSequence([{ type: "down", x: start.x, y: start.y }])
            for (const t of targets) {
                pointerSequence([{ type: "move", x: t.x, y: t.y }])
                flushAll()
                const want = nearestOn(centre, end, t), got = dotAt()
                const off = Math.hypot(got.x - want.x, got.y - want.y)
                if (off > 1) console.log(`[arc-ratio] ${c.name}: pointer (${t.x.toFixed(1)}, ${t.y.toFixed(1)}) dot (${got.x.toFixed(1)}, ${got.y.toFixed(1)}) want (${want.x.toFixed(1)}, ${want.y.toFixed(1)})`)
                expect(off).toBeLessThanOrEqual(1)
            }
            const last = targets[targets.length - 1]
            pointerSequence([{ type: "up", x: last.x, y: last.y }])
            expect(arcWrites(b)).toHaveLength(1)
        })
    }
})
