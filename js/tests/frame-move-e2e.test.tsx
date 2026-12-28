// Moving Frame members the way a Figma hand does: Shift locks a drag to one
// axis; Alt-drag leaves a copy behind; Cmd+D duplicates in place, then
// repeats the last step. Through the board's round trip: pointer / key ->
// board -> one undo entry -> the graph.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getRect, primaryModifier, click, type, clearInput, elementExists, getText } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions, frameMembersInOrder } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../src/graph-model"
import { PlaybackStore } from "../src/pipeline"

type Mods = { modifiers: number } | undefined
const SHIFT = { modifiers: magerie.Modifier.Shift }
const ALT = { modifiers: magerie.Modifier.Alt }
const CMD = primaryModifier()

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

const P1 = rect("p1", 130, 140, 60, 60)
const I1: FrameImageElement = { id: "i1", frameId: "vf1", x: 300, y: 250, width: 60, height: 60, source: { kind: "node", nodeId: "src1" } }
const T1: TextObject = { id: "t1", x: 420, y: 160, text: "Hi", fontFamily: "Helvetica", fontSize: 24, color: "#000000", frameId: "vf1" }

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

function mount(extra: { paths?: VectorPath[]; groups?: VectorGroup[] } = {}): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.setWindowSize(1100, 900)
    const annotations = { strokes: [], paths: [P1, ...(extra.paths ?? [])], images: [I1], texts: [T1], ...(extra.groups ? { groups: extra.groups } : {}) }
    mountTestHarness(<RoundTrip initial={{ nodes: [frame()], connections: [], annotations }} host={host} store={texturedStore()} />)
    flushAll()
    hideFrameContents()
    return host
}

/** Press at (x, y), move by (dx, dy) in steps, let go; `mods` on every event. */
function drag(x: number, y: number, dx: number, dy: number, mods?: Mods) {
    magerie.injectPointerEvent("down", x, y, mods)
    flushAll()
    for (let i = 1; i <= 4; i++) {
        magerie.injectPointerEvent("move", x + (dx * i) / 4, y + (dy * i) / 4, mods)
        flushAll()
    }
    magerie.injectPointerEvent("up", x + dx, y + dy, mods)
    flushAll()
}

function pathMin(host: { current: Host | null }, id: string) {
    const p = (host.current!.graph.annotations?.paths ?? []).find(q => q.id === id)!
    return { x: Math.min(...p.anchors.map(a => a.x)), y: Math.min(...p.anchors.map(a => a.y)) }
}
const imageAt = (host: { current: Host | null }, id = "i1") => (host.current!.graph.annotations?.images ?? []).find(q => q.id === id)!
const textAt = (host: { current: Host | null }) => (host.current!.graph.annotations?.texts ?? []).find(q => q.id === "t1")!

/** The free axis moved with the pointer, give or take a snap. */
const near = (v: number, want: number) => expect(Math.abs(v - want)).toBeLessThanOrEqual(8)

describe("frame move: Shift locks the drag to one axis", () => {
    test("a path dragged mostly right moves along x only, as one undo entry", () => {
        const host = mount()
        const before = host.current!.cursor()
        drag(160, 170, 43, 11, SHIFT)
        const m = pathMin(host, "p1")
        expect(m.y).toBe(140)
        near(m.x, 173)
        expect(host.current!.cursor()).toBe(before + 1)
    })

    test("a path dragged mostly down moves along y only", () => {
        const host = mount()
        drag(160, 170, 8, 30, SHIFT)
        const m = pathMin(host, "p1")
        expect(m.x).toBe(130)
        near(m.y, 170)
    })

    // Control, green either way by design: the drags above would move both ways.
    test("control: without Shift the same drag moves both ways", () => {
        const host = mount()
        drag(160, 170, 43, 11)
        const m = pathMin(host, "p1")
        near(m.x, 173)
        near(m.y, 151)
        expect(m.y).toBeGreaterThan(140)
    })

    test("Shift pressed mid-drag locks from then on", () => {
        const host = mount()
        magerie.injectPointerEvent("down", 160, 170)
        flushAll()
        magerie.injectPointerEvent("move", 170, 175)
        flushAll()
        magerie.injectPointerEvent("move", 203, 181, SHIFT)
        flushAll()
        magerie.injectPointerEvent("up", 203, 181, SHIFT)
        flushAll()
        expect(pathMin(host, "p1").y).toBe(140)
    })

    test("an image locks the same way", () => {
        const host = mount()
        drag(330, 280, 50, 22, SHIFT)
        expect(imageAt(host).y).toBe(250)
        near(imageAt(host).x, 350)
    })

    test("a text locks the same way", () => {
        const host = mount()
        const r = getRect("text-object-t1")
        drag(r.x + r.width / 2, r.y + r.height / 2, 5, -40, SHIFT)
        expect(textAt(host).x).toBe(420)
        near(textAt(host).y, 120)
    })
})

const paths = (host: { current: Host | null }) => host.current!.graph.annotations?.paths ?? []
const copiesOf = (host: { current: Host | null }, ids: readonly string[]) => paths(host).filter(p => !ids.includes(p.id))
const paintOrder = (host: { current: Host | null }) => {
    const a = host.current!.graph.annotations!
    return frameMembersInOrder("vf1", a.paths ?? [], a.groups ?? [], a.images ?? [], false, a.texts ?? []).map(m => (m.kind === "path" ? m.path.id : m.kind === "image" ? m.image.id : m.text.id))
}
const minX = (host: { current: Host | null }, id: string) => Math.min(...paths(host).find(p => p.id === id)!.anchors.map(a => a.x))

/** What an arrow press moves is the selection. */
function nudged(host: { current: Host | null }): string[] {
    const before = new Map(paths(host).map(p => [p.id, minX(host, p.id)]))
    magerie.injectKey("ArrowRight", "ArrowRight")
    flushAll()
    return paths(host).filter(p => minX(host, p.id) !== before.get(p.id)).map(p => p.id)
}

function tap(x: number, y: number) {
    magerie.injectPointerEvent("down", x, y)
    flushAll()
    magerie.injectPointerEvent("up", x, y)
    flushAll()
}

function cmdD() {
    magerie.injectKey("d", "KeyD", { modifiers: CMD })
    flushAll()
}

describe("frame move: Alt-drag leaves a copy behind", () => {
    test("the path moves, a copy stays where it was, one undo entry takes both back", () => {
        const host = mount()
        const before = host.current!.cursor()
        drag(160, 170, 60, 0, ALT)
        expect(paths(host).length).toBe(2)
        near(pathMin(host, "p1").x, 190)
        const [copy] = copiesOf(host, ["p1"])
        expect(copy.anchors).toEqual(P1.anchors)
        expect(copy.style).toEqual(P1.style)
        expect(host.current!.cursor()).toBe(before + 1)

        host.current!.undo()
        flushAll()
        expect(paths(host).map(p => p.id)).toEqual(["p1"])
        expect(pathMin(host, "p1").x).toBe(130)
    })

    test("the moved path stays selected and draws over its copy", () => {
        const host = mount()
        drag(160, 170, 60, 0, ALT)
        const [copy] = copiesOf(host, ["p1"])
        const order = paintOrder(host)
        expect(order.indexOf(copy.id)).toBe(order.indexOf("p1") - 1)
        expect(nudged(host)).toEqual(["p1"])
    })

    test("an image leaves a copy the same way", () => {
        const host = mount()
        drag(330, 280, 0, 50, ALT)
        const images = host.current!.graph.annotations?.images ?? []
        expect(images.length).toBe(2)
        const copy = images.find(e => e.id !== "i1")!
        expect([copy.x, copy.y, copy.source]).toEqual([300, 250, I1.source])
        near(imageAt(host).y, 300)
    })

    test("a grouped path drags its group: the copy is a whole new group", () => {
        const G: VectorGroup = { id: "g1", frameId: "vf1", order: 0 }
        const P2 = { ...rect("p2", 230, 140, 40, 40), parentId: "g1" }
        const host = mount({ paths: [P2], groups: [G] })
        drag(250, 160, 0, 80, ALT)
        const groups = host.current!.graph.annotations?.groups ?? []
        expect(groups.length).toBe(2)
        const g2 = groups.find(g => g.id !== "g1")!
        const p2copy = copiesOf(host, ["p1", "p2"])
        expect(p2copy.length).toBe(1)
        expect(p2copy[0].parentId).toBe(g2.id)
        expect(p2copy[0].anchors).toEqual(P2.anchors)
    })

    test("a plain drag still copies nothing", () => {
        const host = mount()
        drag(160, 170, 60, 0)
        expect(paths(host).length).toBe(1)
        near(pathMin(host, "p1").x, 190)
    })
})

describe("frame move: Cmd+D duplicates", () => {
    test("in place, the copy selected, one undo entry", () => {
        const host = mount()
        tap(160, 170)
        const before = host.current!.cursor()
        cmdD()
        const [copy] = copiesOf(host, ["p1"])
        expect(copy.anchors).toEqual(P1.anchors)
        expect(host.current!.cursor()).toBe(before + 1)
        const order = paintOrder(host)
        expect(order.indexOf(copy.id)).toBe(order.indexOf("p1") + 1)

        host.current!.undo()
        flushAll()
        expect(paths(host).length).toBe(1)
    })

    test("the copy is the selection", () => {
        const host = mount()
        tap(160, 170)
        cmdD()
        const [copy] = copiesOf(host, ["p1"])
        expect(nudged(host)).toEqual([copy.id])
    })

    test("after an Alt-drag it repeats the step", () => {
        const host = mount()
        drag(160, 170, 60, 0, ALT)
        const x1 = pathMin(host, "p1").x
        cmdD()
        expect(paths(host).length).toBe(3)
        const newest = paths(host)[2]
        expect(minX(host, newest.id)).toBe(x1 + (x1 - 130))
        cmdD()
        const fourth = paths(host)[3]
        expect(minX(host, fourth.id)).toBe(x1 + 2 * (x1 - 130))
    })

    test("after a duplicate and a move, the next Cmd+D repeats that move", () => {
        const host = mount()
        tap(160, 170)
        cmdD()
        const [copy] = copiesOf(host, ["p1"])
        drag(160, 170, 0, 70)
        const y1 = Math.min(...paths(host).find(p => p.id === copy.id)!.anchors.map(a => a.y))
        cmdD()
        const third = paths(host)[2]
        expect(Math.min(...third.anchors.map(a => a.y))).toBe(y1 + (y1 - 140))
    })

    test("right after an inspector field's Enter, Cmd+D copies", () => {
        const host = mount()
        tap(160, 170)
        click("frame-member-x-vf1")
        magerie.setFocusByTestId("number-control-edit")
        clearInput("number-control-edit")
        type("number-control-edit", "50")
        expect(magerie._sendOSKeyForTests("Enter")).toBe(true)
        flushAll()
        // Liveness: the field let the key go and the board does not have it.
        expect(elementExists("number-control-edit")).toBe(false)
        expect(magerie.getFocusedTestId?.() === "node-graph").toBe(false)
        expect(magerie._sendOSKeyForTests("KeyD", CMD)).toBe(true)
        flushAll()
        expect(paths(host).length).toBe(2)
    })

    test("held out: with a field open, Cmd+D types nothing and copies nothing", () => {
        const host = mount()
        tap(160, 170)
        click("frame-member-x-vf1")
        magerie.setFocusByTestId("number-control-edit")
        flushAll()
        const before = getText("number-control-edit")
        expect(magerie._sendOSKeyForTests("KeyD", CMD)).toBe(true)
        flushAll()
        expect(paths(host).length).toBe(1)
        expect(getText("number-control-edit")).toBe(before)
    })

    test("after a duplicate and a resize, the next Cmd+D copies in place: only a move is a step", () => {
        const host = mount()
        tap(160, 170)
        cmdD()
        const [copy] = copiesOf(host, ["p1"])
        // The copy's left edge out 30: its box moves left, but it was not moved.
        const r = getRect("lasso-transform-handle-edge-left")
        drag(r.x + r.width / 2, r.y + r.height / 2, -30, 0)
        const resized = paths(host).find(p => p.id === copy.id)!
        expect(minX(host, copy.id)).toBe(100)
        cmdD()
        const third = paths(host)[2]
        expect(third.anchors).toEqual(resized.anchors)
    })

    test("nothing selected: Cmd+D copies nothing", () => {
        const host = mount()
        tap(160, 170)
        cmdD()
        expect(paths(host).length).toBe(2)
        tap(700, 700)
        cmdD()
        expect(paths(host).length).toBe(2)
    })
})
