// Move snapping on every move path, real 8-step drags on a Frame holding a
// loose shape, a two-shape group, an image and a text. The bug:
// select-then-drag, a mixed selection and an entered group never snapped.
// Each drag ends 1-2 units off the Frame centre: the guide shows, the box
// lands on it. frame-select-e2e's mixed drags run with snapping off.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 400: centre world (300, 300), Frame-space (200, 200).

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, primaryModifier, pointerSequence } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../src/graph-model"
import { PlaybackStore } from "../src/pipeline"

const SHIFT = magerie.Modifier.Shift

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 400, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 400 },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number, order: number, parentId?: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true, order,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", ...(parentId ? { parentId } : {}),
    }
}

// p1 50 sq loose at (120, 120); g1: p2 (380, 140), p3 (380, 200), 40 sq;
// i1 60 sq at (140, 400); t1 at (250, 300), inside every union below (its
// width is per-platform, so it is never a target).
const G1: VectorGroup = { id: "g1", frameId: "vf1", order: 1 }
const P1 = rect("p1", 120, 120, 50, 50, 0)
const GROUPED = [rect("p2", 380, 140, 40, 40, 0, "g1"), rect("p3", 380, 200, 40, 40, 1, "g1")]
const I1: FrameImageElement = { id: "i1", frameId: "vf1", x: 140, y: 400, width: 60, height: 60, source: { kind: "node", nodeId: "src1" }, order: 2 }
const T1: TextObject = { id: "t1", x: 250, y: 300, text: "Hi", fontFamily: "Helvetica", fontSize: 24, color: "#000000", frameId: "vf1", order: 3 }

function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

interface Host { graph: Graph }
function RoundTrip({ initial, host }: { initial: Graph; host: { current: Host } }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.current.graph = graph
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            playbackStore={texturedStore()}
        />
    )
}

function mount(paths: VectorPath[], groups: VectorGroup[] = [], images: FrameImageElement[] = [], texts: TextObject[] = []): { current: Host } {
    const host: { current: Host } = { current: { graph: { nodes: [], connections: [] } } }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={{ nodes: [frame()], connections: [], annotations: { strokes: [], paths, groups, images, texts } }} host={host} />)
    flushAll()
    hideFrameContents()
    return host
}

const many = () => mount([P1, ...GROUPED], [G1], [I1])

const tap = (x: number, y: number, modifiers = 0) => {
    const mods = modifiers || undefined
    pointerSequence([{ type: "down", x, y, modifiers: mods }, { type: "up", x, y, modifiers: mods }])
}

/** True when a Frame centre guide showed on the way. */
function drag(x: number, y: number, dx: number, dy: number): boolean {
    let guide = false
    pointerSequence([{ type: "down", x, y }])
    for (let i = 1; i <= 8; i++) {
        pointerSequence([{ type: "move", x: x + (dx * i) / 8, y: y + (dy * i) / 8 }])
        guide = guide || elementExists("frame-snap-guide-x-200") || elementExists("frame-snap-guide-y-200")
    }
    pointerSequence([{ type: "up", x: x + dx, y: y + dy }])
    return guide
}

const r2 = (v: number) => Math.round(v * 100) / 100

/** Stored min of the paths, plus their group's rest translate. */
function minOf(host: { current: Host }, ids: string[]): { x: number; y: number } {
    const ps = (host.current.graph.annotations?.paths ?? []).filter(p => ids.includes(p.id))
    const gs = host.current.graph.annotations?.groups ?? []
    const t = (p: VectorPath) => gs.find(g => g.id === p.parentId)?.transform?.translate ?? { x: 0, y: 0 }
    return {
        x: r2(Math.min(...ps.flatMap(p => p.anchors.map(a => a.x + t(p).x)))),
        y: r2(Math.min(...ps.flatMap(p => p.anchors.map(a => a.y + t(p).y)))),
    }
}

/** Where each moved member landed: i1 and t1 as stored, g1 as minOf. */
const landed = (host: { current: Host }) => {
    const a = host.current.graph.annotations!
    const i = a.images!.find(e => e.id === "i1")!
    const t = a.texts!.find(e => e.id === "t1")!
    return { i1: { x: r2(i.x), y: r2(i.y) }, t1: { x: r2(t.x), y: r2(t.y) }, g1: minOf(host, ["p2", "p3"]) }
}

// From the empty board right of the Frame, up-left over i1, t1 and p3: g1 is
// touched through p3, p1 never is.
function marquee() {
    pointerSequence([{ type: "down", x: 530, y: 470 }])
    for (let i = 1; i <= 4; i++) pointerSequence([{ type: "move", x: 530 - (380 * i) / 4, y: 470 - (240 * i) / 4 }])
    pointerSequence([{ type: "up", x: 150, y: 230 }])
}

// p1 by (153.4, 157.2): centre 1.6 / 2.2 off, lands at (275, 275).
describe("frame snap sweep - a loose shape", () => {
    test("alone, press-drag", () => {
        const host = mount([P1])
        expect({ guide: drag(145, 145, 153.4, 157.2), at: minOf(host, ["p1"]) }).toEqual({ guide: true, at: { x: 275, y: 275 } })
    })
    test("beside others, press-drag", () => {
        const host = many()
        expect({ guide: drag(145, 145, 153.4, 157.2), at: minOf(host, ["p1"]) }).toEqual({ guide: true, at: { x: 275, y: 275 } })
    })
    test("alone, click then drag (its box up)", () => {
        const host = mount([P1])
        tap(145, 145)
        expect({ guide: drag(145, 145, 153.4, 157.2), at: minOf(host, ["p1"]) }).toEqual({ guide: true, at: { x: 275, y: 275 } })
    })
    test("beside others, click then drag (its box up)", () => {
        const host = many()
        tap(145, 145)
        expect({ guide: drag(145, 145, 153.4, 157.2), at: minOf(host, ["p1"]) }).toEqual({ guide: true, at: { x: 275, y: 275 } })
    })
})

// g1's box (380..420, 140..240) by (-98.7, 108.3): lands with min (280, 250).
describe("frame snap sweep - a group", () => {
    test("press-drag a grouped shape", () => {
        const host = many()
        expect({ guide: drag(400, 160, -98.7, 108.3), at: minOf(host, ["p2", "p3"]) }).toEqual({ guide: true, at: { x: 280, y: 250 } })
    })
    test("click the group, then drag", () => {
        const host = many()
        tap(400, 160)
        expect({ guide: drag(400, 160, -98.7, 108.3), at: minOf(host, ["p2", "p3"]) }).toEqual({ guide: true, at: { x: 280, y: 250 } })
    })
    // p3 alone (380..420, 200..240) by (-98.8, 81.9): lands at (280, 280).
    test("inside the entered group (double-click), drag a shape", () => {
        const host = many()
        tap(400, 220)
        tap(400, 220)
        expect(elementExists("vector-path-selection-p3")).toBe(true)
        expect({ guide: drag(400, 220, -98.8, 81.9), at: minOf(host, ["p3"]) }).toEqual({ guide: true, at: { x: 280, y: 280 } })
    })
})

// The union box snaps, whichever member leads.
describe("frame snap sweep - a mixed selection", () => {
    // p1 + g1: union (120..420, 120..240) by (31.4, 118.4): p1 lands at (150, 240).
    test("a shape and a group, drag the shape", () => {
        const host = many()
        tap(145, 145)
        tap(400, 160, SHIFT)
        expect({ guide: drag(145, 145, 31.4, 118.4), at: minOf(host, ["p1"]) }).toEqual({ guide: true, at: { x: 150, y: 240 } })
    })
    test("a shape and a group, drag a member of the group", () => {
        const host = many()
        tap(145, 145)
        tap(400, 160, SHIFT)
        expect({ guide: drag(400, 160, 31.4, 118.4), at: minOf(host, ["p1"]) }).toEqual({ guide: true, at: { x: 150, y: 240 } })
    })
    // The marquee's i1 + t1 + g1: union (140..420, 140..460) by (21.3, 1.4)
    // snaps by (20, 0).
    const MOVED = { i1: { x: 160, y: 400 }, t1: { x: 270, y: 300 }, g1: { x: 400, y: 140 } }
    test("an image, a text and a group, drag the image", () => {
        const host = mount([P1, ...GROUPED], [G1], [I1], [T1])
        marquee()
        expect({ guide: drag(170, 430, 21.3, 1.4), ...landed(host) }).toEqual({ guide: true, ...MOVED })
    })
    test("an image, a text and a group, drag a member of the group", () => {
        const host = mount([P1, ...GROUPED], [G1], [I1], [T1])
        marquee()
        expect({ guide: drag(400, 160, 21.3, 1.4), ...landed(host) }).toEqual({ guide: true, ...MOVED })
    })
    // gs scales 2x about world (250, 150): q stored (250..270, 150..170) draws
    // (250..290, 150..190). p1 + q: union (120..290, 120..190) by (96.3, 143.6)
    // snaps to (95, 145); q's stored move is half that.
    test("a shape and a member of a scaled group, drag the shape", () => {
        const gs: VectorGroup = {
            id: "gs", frameId: "vf1", order: 1,
            transform: { pivot: { x: 150, y: 50 }, translate: { x: 0, y: 0 }, scale: { x: 2, y: 2 }, rotation: 0, opacity: 1 },
        }
        const host = mount([P1, rect("q", 250, 150, 20, 20, 0, "gs")], [gs])
        tap(145, 145)
        tap(260, 160, SHIFT | primaryModifier())
        const guide = drag(145, 145, 96.3, 143.6)
        const q = (host.current.graph.annotations?.paths ?? []).find(p => p.id === "q")!
        expect({ guide, p1: minOf(host, ["p1"]), q: { x: r2(Math.min(...q.anchors.map(a => a.x))), y: r2(Math.min(...q.anchors.map(a => a.y))) } })
            .toEqual({ guide: true, p1: { x: 215, y: 265 }, q: { x: 297.5, y: 222.5 } })
    })
})
