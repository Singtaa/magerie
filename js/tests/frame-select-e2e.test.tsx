// The marquee picks every Frame member kind it touches, a grouped one as its
// outermost group (Figma); Cmd picks the member itself. A selection that holds
// groups beside members moves as one: drag, nudge. Through the board's round
// trip: pointer / key -> board -> one undo entry -> the graph.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, pointerSequence, primaryModifier } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../src/graph-model"
import { PlaybackStore } from "../src/pipeline"

const CMD = primaryModifier()

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        // Snapping off: the moves land exactly.
        params: { width: 400, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number, parentId?: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", ...(parentId ? { parentId } : {}),
    }
}

// P1 loose; P2, P3 in G; I1 and T1 loose.
const G: VectorGroup = { id: "g1", frameId: "vf1", order: 1 }
const P1 = { ...rect("p1", 130, 140, 60, 60), order: 0 }
const P2 = { ...rect("p2", 230, 140, 40, 40, "g1"), order: 0 }
const P3 = { ...rect("p3", 290, 140, 40, 40, "g1"), order: 1 }
const I1: FrameImageElement = { id: "i1", frameId: "vf1", x: 300, y: 250, width: 60, height: 60, source: { kind: "node", nodeId: "src1" }, order: 2 }
const T1: TextObject = { id: "t1", x: 420, y: 160, text: "Hi", fontFamily: "Helvetica", fontSize: 24, color: "#000000", frameId: "vf1", order: 3 }

function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

interface Host { graph: Graph; undo: () => void; cursor: () => number }
function RoundTrip({ initial, host, store }: { initial: Graph; host: { current: Host | null }; store: PlaybackStore }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    host.current = { graph, undo, cursor: () => actionLog.getCursor() }
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            playbackStore={store}
        />
    )
}

function mount(group: VectorGroup = G, paths: VectorPath[] = [P1, P2, P3], groups: VectorGroup[] = [group]): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.setWindowSize(1100, 900)
    const annotations = { strokes: [], paths, groups, images: [I1], texts: [T1] }
    mountTestHarness(<RoundTrip initial={{ nodes: [frame()], connections: [], annotations }} host={host} store={texturedStore()} />)
    flushAll()
    hideFrameContents()
    return host
}

function marquee(x1: number, y1: number, x2: number, y2: number, modifiers = 0) {
    const mods = modifiers || undefined
    pointerSequence([{ type: "down", x: x1, y: y1, modifiers: mods }])
    for (let i = 1; i <= 4; i++) pointerSequence([{ type: "move", x: x1 + ((x2 - x1) * i) / 4, y: y1 + ((y2 - y1) * i) / 4, modifiers: mods }])
    pointerSequence([{ type: "up", x: x2, y: y2, modifiers: mods }])
}

function drag(x: number, y: number, dx: number, dy: number) {
    pointerSequence([{ type: "down", x, y }])
    for (let i = 1; i <= 4; i++) pointerSequence([{ type: "move", x: x + (dx * i) / 4, y: y + (dy * i) / 4 }])
    pointerSequence([{ type: "up", x: x + dx, y: y + dy }])
}

/** Each member's left / top edge, as stored. */
function at(host: { current: Host | null }): Record<string, { x: number; y: number }> {
    const a = host.current!.graph.annotations!
    const out: Record<string, { x: number; y: number }> = {}
    for (const p of a.paths ?? []) out[p.id] = { x: Math.min(...p.anchors.map(q => q.x)), y: Math.min(...p.anchors.map(q => q.y)) }
    for (const e of a.images ?? []) out[e.id] = { x: e.x, y: e.y }
    for (const t of a.texts ?? []) out[t.id] = { x: t.x, y: t.y }
    return out
}

/** The members an arrow press moves: the selection. */
function nudged(host: { current: Host | null }): string[] {
    const before = at(host)
    magerie.injectKey("ArrowRight", "ArrowRight")
    flushAll()
    const after = at(host)
    return Object.keys(after).filter(id => after[id].x !== before[id].x).sort()
}

// From the empty board right of the Frame and below it, up-left over P3,
// I1 and T1: G is touched through P3, P2 never is.
const BOX = [530, 420, 300, 150] as const

describe("frame select: the marquee picks every member kind", () => {
    test("images, text and a touched group's whole subtree", () => {
        const host = mount()
        marquee(...BOX)
        expect(nudged(host)).toEqual(["i1", "p2", "p3", "t1"])
    })

    test("Cmd picks the touched member itself, not its group", () => {
        const host = mount()
        marquee(...BOX, CMD)
        expect(nudged(host)).toEqual(["i1", "p3", "t1"])
    })

    test("Shift adds to the selection", () => {
        const host = mount()
        pointerSequence([{ type: "down", x: 160, y: 170 }, { type: "up", x: 160, y: 170 }])
        // From below the Frame, left of the inspector p1's pick put right of it.
        marquee(480, 440, 340, 280, magerie.Modifier.Shift)
        expect(nudged(host)).toEqual(["i1", "p1"])
    })

    test("a locked group's members are skipped", () => {
        const host = mount({ ...G, locked: true })
        marquee(...BOX)
        expect(nudged(host)).toEqual(["i1", "t1"])
    })
})

describe("frame select: a primary click (Ctrl on Windows) picks inside a group", () => {
    test("with a shape in edit mode, it picks the grouped member itself", () => {
        const host = mount()
        pointerSequence([{ type: "down", x: 160, y: 170 }, { type: "up", x: 160, y: 170 }])
        pointerSequence([{ type: "down", x: 310, y: 160, modifiers: CMD }, { type: "up", x: 310, y: 160, modifiers: CMD }])
        expect(nudged(host)).toEqual(["p3"])
    })

    test("on the edit shape's own outline it keeps the shape, unchanged", () => {
        const host = mount()
        pointerSequence([{ type: "down", x: 160, y: 170 }, { type: "up", x: 160, y: 170 }])
        const before = host.current!.cursor()
        pointerSequence([{ type: "down", x: 130, y: 170, modifiers: CMD }, { type: "up", x: 130, y: 170, modifiers: CMD }])
        expect(host.current!.cursor()).toBe(before)
        expect(nudged(host)).toEqual(["p1"])
    })
})

describe("frame select: a selection with a group moves as one", () => {
    test("dragging the image carries the group and the text, one undo entry", () => {
        const host = mount()
        marquee(...BOX)
        const before = host.current!.cursor()
        drag(330, 280, 0, 30)
        const m = at(host)
        expect([m.i1.y, m.t1.y, m.p2.y, m.p3.y, m.p1.y]).toEqual([280, 190, 170, 170, 140])
        expect(host.current!.cursor()).toBe(before + 1)
        host.current!.undo()
        flushAll()
        expect(at(host).p2.y).toBe(140)
    })

    test("dragging a member of the selected group carries the rest, and keeps the selection", () => {
        const host = mount()
        marquee(...BOX)
        drag(310, 160, 0, 30)
        const m = at(host)
        expect([m.i1.y, m.t1.y, m.p2.y, m.p3.y, m.p1.y]).toEqual([280, 190, 170, 170, 140])
        expect(nudged(host)).toEqual(["i1", "p2", "p3", "t1"])
    })

    test("a member under a scaled group moves along the screen (#993)", () => {
        // gs scales 2x about world (250, 150): q is stored 250..270, drawn
        // 250..290, so a screen move is half that in its stored space.
        const gs: VectorGroup = {
            id: "gs", frameId: "vf1", order: 4,
            transform: { pivot: { x: 150, y: 50 }, translate: { x: 0, y: 0 }, scale: { x: 2, y: 2 }, rotation: 0, opacity: 1 },
        }
        const q = { ...rect("q", 250, 150, 20, 20, "gs"), order: 0 }
        const host = mount(G, [P1, q], [gs])
        const deepShift = magerie.Modifier.Shift | CMD
        pointerSequence([
            { type: "down", x: 160, y: 170 }, { type: "up", x: 160, y: 170 },
            { type: "down", x: 260, y: 160, modifiers: deepShift }, { type: "up", x: 260, y: 160, modifiers: deepShift },
        ])
        drag(160, 170, 0, 40)
        expect([at(host).p1.y, at(host).q.y]).toEqual([180, 170])
    })
})
