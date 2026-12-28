// Moves between Frames keep their drawn place (#997, a #993 follow-up). A
// group, path, image or text that changes Frame (a Contents reparent, or a
// board drag into another Frame or out to the board) is re-expressed by the
// change in its world chain at the old Frame's playhead. Its own keys and
// its subtree's move with it when both Frames are in Keyframes mode, else
// they're dropped and the toast says so. A key past the new Frame's end is
// kept and named. One action, one undo step.

import React, { useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, getElement, elementExists, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { getLivePathBounds, hideFrameContents } from "./node-graph-utils"
import type { NodeGraphAction } from "../src/node-graph/types"
import { elementWorldBounds } from "../src/frame-hierarchy"
import { restDrawnAnchors } from "../src/pipeline-core"
import type { FrameScene } from "../src/frame-hierarchy"
import { applyGraphAction, applyReparentVectorItem, reexpressAcrossFrames, useGraphActions } from "../src/node-graph"
import type { Graph, GraphNode, VectorAnchor, VectorPath, VectorGroup, VectorGroupTransform, FrameImageElement, TextObject } from "../src/graph-model"
import type { VectorFrameParams } from "../src/node-types"
import { PlaybackStore } from "../src/pipeline"

const A = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const STYLE = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const XF = (o: Partial<VectorGroupTransform>): VectorGroupTransform => ({
    pivot: { x: 0, y: 0 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, opacity: 1, ...o,
})

// Two Frames off the origin and off each other, so a missed origin shows.
function frame(id: string, x: number, y: number, params: Partial<VectorFrameParams> = {}): GraphNode {
    return { id, type: "vectorFrame", x, y, width: 200, height: 200, label: id, inputs: [], outputs: [], params: { width: 200, height: 200, ...params } as Record<string, unknown> }
}
function square(id: string, frameId: string, x: number, y: number, size: number, parentId?: string): VectorPath {
    return { id, anchors: [A(x, y), A(x + size, y), A(x + size, y + size), A(x, y + size)], closed: true, style: STYLE, frameId, order: 0, ...(parentId ? { parentId } : {}) }
}
function image(id: string, frameId: string, x: number, y: number, parentId?: string): FrameImageElement {
    return { id, frameId, x, y, width: 30, height: 20, rotation: 0.2, source: { kind: "asset", assetRef: "a" }, order: 0, ...(parentId ? { parentId } : {}) } as FrameImageElement
}
function text(id: string, frameId: string, x: number, y: number, parentId?: string): TextObject {
    return { id, x, y, text: "Hi", fontFamily: "Inter", fontSize: 12, color: "#000000", frameId, rotation: 10, ...(parentId ? { parentId } : {}) } as unknown as TextObject
}
const turned = (id: string, frameId: string, o: Partial<VectorGroupTransform> = {}, parentId?: string): VectorGroup => ({
    id, frameId, order: 0, ...(parentId ? { parentId } : {}),
    transform: XF({ pivot: { x: 60, y: 60 }, rotation: 0.7, scale: { x: 1.5, y: 1.5 }, translate: { x: 10, y: -5 }, ...o }),
})

const graphOf = (nodes: GraphNode[], paths: VectorPath[], groups: VectorGroup[], images: FrameImageElement[] = [], texts: TextObject[] = []): Graph =>
    ({ nodes, connections: [], annotations: { strokes: [], paths, groups, images, texts } } as unknown as Graph)

/** A text's box, as the board would measure it: 2.5 em by 1 em at its origin. */
const textRect = (g: Graph) => (id: string) => {
    const t = g.annotations?.texts?.find(x => x.id === id)
    return t ? { x: t.x, y: t.y, width: t.fontSize * 2.5, height: t.fontSize } : undefined
}
/** Where `id` draws in world space, in the Frame that holds it, at `time`. */
function drawn(g: Graph, id: string, time?: number) {
    const a = g.annotations!
    const owner = [...(a.paths ?? []), ...(a.images ?? []), ...(a.texts ?? []), ...(a.groups ?? [])].find(e => e.id === id)!
    const node = g.nodes.find(n => n.id === owner.frameId)!
    const scene: FrameScene = { frame: node, paths: a.paths ?? [], groups: a.groups ?? [], images: a.images ?? [], texts: a.texts ?? [], textRect: textRect(g), time }
    return elementWorldBounds(scene, id)
}
function samePlace(after: Graph, before: Graph, ids: string[], time?: number, beforeTime = time, eps = 1e-6) {
    for (const id of ids) {
        const b = drawn(before, id, beforeTime), a = drawn(after, id, time)
        if (!a || !b) throw new Error(`${id} is not drawn (${!b ? "before" : "after"})`)
        for (const k of ["minX", "minY", "maxX", "maxY"] as const) {
            if (Math.abs(a[k] - b[k]) >= eps) throw new Error(`${id} ${k}: ${a[k]} after, ${b[k]} before`)
        }
    }
}
const params = (g: Graph, id: string) => g.nodes.find(n => n.id === id)!.params as unknown as VectorFrameParams
const reparent = (g: Graph, kind: "path" | "image" | "text" | "group", id: string, frameId: string | null, parentId: string | null = null) =>
    applyGraphAction(g, { type: "reparentVectorItem", kind, id, parentId, frameId, order: 0 })

describe("frame cross-frame (#997): a Contents move to another Frame keeps the drawn place", () => {
    test("a turned group with a nested turned group, an image and a text moves whole and draws where it did", () => {
        const g = graphOf(
            [frame("f", 100, 50), frame("f2", 400, 80)],
            [square("p", "f", 140, 90, 20, "g"), square("q", "f", 120, 120, 10, "inner")],
            [turned("g", "f"), turned("inner", "f", { pivot: { x: 50, y: 50 }, rotation: 0.3, scale: { x: 1, y: 1 }, translate: { x: 0, y: 0 } }, "g")],
            [image("i", "f", 150, 120, "g")],
            [text("t", "f", 130, 80, "g")],
        )
        const next = reparent(g, "group", "g", "f2")
        const a = next.annotations!
        // The whole subtree changed Frame, images and texts included.
        for (const e of [...a.paths!, ...a.groups!, ...a.images!, ...a.texts!]) expect(e.frameId).toBe("f2")
        expect(a.images![0].parentId).toBe("g")
        expect(a.texts![0].parentId).toBe("g")
        samePlace(next, g, ["p", "q", "i", "t", "inner", "g"])
    })

    test("a path leaves a turned group in one Frame for a differently turned group in another", () => {
        const g = graphOf(
            [frame("f", 100, 50), frame("f2", 400, 80)],
            [square("p", "f", 140, 90, 20, "g"), square("r", "f2", 450, 120, 10, "h")],
            [turned("g", "f"), turned("h", "f2", { pivot: { x: 20, y: 30 }, rotation: -1.1, scale: { x: 0.8, y: 0.8 }, translate: { x: 30, y: 0 } })],
        )
        const next = reparent(g, "path", "p", "f2", "h")
        const p = next.annotations!.paths!.find(x => x.id === "p")!
        expect(p.frameId).toBe("f2")
        expect(p.parentId).toBe("h")
        samePlace(next, g, ["p", "r"])
    })

    test("an image and a text leave a turned group for another Frame's top level", () => {
        const g = graphOf(
            [frame("f", 100, 50), frame("f2", 400, 80)],
            [], [turned("g", "f")],
            [image("i", "f", 150, 120, "g")],
            [text("t", "f", 130, 80, "g")],
        )
        const next = reparent(reparent(g, "image", "i", "f2"), "text", "t", "f2")
        samePlace(next, g, ["i", "t"])
    })
})

describe("frame cross-frame (#997): keys", () => {
    const fKeys = (playhead = 0): Partial<VectorFrameParams> => ({
        keyframes: {
            fps: 10, duration: 1, playhead, tracks: {
                g: { rotation: [{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 1, v: 1.2 }] },
                p: { pivot: { x: 50, y: 50 }, translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 0.4, v: { x: 15, y: 5 } }] },
            },
        },
    })
    const world = (target: Partial<VectorFrameParams>, playhead = 0) => graphOf(
        [frame("f", 100, 50, fKeys(playhead)), frame("f2", 400, 80, target)],
        [square("p", "f", 140, 90, 20, "g"), square("s", "f", 170, 120, 10)],
        [turned("g", "f")],
    )

    test("both Frames in Keyframes: the group's keys and its member's move with it, and it draws the same at every time", () => {
        const g = world({ keyframes: { fps: 10, duration: 1, playhead: 0, tracks: {} } })
        const next = reparent(g, "group", "g", "f2")
        const from = params(next, "f").keyframes!.tracks, to = params(next, "f2").keyframes!.tracks
        expect("g" in from || "p" in from).toBe(false)
        expect("g" in to && "p" in to).toBe(true)
        // s stays behind in f with nothing of its own changed.
        expect(next.annotations!.paths!.find(x => x.id === "s")).toEqual(g.annotations!.paths!.find(x => x.id === "s"))
        for (const t of [0, 0.25, 0.4, 0.9]) samePlace(next, g, ["p", "g"], t)
    })

    test("a key past the new Frame's end is kept, not clamped, and counted", () => {
        const g = world({ keyframes: { fps: 10, duration: 0.5, playhead: 0, tracks: {} } })
        const after = applyReparentVectorItem(g.annotations!.paths!, g.annotations!.groups!, { kind: "group", id: "g", parentId: null, frameId: "f2", order: 0 }, [], [])
        const r = reexpressAcrossFrames(g.nodes, { paths: g.annotations!.paths!, groups: g.annotations!.groups!, images: [], texts: [] }, { paths: after.paths, groups: after.groups, images: [], texts: [] })
        expect(r.keysPastEnd).toBe(1)
        expect(r.droppedKeys ?? false).toBe(false)
        const rot = r.frameParamsById!.f2.keyframes!.tracks.g.rotation!
        expect(rot[rot.length - 1].t).toBe(1)
    })

    test("into a Frame that isn't in Keyframes, the keys are dropped and it holds where the playhead showed it", () => {
        const g = world({}, 0.5)
        const after = applyReparentVectorItem(g.annotations!.paths!, g.annotations!.groups!, { kind: "group", id: "g", parentId: null, frameId: "f2", order: 0 }, [], [])
        const r = reexpressAcrossFrames(g.nodes, { paths: g.annotations!.paths!, groups: g.annotations!.groups!, images: [], texts: [] }, { paths: after.paths, groups: after.groups, images: [], texts: [] })
        expect(r.droppedKeys).toBe(true)
        expect(r.frameParamsById?.f2).toBe(undefined)
        const next = reparent(g, "group", "g", "f2")
        const from = params(next, "f").keyframes!.tracks
        expect("g" in from || "p" in from).toBe(false)
        expect(params(next, "f2").keyframes).toBe(undefined)
        samePlace(next, g, ["p", "g"], undefined, 0.5)
    })

    test("a pivot-less turning group gaining a member keeps its own members still", () => {
        const f2: Partial<VectorFrameParams> = { keyframes: { fps: 10, duration: 1, playhead: 0.5, tracks: { h: { rotation: [{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 1, v: 1.5 }] } } } }
        const g = graphOf(
            [frame("f", 100, 50), frame("f2", 400, 80, f2)],
            [square("p", "f", 140, 90, 20), square("r", "f2", 450, 120, 30, "h")],
            [{ id: "h", frameId: "f2", order: 0 }],
        )
        const next = reparent(g, "path", "p", "f2", "h")
        samePlace(next, g, ["p"], 0.5)
        for (const t of [0, 0.5, 1]) samePlace(next, g, ["r"], t)
    })

    test("two members from two Frames dropped into a third both keep their place, and both their keys land there", () => {
        const kf = (tracks: Record<string, unknown>): Partial<VectorFrameParams> => ({ keyframes: { fps: 10, duration: 1, playhead: 0, tracks } as VectorFrameParams["keyframes"] })
        const slide = { pivot: { x: 50, y: 50 }, translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 1, v: { x: 20, y: 10 } }] }
        const g = graphOf(
            [frame("f", 100, 50, kf({ p: slide })), frame("f2", 400, 80, kf({ q: slide })), frame("f3", 700, 60, kf({}))],
            [square("p", "f", 140, 90, 20, "g"), square("q", "f2", 450, 120, 10, "h")],
            [turned("g", "f"), turned("h", "f2", { pivot: { x: 20, y: 30 }, rotation: -1.1 })],
        )
        const next = applyGraphAction(g, { type: "moveVectorItemsToFrames", items: [{ kind: "path", id: "p", frameId: "f3" }, { kind: "path", id: "q", frameId: "f3" }] })
        expect(next.annotations!.paths!.map(x => [x.frameId, x.parentId])).toEqual([["f3", undefined], ["f3", undefined]])
        const to = params(next, "f3").keyframes!.tracks
        expect("p" in to && "q" in to).toBe(true)
        expect("p" in params(next, "f").keyframes!.tracks || "q" in params(next, "f2").keyframes!.tracks).toBe(false)
        for (const t of [0, 0.5, 1]) samePlace(next, g, ["p", "q"], t)
    })

    test("the reducer applies a carried re-expression as given, and computes the same one itself", () => {
        const g = world({ keyframes: { fps: 10, duration: 1, playhead: 0, tracks: {} } })
        const after = applyReparentVectorItem(g.annotations!.paths!, g.annotations!.groups!, { kind: "group", id: "g", parentId: null, frameId: "f2", order: 0 }, [], [])
        const reexpressed = reexpressAcrossFrames(g.nodes, { paths: g.annotations!.paths!, groups: g.annotations!.groups!, images: [], texts: [] }, { paths: after.paths, groups: after.groups, images: [], texts: [] })
        const carried = applyGraphAction(g, { type: "reparentVectorItem", kind: "group", id: "g", parentId: null, frameId: "f2", order: 0, reexpressed })
        expect(carried).toEqual(reparent(g, "group", "g", "f2"))
    })
})

describe("frame cross-frame (#997): opacity carries as a reparent's (#998)", () => {
    test("a path leaving a faded group for another Frame's top level keeps its fade in its rest", () => {
        const g = graphOf([frame("f", 100, 50), frame("f2", 400, 80)], [square("p", "f", 140, 90, 20, "g")], [turned("g", "f", { opacity: 0.5 })])
        const p = reparent(g, "path", "p", "f2").annotations!.paths!.find(x => x.id === "p")!
        expect(p.opacity).toBe(0.5)
    })

    test("into a faded group in another Frame it can be no brighter than its rest", () => {
        const g = graphOf(
            [frame("f", 100, 50), frame("f2", 400, 80)],
            [{ ...square("p", "f", 140, 90, 20), opacity: 0.3 }],
            [turned("h", "f2", { opacity: 0.6 })],
        )
        const p = reparent(g, "path", "p", "f2", "h").annotations!.paths!.find(x => x.id === "p")!
        expect(Math.abs((p.opacity ?? 1) - 0.5) < 1e-9).toBe(true)
    })

    test("dropped keys leave the playhead's fade in the rest, a group's and a member's", () => {
        const fp: Partial<VectorFrameParams> = {
            keyframes: {
                fps: 10, duration: 1, playhead: 0.5, tracks: {
                    g: { opacity: [{ t: 0, v: 1, ease: { kind: "linear" } }, { t: 1, v: 0.6 }] },
                    p: { opacity: [{ t: 0, v: 1, ease: { kind: "linear" } }, { t: 1, v: 0.2 }] },
                },
            },
        }
        const g = graphOf([frame("f", 100, 50, fp), frame("f2", 400, 80)], [square("p", "f", 140, 90, 20, "g")], [turned("g", "f", { opacity: 0.5 })])
        const next = reparent(g, "group", "g", "f2")
        expect(Math.abs(next.annotations!.groups![0].transform!.opacity - 0.4) < 1e-9).toBe(true)
        expect(Math.abs((next.annotations!.paths![0].opacity ?? 1) - 0.6) < 1e-9).toBe(true)
    })
})

describe("frame cross-frame (#997): board drags into another Frame", () => {
    interface Host { graph: Graph; undo: () => void; log: NodeGraphAction[] }
    function RoundTrip({ initial, host, playbackStore }: { initial: Graph; host: { current: Host | null }; playbackStore?: PlaybackStore }) {
        const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
        const log = useRef<NodeGraphAction[]>([])
        host.current = { graph, undo, log: log.current }
        return (
            <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog}
                onAction={(a: NodeGraphAction) => { log.current.push(a); handleAction(a) }}
                activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} playbackStore={playbackStore} />
        )
    }
    /** Pointer down, moves, up, all with `modifiers`. */
    function drag(x: number, y: number, dx: number, dy: number, modifiers = 0) {
        magerie.injectPointerEvent("down", x, y, { modifiers }); flushAll()
        for (const f of [0.25, 0.5, 0.75, 1]) { magerie.injectPointerEvent("move", x + dx * f, y + dy * f, { modifiers }); flushAll() }
        magerie.injectPointerEvent("up", x + dx, y + dy, { modifiers }); flushAll()
        magerie.forceRender(); flushAll()
    }
    const vf = (id: string, x: number, p: Record<string, unknown> = {}): GraphNode => ({
        id, type: "vectorFrame", x, y: 100, width: 300, height: 300, label: id, inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        params: { width: 300, height: 300, clipContents: false, ...p },
    })
    /** A bar stored flat at world x 200..260, y 240..250, in g1 turned a
     *  quarter about the Frame's centre: it draws upright. */
    const scene = (vf1Params: Record<string, unknown> = {}) => graphOf(
        [vf("vf1", 100, vf1Params), vf("vf2", 500)],
        [{ ...square("bar", "vf1", 200, 240, 10, "g1"), anchors: [A(200, 240), A(260, 240), A(260, 250), A(200, 250)] }],
        [{ id: "g1", frameId: "vf1", order: 0, transform: XF({ pivot: { x: 150, y: 150 }, rotation: Math.PI / 2 }) }],
        [], [text("t", "vf1", 210, 200, "g1")],
    )
    const bounds = (b: { x: number; y: number; width: number; height: number }) => ({ minX: b.x, minY: b.y, maxX: b.x + b.width, maxY: b.y + b.height })
    const anchorBox = (p: VectorPath) => ({
        minX: Math.min(...p.anchors.map(a => a.x)), minY: Math.min(...p.anchors.map(a => a.y)),
        maxX: Math.max(...p.anchors.map(a => a.x)), maxY: Math.max(...p.anchors.map(a => a.y)),
    })

    test("a Cmd-drag takes a turned group's path into another Frame: top level there, drawn where it was dropped, one undo", () => {
        const initial = scene()
        const host: { current: Host | null } = { current: null }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<RoundTrip initial={initial} host={host} />)
        flushAll()
        hideFrameContents()
        // Liveness: the bar draws upright (10 wide, 60 tall), not where it's stored.
        const b0 = getLivePathBounds("bar")!
        if (!(Math.abs(b0.width - 12) < 2 && Math.abs(b0.height - 62) < 2)) throw new Error(`the bar is not drawn turned: ${JSON.stringify(b0)}`)
        drag(b0.x + b0.width / 2, b0.y + b0.height / 2, 400, 0, primaryModifier())
        const sent = host.current!.log.find(a => a.type === "updateVectorPath" && a.setFrameId !== undefined) as Extract<NodeGraphAction, { type: "updateVectorPath" }> | undefined
        expect(sent?.setFrameId).toBe("vf2")
        const bar = host.current!.graph.annotations!.paths!.find(p => p.id === "bar")!
        expect(bar.frameId).toBe("vf2")
        expect(bar.parentId).toBe(undefined)
        // Figma's rule: it keeps its look, and the group's quarter turn goes
        // into its own angle, so its anchors keep their own axes (60 by 10).
        expect(Math.abs(bar.rotation! - Math.PI / 2) < 1e-9).toBe(true)
        expect(anchorBox(bar).maxX - anchorBox(bar).minX).toBeCloseTo(60, 6)
        // Where it draws is where it was dropped. The board's bounds carry
        // 1 px of AA a side.
        const want = bounds(b0)
        const got = anchorBox({ ...bar, anchors: restDrawnAnchors(bar) })
        for (const [k, pad] of [["minX", 1], ["minY", 1], ["maxX", -1], ["maxY", -1]] as const) {
            const w = want[k] + pad + (k === "minX" || k === "maxX" ? 400 : 0)
            if (Math.abs(got[k] - w) > 0.5) throw new Error(`bar ${k}: ${got[k]}, want ${w}`)
        }
        host.current!.undo(); flushAll()
        expect(host.current!.graph.annotations!.paths!.find(p => p.id === "bar")).toEqual(initial.annotations!.paths!.find(p => p.id === "bar"))
    })

    test("from a States Frame its state overrides are dropped with a toast; one undo brings them back", () => {
        // A Keyframes member with keys takes a body drag as a key (THE RULE),
        // so a board drag across Frames meets keys only in States, at state 1.
        const keyed = { activeState: 0, states: [{ id: "s1", holdSec: 0.5, overrides: {} }, { id: "s2", holdSec: 0.5, overrides: { bar: { opacity: 0.5 } } }] }
        const progress = magerie.progress as unknown as { start: (label: string, total: number) => number }
        const realStart = progress.start
        const toasts: string[] = []
        progress.start = (label: string, total: number) => { toasts.push(label); return realStart.call(magerie.progress, label, total) }
        try {
            const host: { current: Host | null } = { current: null }
            magerie.setWindowSize(1100, 900)
            const initial = scene(keyed)
            mountTestHarness(<RoundTrip initial={initial} host={host} />)
            flushAll()
            hideFrameContents()
            const b0 = getLivePathBounds("bar")!
            drag(b0.x + b0.width / 2, b0.y + b0.height / 2, 400, 0, primaryModifier())
            const g = host.current!.graph
            expect(g.annotations!.paths!.find(p => p.id === "bar")!.frameId).toBe("vf2")
            expect("bar" in params(g, "vf1").states![1].overrides).toBe(false)
            expect(toasts).toEqual(["Moved. Its animation was dropped."])
            host.current!.undo(); flushAll()
            expect(params(host.current!.graph, "vf1")).toEqual(params(initial, "vf1"))
        } finally {
            progress.start = realStart
        }
    })

    test("a Cmd-drag takes a turned group's text into another Frame, turned as it was drawn", () => {
        const initial = scene()
        const host: { current: Host | null } = { current: null }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<RoundTrip initial={initial} host={host} />)
        flushAll()
        hideFrameContents()
        const r = getLivePathBounds("bar")!   // liveness: the scene drew
        expect(r.height > r.width).toBe(true)
        const el = (globalThis as unknown as { magerie: typeof magerie }).magerie.findElementByTestId?.("text-object-t")
        if (!el) throw new Error("no text-object-t")
        const tr = el.getScreenRect()
        drag(tr.x + tr.width / 2, tr.y + tr.height / 2, 400, 0, primaryModifier())
        const t = host.current!.graph.annotations!.texts!.find(x => x.id === "t")!
        expect(t.frameId).toBe("vf2")
        expect(t.parentId).toBe(undefined)
        // Its own 10 degrees plus the group's quarter turn.
        expect(Math.abs((t.rotation ?? 0) - 100) < 1e-6).toBe(true)
    })

    const centre = (id: string) => { const r = getElement(id)!.getScreenRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }
    const tap = (x: number, y: number, modifiers = 0) => {
        magerie.injectPointerEvent("down", x, y, { modifiers }); flushAll()
        magerie.injectPointerEvent("up", x, y, { modifiers }); flushAll()
    }
    /** An image member renders, and so takes a press, only with a texture. */
    const texturedStore = () => {
        const store = new PlaybackStore()
        store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)]]) })
        return store
    }
    const mount = (initial: Graph) => {
        const host: { current: Host | null } = { current: null }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<RoundTrip initial={initial} host={host} playbackStore={initial.annotations?.images?.length ? texturedStore() : undefined} />)
        flushAll()
        hideFrameContents()
        return host
    }
    const IMG: FrameImageElement = { id: "i1", frameId: "vf1", x: 150, y: 150, width: 80, height: 80, source: { kind: "node", nodeId: "src1" }, order: 1 } as FrameImageElement

    test("an image dragged into another Frame joins it where it was dropped, the drag and the move one undo step", () => {
        const initial = graphOf([vf("vf1", 100), vf("vf2", 500)], [], [], [IMG])
        const host = mount(initial)
        const c = centre("frame-image-i1")
        drag(c.x, c.y, 400, 0)
        const sent = host.current!.log.filter(a => a.type === "moveVectorItemsToFrames" || a.type === "updateFrameImage").map(a => a.type)
        expect(sent).toEqual(["moveVectorItemsToFrames"])
        const i = host.current!.graph.annotations!.images!.find(e => e.id === "i1")!
        expect(i.frameId).toBe("vf2")
        expect(Math.abs(i.x - 550) < 0.5 && Math.abs(i.y - 150) < 0.5).toBe(true)
        host.current!.undo(); flushAll()
        expect(host.current!.graph.annotations!.images).toEqual(initial.annotations!.images)
    })

    test("an image dropped on empty board stays in its Frame (images only live in Frames)", () => {
        const host = mount(graphOf([vf("vf1", 100), vf("vf2", 500)], [], [], [IMG]))
        const c = centre("frame-image-i1")
        drag(c.x, c.y, 0, 400)
        const i = host.current!.graph.annotations!.images!.find(e => e.id === "i1")!
        expect(i.frameId).toBe("vf1")
        expect(Math.abs(i.y - 550) < 0.5).toBe(true)
        expect(host.current!.log.some(a => a.type === "moveVectorItemsToFrames")).toBe(false)
    })

    test("a group dragged by a member into another Frame goes whole, drawn where it was dropped, one undo step", () => {
        const initial = scene()
        const host = mount(initial)
        const b0 = getLivePathBounds("bar")!
        if (!(Math.abs(b0.width - 12) < 2 && Math.abs(b0.height - 62) < 2)) throw new Error(`the bar is not drawn turned: ${JSON.stringify(b0)}`)
        // A plain drag on a grouped member moves its group (Figma).
        drag(b0.x + b0.width / 2, b0.y + b0.height / 2, 400, 0)
        const a = host.current!.graph.annotations!
        expect(a.groups!.find(g => g.id === "g1")!.frameId).toBe("vf2")
        expect(a.paths!.find(p => p.id === "bar")!.frameId).toBe("vf2")
        expect(a.texts!.find(t => t.id === "t")!.frameId).toBe("vf2")
        expect(a.paths!.find(p => p.id === "bar")!.parentId).toBe("g1")
        magerie.forceRender(); flushAll()
        const b1 = getLivePathBounds("bar")!
        for (const [k, d] of [["x", 400], ["y", 0], ["width", 0], ["height", 0]] as const) {
            if (Math.abs(b1[k] - b0[k] - d) > 1) throw new Error(`bar ${k}: ${b1[k]} after, ${b0[k]} before`)
        }
        host.current!.undo(); flushAll()
        const back = host.current!.graph.annotations!
        expect(back.groups).toEqual(initial.annotations!.groups)
        expect(back.paths).toEqual(initial.annotations!.paths)
        expect(back.texts).toEqual(initial.annotations!.texts)
    })

    test("a two-member selection dragged into another Frame joins it together, one undo step", () => {
        const initial = graphOf([vf("vf1", 100), vf("vf2", 500)], [square("s1", "vf1", 150, 150, 20), { ...square("s2", "vf1", 200, 150, 20), order: 1 }], [])
        const host = mount(initial)
        const pathCentre = (id: string) => { const b = getLivePathBounds(id)!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
        const c1 = pathCentre("s1"), c2 = pathCentre("s2")
        tap(c1.x, c1.y)
        tap(c2.x, c2.y, magerie.Modifier.Shift)
        // Liveness: both are selected.
        expect(elementExists("vector-path-selection-s1") && elementExists("vector-path-selection-s2")).toBe(true)
        drag(c1.x, c1.y, 400, 0)
        const paths = host.current!.graph.annotations!.paths!
        expect(paths.map(p => p.frameId)).toEqual(["vf2", "vf2"])
        expect(Math.abs(paths[0].anchors[0].x - 550) < 0.5 && Math.abs(paths[1].anchors[0].x - 600) < 0.5).toBe(true)
        host.current!.undo(); flushAll()
        expect(host.current!.graph.annotations!.paths).toEqual(initial.annotations!.paths)
    })

    test("dragged out to the board, a turned group's path leaves its group and keeps its drawn shape", () => {
        const host: { current: Host | null } = { current: null }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<RoundTrip initial={scene()} host={host} />)
        flushAll()
        hideFrameContents()
        const b0 = getLivePathBounds("bar")!
        drag(b0.x + b0.width / 2, b0.y + b0.height / 2, 0, 400, primaryModifier())
        const bar = host.current!.graph.annotations!.paths!.find(p => p.id === "bar")!
        expect(bar.frameId).toBe(undefined)
        expect(bar.parentId).toBe(undefined)
        // The board has no box to show an angle, so the whole turn bakes.
        expect(bar.rotation).toBe(undefined)
        const box = anchorBox(bar)
        expect(Math.abs((box.maxX - box.minX) - 10) < 0.5 && Math.abs((box.maxY - box.minY) - 60) < 0.5).toBe(true)
    })
})
