// Arc keys on the board (docs/frame-arc-design.md, phase 2): in Keyframes a
// typed Start, Sweep or Ratio, or a dot's drag, keys the arc at the playhead
// (THE RULE), the board draws the arc the keys give at the playhead, and the
// Lottie export holds one shape per frame. The channel and the pose are in
// vector-arc-keys.test.tsx.

import React from "react"
import {
    describe, test, expect, mountTestHarness, flushAll, click, type, pressKey, clearInput, elementExists, getText, pointerSequence, pixelAt,
} from "./framework"
import { showFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { EllipseArc, Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { FrameKeyframes, MemberKeyTracks } from "../src/node-types"
import { arcAnchors } from "../src/vector"
import { exportLottie } from "../src/lottie"

const deg = (d: number) => d * Math.PI / 180
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps
const LINEAR = { kind: "linear" } as const

function frame(keyframes: FrameKeyframes): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 300, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 300, height: 300, clipContents: false, animationMode: "keyframes", keyframes },
    }
}

/** A red pie of radius 80 about (250, 250), made with its Arc fields. */
function pie(arc: EllipseArc = { start: 0, sweep: 60, ratio: 0 }): VectorPath {
    const made = arcAnchors({ cx: 250, cy: 250, rx: 80, ry: 80 }, arc)
    return { id: "e1", anchors: made.anchors, closed: made.closed, arc, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }
}

const SWEEP_60_300: MemberKeyTracks = {
    arc: [{ t: 0, v: { start: 0, sweep: 60, ratio: 0 }, ease: LINEAR }, { t: 1, v: { start: 0, sweep: 300, ratio: 0 } }],
}

interface Board { log: NodeGraphAction[]; graph: () => Graph; undo: () => void }

function mount(tracks: Record<string, MemberKeyTracks>, playhead: number, path = pie()): Board {
    const board: Board = { log: [], graph: () => ({ nodes: [], connections: [] }), undo: () => {} }
    function RoundTrip() {
        const { graph, handleAction, actionLog, undo } = useGraphActions({
            nodes: [frame({ tracks, playhead })], connections: [], annotations: { strokes: [], paths: [path] },
        })
        board.graph = () => graph
        board.undo = undo
        return (
            <NodeGraphTestWrapper
                initialGraph={graph}
                actionLog={actionLog}
                onAction={(a: NodeGraphAction) => { board.log.push(a); handleAction(a) }}
                activeDesignTool="pointer"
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

/** The pie's rim at `t` degrees, `r` out from (250, 250). */
const rim = (t: number, r = 80) => ({ x: 250 + r * Math.cos(deg(t)), y: 250 + r * Math.sin(deg(t)) })

function tapAt(p: { x: number; y: number }) {
    pointerSequence([{ type: "down", x: p.x, y: p.y }, { type: "up", x: p.x, y: p.y }])
}

/** Select inside the pie's first 60°, then open the Frame's Contents tab. */
function selectPie() {
    tapAt(rim(30, 40))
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

function red(p: { x: number; y: number }): boolean {
    const c = pixelAt(Math.round(p.x), Math.round(p.y))
    return c.r > 200 && c.g < 80 && c.b < 80
}

const params = (b: Board) => b.graph().nodes.find(n => n.id === "vf1")!.params as unknown as { keyframes: FrameKeyframes }
const arcKeys = (b: Board) => params(b).keyframes.tracks.e1?.arc
const stored = (b: Board) => b.graph().annotations!.paths!.find(p => p.id === "e1")!

describe("frame arc keys - the board draws the keyed arc", () => {
    test("a Sweep key from 60 to 300 draws a half pie half way", () => {
        mount({ e1: SWEEP_60_300 }, 0.5)
        // Inside 0..180, outside 0..60: on only because the sweep reached 180.
        expect(red(rim(135, 50))).toBe(true)
        // Held out: past 180, still off.
        expect(red(rim(250, 50))).toBe(false)
        // Liveness for the probe: the first 60° are drawn.
        expect(red(rim(30, 50))).toBe(true)
    })

    test("at the first key it is the 60° pie", () => {
        mount({ e1: SWEEP_60_300 }, 0)
        expect(red(rim(30, 50))).toBe(true)
        expect(red(rim(135, 50))).toBe(false)
    })
})

describe("frame arc keys - the fields key at the playhead", () => {
    test("Sweep typed with the playhead at 1 keys 60 at 0 and 300 at 1; the design keeps 60", () => {
        const b = mount({}, 1)
        selectPie()
        expect(getText("frame-arc-sweep-vf1")).toBe("60°")
        typeField("frame-arc-sweep-vf1", "300")
        const keys = arcKeys(b)!
        expect(keys.map(k => k.t)).toEqual([0, 1])
        expect(keys[0].v).toEqual({ start: 0, sweep: 60, ratio: 0 })
        expect(keys[1].v).toEqual({ start: 0, sweep: 300, ratio: 0 })
        expect(stored(b).arc).toEqual({ start: 0, sweep: 60, ratio: 0 })
        expect(b.log.filter(a => a.type === "setVectorPathArc")).toHaveLength(0)
        expect(getText("frame-arc-sweep-vf1")).toBe("300°")
    })

    test("the fields read the arc at the playhead: 180° half way", () => {
        mount({ e1: SWEEP_60_300 }, 0.5)
        selectPie()
        expect(getText("frame-arc-sweep-vf1")).toBe("180°")
    })

    test("held out: at 0 with no arc keys a typed Sweep edits the design", () => {
        const b = mount({}, 0)
        selectPie()
        typeField("frame-arc-sweep-vf1", "90")
        expect(stored(b).arc!.sweep).toBe(90)
        expect(arcKeys(b)).toBe(undefined)
    })
})

describe("frame arc keys - the dots key at the playhead", () => {
    test("Sweep's dot dragged at 1 moves the key there, one undo entry", () => {
        const b = mount({ e1: SWEEP_60_300 }, 1)
        tapAt(rim(30, 40))
        expect(elementExists("frame-arc-handle-end")).toBe(true)
        // Its dot sits 10 px inside the rim at 300°.
        const from = rim(300, 70), to = rim(270)
        pointerSequence([
            { type: "down", x: from.x, y: from.y },
            ...[0.25, 0.5, 0.75, 1].map(k => ({ type: "move" as const, x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k })),
            { type: "up", x: to.x, y: to.y },
        ])
        const keys = arcKeys(b)!
        expect(keys).toHaveLength(2)
        expect(keys[1].v.sweep).toBe(270)
        expect(stored(b).arc!.sweep).toBe(60)
        b.undo()
        flushAll()
        expect(arcKeys(b)![1].v.sweep).toBe(300)
    })

    test("held out: a Position key moves the pie, so no dots; the fields still key", () => {
        mount({ e1: { ...SWEEP_60_300, translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 0, y: 0 } }] } }, 1)
        selectPie()
        expect(getText("frame-arc-sweep-vf1")).toBe("300°")
        expect(elementExists("frame-arc-handles")).toBe(false)
    })
})

describe("frame arc keys - Lottie", () => {
    test("an animated arc is one held shape per frame, the end on the circle half way", () => {
        const p = pie()
        const out = exportLottie({
            name: "arc", width: 300, height: 300, pixelsPerUnit: 1, fps: 10, duration: 1,
            members: [{ id: "e1", anchors: p.anchors, closed: p.closed, style: p.style, arc: p.arc }],
            tracks: { e1: SWEEP_60_300 },
        })
        const sh = (out.anim.layers[0].shapes![0].it ?? []).filter(s => s.ty === "sh")
        expect(sh).toHaveLength(1)
        const ks = (sh[0] as unknown as { ks: { a: number; k: { t: number; h: number; s: { v: number[][] }[] }[] } }).ks
        expect(ks.a).toBe(1)
        expect(ks.k).toHaveLength(11)
        expect(ks.k.every(k => k.h === 1)).toBe(true)
        // Frame 5 of 10: Sweep 180, the rim's last point at (170, 250).
        const v = ks.k[5].s[0].v
        const end = v[v.length - 1]
        expect(near(end[0], 170, 1e-3) && near(end[1], 250, 1e-3)).toBe(true)
    })
})
