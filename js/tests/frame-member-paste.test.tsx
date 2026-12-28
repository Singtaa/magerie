// Where a member paste lands (#1008), beside frame-member-clipboard's core:
// a selected Frame, else the selected members' Frame, else the hovered one,
// else the source Frame, else (the source Frame gone) the board. On the
// board the copies are loose board shapes where they were drawn when that
// spot is in view, centred in the view when it isn't; a copied group lands
// flattened, its chain folded in; an image stays out, and the toast says so.
// Images and texts copy into Frames like paths, and a paste that would land
// off its Frame is centred in it.
// The Cmd+C, Cmd+X and Cmd+V keys go the OS's way (docs/testing-api.md, "The OS
// Key Path"), routed by the platform itself, so the Mac's Edit menu wiring
// is pinned too.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, advanceFrames, pointerSequence, wallSleep, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions, clipMembers, applyPasteMembers, duplicateIdMap, type MemberClip } from "../src/node-graph"
import type { NodeGraphAction, GraphCommandBridge } from "../src/node-graph/types"
import { elementWorldBounds } from "../src/frame-hierarchy"
import { vectorPathBounds } from "../src/vector"
import type { Graph, GraphNode, VectorAnchor, VectorPath, VectorGroup, VectorGroupTransform, FrameImageElement, TextObject } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"

const A = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const XF = (o: Partial<VectorGroupTransform>): VectorGroupTransform => ({
    pivot: { x: 0, y: 0 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, opacity: 1, ...o,
})

function frame(id: string, x: number, y: number, w = 400, h = 300, extra: Record<string, unknown> = {}): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: w, height: h, label: "Frame",
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        params: { width: w, height: h, clipContents: false, ...extra },
    }
}
/** A filled 100x40 bar, top-left at (x, y). */
function bar(id: string, x: number, y: number, frameId: string, extra: Partial<VectorPath> = {}): VectorPath {
    return { id, anchors: [A(x, y), A(x + 100, y), A(x + 100, y + 40), A(x, y + 40)], closed: true, style: RED, frameId, ...extra }
}
const image = (id: string, x: number, y: number, frameId: string): FrameImageElement =>
    ({ id, frameId, x, y, width: 60, height: 60, source: { kind: "asset", assetRef: "assets/none" }, order: 5 })
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const text = (id: string, x: number, y: number, frameId: string): TextObject => ({ id, x, y, text: "Hi", fontFamily: "Helvetica", fontSize: 24, color: "#000000", frameId, order: 6 })

/** vf1 at (100, 100) holding the members; vf2 beside it at (600, 100). */
function scene(paths: VectorPath[], groups: VectorGroup[] = [], more: { images?: FrameImageElement[]; texts?: TextObject[]; nodes?: GraphNode[] } = {}): Graph {
    return {
        nodes: [frame("vf1", 100, 100), frame("vf2", 600, 100), ...(more.nodes ?? [])], connections: [],
        annotations: { strokes: [], paths, groups, images: more.images ?? [], texts: more.texts ?? [] },
    }
}
const clipOf = (g: Graph, ids: string[]): MemberClip => {
    const c = clipMembers(g, ids)
    if (!c) throw new Error("nothing clipped")
    return c
}
const idsFor = (c: MemberClip) => duplicateIdMap({ strokes: [], paths: c.paths, groups: c.groups, images: c.images, texts: c.texts }, c.ids, id => `n-${id}`)
function pasteTo(g: Graph, c: MemberClip, frameId: string | null, offset?: { dx: number; dy: number }) {
    const r = applyPasteMembers(g, c, idsFor(c), frameId, offset)
    if (!r) throw new Error("paste failed")
    return r
}
const pathIn = (g: Graph, id: string) => g.annotations!.paths!.find(p => p.id === id)
function drawn(g: Graph, id: string) {
    const el = [...(g.annotations!.paths ?? []), ...(g.annotations!.groups ?? [])].find(e => e.id === id)!
    const f = g.nodes.find(n => n.id === el.frameId)!
    const a = g.annotations!
    return elementWorldBounds({ frame: f, paths: a.paths ?? [], groups: a.groups ?? [], images: a.images ?? [], texts: a.texts ?? [] }, id)!
}
const round = (b: { minX: number; minY: number; maxX: number; maxY: number }) => [b.minX, b.minY, b.maxX, b.maxY].map(v => Math.round(v * 100) / 100)

describe("member paste (#1008): onto the board", () => {
    test("a path lands loose where it was drawn", () => {
        const g = scene([bar("m1", 150, 150, "vf1")])
        const r = pasteTo(g, clipOf(g, ["m1"]), null)
        const p = pathIn(r.graph, "n-m1")!
        expect([p.frameId, p.parentId, p.anchors[0]]).toEqual([undefined, undefined, A(150, 150)])
        expect(pathIn(r.graph, "m1")!.frameId).toBe("vf1")
    })

    test("a group lands flattened: its paths loose, as drawn, in paint order", () => {
        const turned: VectorGroup = { id: "g", frameId: "vf1", order: 0, transform: XF({ pivot: { x: 200, y: 200 }, rotation: Math.PI / 2 }) }
        const g = scene([bar("m1", 150, 150, "vf1", { parentId: "g", order: 0 }), bar("m2", 150, 210, "vf1", { parentId: "g", order: 1 })], [turned])
        const was1 = drawn(g, "m1"), was2 = drawn(g, "m2")
        const r = pasteTo(g, clipOf(g, ["g"]), null)
        const a = r.graph.annotations!
        expect(a.groups!.map(x => x.id)).toEqual(["g"])
        const c1 = pathIn(r.graph, "n-m1")!, c2 = pathIn(r.graph, "n-m2")!
        expect([c1.frameId, c1.parentId, c2.frameId, c2.parentId]).toEqual([undefined, undefined, undefined, undefined])
        expect(round(vectorPathBounds(c1)!)).toEqual(round(was1))
        expect(round(vectorPathBounds(c2)!)).toEqual(round(was2))
        expect((c1.order ?? 0) < (c2.order ?? 0)).toBe(true)
    })

    test("a text stays wild; an image stays out and is counted", () => {
        const g = scene([bar("m1", 150, 150, "vf1")], [], { images: [image("i1", 300, 150, "vf1")], texts: [text("t1", 150, 260, "vf1")] })
        const r = pasteTo(g, clipOf(g, ["m1", "i1", "t1"]), null)
        const a = r.graph.annotations!
        const t = a.texts!.find(x => x.id === "n-t1")!
        expect([t.frameId, t.x, t.y]).toEqual([undefined, 150, 260])
        expect(a.images!.map(x => x.id)).toEqual(["i1"])
        expect(r.imagesLeftOut).toBe(1)
    })
})

describe("member paste (#1008): into Frames", () => {
    test("an image and a text copy into another Frame at their place in it", () => {
        const g = scene([], [], { images: [image("i1", 300, 150, "vf1")], texts: [text("t1", 150, 260, "vf1")] })
        const r = pasteTo(g, clipOf(g, ["i1", "t1"]), "vf2", { dx: 500, dy: 0 })
        const a = r.graph.annotations!
        const i = a.images!.find(x => x.id === "n-i1")!, t = a.texts!.find(x => x.id === "n-t1")!
        expect([i.frameId, i.x, i.y, t.frameId, t.x, t.y]).toEqual(["vf2", 800, 150, "vf2", 650, 260])
        expect([a.images!.find(x => x.id === "i1")!.frameId, a.texts!.find(x => x.id === "t1")!.frameId]).toEqual(["vf1", "vf1"])
    })
})

// On the board, through the command bridge (Cmd+C / X / V)

interface Host { graph: Graph; undo: () => void }
function RoundTrip({ initial, host, log, onBridge }: { initial: Graph; host: { current: Host | null }; log: NodeGraphAction[]; onBridge: (b: GraphCommandBridge) => void }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    host.current = { graph, undo }
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }}
            onBridgeReady={(b: GraphCommandBridge | null) => { if (b) onBridge(b) }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}
function mount(initial: Graph) {
    const host: { current: Host | null } = { current: null }
    const log: NodeGraphAction[] = []
    let bridge: GraphCommandBridge | null = null
    magerie.injectModifierState(0)
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={initial} host={host} log={log} onBridge={b => { bridge = b }} />)
    advanceFrames(2)
    flushAll()
    if (!bridge) throw new Error("bridge")
    return { host, log, bridge: bridge as GraphCommandBridge }
}
function tap(x: number, y: number) {
    pointerSequence([{ type: "down", x, y }])
    pointerSequence([{ type: "up", x, y }])
    advanceFrames(1)
}
function point(x: number, y: number) {
    pointerSequence([{ type: "move", x, y, buttons: 0 }])
    advanceFrames(1)
}
const paths = (host: { current: Host | null }) => host.current!.graph.annotations!.paths ?? []
const pasteActions = (log: NodeGraphAction[]) => log.filter((a): a is Extract<NodeGraphAction, { type: "pasteFrameMembers" }> => a.type === "pasteFrameMembers")

/** Every toast a paste raises while `body` runs. */
function toastsDuring(body: () => void): string[] {
    const progress = magerie.progress as unknown as { start: (label: string, total: number) => number }
    const realStart = progress.start
    const toasts: string[] = []
    progress.start = (label: string, total: number) => { toasts.push(label); return realStart.call(magerie.progress, label, total) }
    try { body() } finally { progress.start = realStart }
    return toasts
}

/** m1 copied from vf1, then vf1 deleted: nothing left to paste into but the board. */
function copyThenDeleteFrame(initial: Graph) {
    const m = mount(initial)
    tap(200, 170)
    // Liveness: m1 is selected and copied.
    expect(elementExists("vector-path-selection-m1")).toBe(true)
    m.bridge.copy()
    m.bridge.setSelection(["vf1"])
    flushAll()
    m.bridge.deleteSelected()
    flushAll()
    expect(m.host.current!.graph.nodes.some(n => n.id === "vf1")).toBe(false)
    return m
}

describe("member paste (#1008): where Cmd+V lands", () => {
    test("the source Frame gone: loose on the board where it was drawn, one undo", () => {
        const { host, log, bridge } = copyThenDeleteFrame(scene([bar("m1", 150, 150, "vf1")]))
        point(1000, 700)
        bridge.paste()
        flushAll()
        expect(pasteActions(log).map(a => a.frameId)).toEqual([null])
        const copy = paths(host).find(p => p.id !== "m1" && p.frameId === undefined)!
        expect(copy.anchors[0]).toEqual(A(150, 150))
        host.current!.undo()
        flushAll()
        expect(paths(host).some(p => p.id === copy.id)).toBe(false)
    })

    test("the source Frame gone and its spot out of view: centred in the view", () => {
        const { host, bridge } = copyThenDeleteFrame(scene([bar("m1", 150, 150, "vf1")]))
        bridge.frameBounds({ minX: 2000, minY: 0, maxX: 3000, maxY: 800 }, { animate: false })
        advanceFrames(2)
        bridge.paste()
        flushAll()
        const copy = paths(host).find(p => p.id !== "m1" && p.frameId === undefined)!
        const b = vectorPathBounds(copy)!
        const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2
        expect([cx > 2000 && cx < 3000, cy > 0 && cy < 800], `centre (${cx}, ${cy})`).toEqual([true, true])
    })

    test("onto the board an image stays out, and the toast says so", () => {
        const { host, bridge } = mount(scene([bar("m1", 150, 150, "vf1")], [], { images: [image("i1", 300, 150, "vf1")] }))
        tap(200, 170)
        expect(elementExists("vector-path-selection-m1")).toBe(true)
        bridge.selectAll()
        flushAll()
        bridge.copy()
        bridge.setSelection(["vf1"])
        flushAll()
        bridge.deleteSelected()
        flushAll()
        point(1000, 700)
        const toasts = toastsDuring(() => { bridge.paste(); flushAll() })
        expect(paths(host).filter(p => p.frameId === undefined).length).toBe(1)
        expect((host.current!.graph.annotations!.images ?? []).length).toBe(0)
        expect(toasts).toEqual(["Pasted. 1 image stays out: images live in Frames."])
    })

    test("nothing selected: the hovered Frame takes it", () => {
        const { host, log, bridge } = mount(scene([bar("m1", 150, 150, "vf1")]))
        tap(200, 170)
        bridge.copy()
        tap(560, 700)
        expect(elementExists("vector-path-selection-m1")).toBe(false)
        point(800, 250)
        bridge.paste()
        flushAll()
        expect(pasteActions(log).map(a => a.frameId)).toEqual(["vf2"])
        const copy = paths(host).find(p => p.id !== "m1")!
        expect([copy.frameId, copy.anchors[0].x, copy.anchors[0].y]).toEqual(["vf2", 650, 150])
    })

    test("a paste that would land off its Frame is centred in it", () => {
        const g = scene([bar("m1", 350, 300, "vf1")], [], { nodes: [frame("vf3", 600, 500, 100, 100)] })
        const { host, bridge } = mount(g)
        tap(400, 320)
        expect(elementExists("vector-path-selection-m1")).toBe(true)
        bridge.copy()
        bridge.setSelection(["vf3"])
        flushAll()
        bridge.paste()
        flushAll()
        const copy = paths(host).find(p => p.id !== "m1")!
        expect([copy.frameId, round(vectorPathBounds(copy)!)]).toEqual(["vf3", [600, 530, 700, 570]])
    })

    test("into a still Frame from a keyed one: the keys drop and the toast says so", () => {
        const keyed = { keyframes: { fps: 10, duration: 2, playhead: 0, tracks: { m1: { visible: [{ t: 0, v: true }, { t: 0.5, v: false }] } } } as FrameKeyframes }
        const g: Graph = { ...scene([bar("m1", 150, 150, "vf1")]), nodes: [frame("vf1", 100, 100, 400, 300, keyed), frame("vf2", 600, 100)] }
        const { bridge } = mount(g)
        tap(200, 170)
        bridge.copy()
        bridge.setSelection(["vf2"])
        flushAll()
        const toasts = toastsDuring(() => { bridge.paste(); flushAll() })
        expect(toasts).toEqual(["Pasted. Its animation was dropped."])
    })
})

const MUST = { mustRun: "the OS key path: a broken sender must fail, not skip" }
const CMD = primaryModifier()

/** One key the OS's way; fails the test if the platform could not send it. */
function osKey(code: string, modifiers = 0) {
    expect(magerie._sendOSKeyForTests(code, modifiers, "press")).toBe(true)
    flushAll()
}

/** Until everything posted to the OS main queue before now has run (an Edit
 *  menu item's action is posted there), or 2 s. */
async function drainOSMainQueue() {
    let ran = false
    expect(magerie._postToOSMainQueueForTests(() => { ran = true })).toBe(true)
    const t0 = Date.now()
    while (!ran && Date.now() - t0 < 2000) await wallSleep(1)
    expect(ran).toBe(true)
    flushAll()
}

describe("member paste (#1008): the keys, the OS's way", () => {
    test("Cmd+C then Cmd+V: one paste, stepped off the original", MUST, async () => {
        const { host, log } = mount(scene([bar("m1", 150, 150, "vf1")]))
        tap(200, 170)
        expect(elementExists("vector-path-selection-m1")).toBe(true)
        magerie.setFocusByTestId("node-graph")
        osKey("KeyC", CMD)
        await drainOSMainQueue()
        osKey("KeyV", CMD)
        await drainOSMainQueue()
        expect(pasteActions(log).length).toBe(1)
        const copy = paths(host).find(p => p.id !== "m1")!
        expect([copy.frameId, copy.anchors[0].x, copy.anchors[0].y]).toEqual(["vf1", 160, 160])
    })

    test("Cmd+X cuts the shape, Cmd+V puts it back in place", MUST, async () => {
        const { host, log } = mount(scene([bar("m1", 150, 150, "vf1")]))
        tap(200, 170)
        expect(elementExists("vector-path-selection-m1")).toBe(true)
        magerie.setFocusByTestId("node-graph")
        osKey("KeyX", CMD)
        await drainOSMainQueue()
        expect([log.filter(a => a.type === "removeFrameMembers").length, paths(host).length]).toEqual([1, 0])
        osKey("KeyV", CMD)
        await drainOSMainQueue()
        expect(paths(host).map(p => [p.frameId, p.anchors[0].x, p.anchors[0].y])).toEqual([["vf1", 150, 150]])
    })
})
