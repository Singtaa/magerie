// Copy, cut and paste of Frame members and groups (#1008, Figma's Cmd+C / X /
// V). A copy takes a slice (the elements, their group chain, their Frames as
// they were), so a paste works after a cut. A paste composes on the
// duplicator, then lands in the target Frame at the copy's place in its
// source Frame, the chain folded in, keys carried when both Frames are in
// Keyframes and dropped otherwise (#997's rule); a copy already sitting there
// steps the paste on. Each paste and each cut is one undo entry, and with
// only nodes selected Cmd+C / V still copy the nodes.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, advanceFrames, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { applyGraphAction, useGraphActions, createGraphNode, clipMembers, applyPasteMembers, copiedIds, duplicateIdMap, type MemberClip } from "../src/node-graph"
import type { NodeGraphAction, GraphCommandBridge } from "../src/node-graph/types"
import { elementWorldBounds } from "../src/frame-hierarchy"
import type { Graph, GraphNode, VectorAnchor, VectorPath, VectorGroup, VectorGroupTransform } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"

const A = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const XF = (o: Partial<VectorGroupTransform>): VectorGroupTransform => ({
    pivot: { x: 0, y: 0 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, opacity: 1, ...o,
})

function frame(id: string, x: number, y: number, extra: Record<string, unknown> = {}): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, ...extra },
    }
}
/** A filled 100x40 bar, top-left at (x, y). */
function bar(id: string, x: number, y: number, frameId: string, extra: Partial<VectorPath> = {}): VectorPath {
    return { id, anchors: [A(x, y), A(x + 100, y), A(x + 100, y + 40), A(x, y + 40)], closed: true, style: RED, frameId, ...extra }
}
const keyed = (tracks: FrameKeyframes["tracks"], duration = 2): Record<string, unknown> => ({ keyframes: { fps: 10, duration, playhead: 0, tracks } })

/** vf1 at (100, 100) holding `paths` / `groups`; vf2 beside it at (600, 100). */
function twoFrames(paths: VectorPath[], groups: VectorGroup[] = [], p1: Record<string, unknown> = {}, p2: Record<string, unknown> = {}): Graph {
    return { nodes: [frame("vf1", 100, 100, p1), frame("vf2", 600, 100, p2)], connections: [], annotations: { strokes: [], paths, groups } }
}
const clipOf = (g: Graph, ids: string[]): MemberClip => {
    const c = clipMembers(g, ids)
    if (!c) throw new Error("nothing clipped")
    return c
}
const idsFor = (c: MemberClip) => duplicateIdMap({ strokes: [], paths: c.paths, groups: c.groups, images: c.images, texts: c.texts }, c.ids, id => `n-${id}`)
const paste = (g: Graph, c: MemberClip, frameId: string, offset?: { dx: number; dy: number }) => {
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
const near = (a: number, b: number, tol = 0.01) => Math.abs(a - b) <= tol

describe("member clipboard (#1008): a paste", () => {
    test("lands in another Frame at its place in the source Frame: new id, the original stays", () => {
        const g = twoFrames([bar("m1", 150, 150, "vf1")])
        const r = paste(g, clipOf(g, ["m1"]), "vf2", { dx: 500, dy: 0 })
        const copy = pathIn(r.graph, "n-m1")!
        expect(copy.frameId).toBe("vf2")
        expect(copy.anchors[0]).toEqual(A(650, 150))
        expect(pathIn(r.graph, "m1")).toEqual(bar("m1", 150, 150, "vf1"))
        expect(r.graph.annotations!.paths!.length).toBe(2)
    })

    test("folds the group chain in: a member of a turned group lands as drawn, at the Frame's top", () => {
        const turned: VectorGroup = { id: "g", frameId: "vf1", order: 0, transform: XF({ pivot: { x: 200, y: 170 }, rotation: 0.5 }) }
        const g = twoFrames([bar("m1", 150, 150, "vf1", { parentId: "g" })], [turned])
        const before = drawn(g, "m1")
        const r = paste(g, clipOf(g, ["m1"]), "vf2", { dx: 500, dy: 0 })
        const copy = pathIn(r.graph, "n-m1")!
        expect(copy.parentId).toBe(undefined)
        const after = drawn(r.graph, "n-m1")
        expect([near(after.minX, before.minX + 500), near(after.minY, before.minY), near(after.maxX, before.maxX + 500), near(after.maxY, before.maxY)]).toEqual([true, true, true, true])
        // The chain's own group stays where it was, and only it.
        expect(r.graph.annotations!.groups!.map(x => x.id)).toEqual(["g"])
    })

    test("a group comes whole: its subtree under new ids, parents remapped", () => {
        const grp: VectorGroup = { id: "g", frameId: "vf1", order: 0, name: "Pair" }
        const g = twoFrames([bar("m1", 150, 150, "vf1", { parentId: "g" }), bar("m2", 150, 200, "vf1", { parentId: "g" })], [grp])
        const r = paste(g, clipOf(g, ["g"]), "vf2", { dx: 500, dy: 0 })
        const ng = r.graph.annotations!.groups!.find(x => x.id === "n-g")!
        expect([ng.frameId, ng.parentId, ng.name]).toEqual(["vf2", undefined, "Pair"])
        expect(["n-m1", "n-m2"].map(id => [pathIn(r.graph, id)?.parentId, pathIn(r.graph, id)?.frameId])).toEqual([["n-g", "vf2"], ["n-g", "vf2"]])
        expect(r.graph.annotations!.paths!.length).toBe(4)
    })

    test("a group and one of its members selected: the member stays in the group's copy", () => {
        const grp: VectorGroup = { id: "g", frameId: "vf1", order: 0 }
        const g = twoFrames([bar("m1", 150, 150, "vf1", { parentId: "g" }), bar("m2", 150, 200, "vf1", { parentId: "g" })], [grp])
        const clip = clipOf(g, ["m1", "g"])
        expect(clip.ids).toEqual(["g"])
        const r = paste(g, clip, "vf2", { dx: 500, dy: 0 })
        expect(pathIn(r.graph, "n-m1")?.parentId).toBe("n-g")
    })

    test("keys come along under the copy's id when both Frames are in Keyframes", () => {
        const g = twoFrames([bar("m1", 150, 150, "vf1")], [], keyed({ m1: { visible: [{ t: 0.5, v: false }] } }), keyed({}))
        const r = paste(g, clipOf(g, ["m1"]), "vf2", { dx: 500, dy: 0 })
        const tracks = (r.graph.nodes.find(n => n.id === "vf2")!.params!.keyframes as FrameKeyframes).tracks
        expect(tracks["n-m1"]?.visible).toEqual([{ t: 0.5, v: false }])
        expect(r.reexpression.droppedKeys ?? false).toBe(false)
        // The source keeps its own.
        expect((r.graph.nodes.find(n => n.id === "vf1")!.params!.keyframes as FrameKeyframes).tracks.m1?.visible).toEqual([{ t: 0.5, v: false }])
    })

    test("into a still Frame the keys drop, and the paste says so", () => {
        const g = twoFrames([bar("m1", 150, 150, "vf1")], [], keyed({ m1: { visible: [{ t: 0.5, v: false }] } }))
        const r = paste(g, clipOf(g, ["m1"]), "vf2", { dx: 500, dy: 0 })
        expect(r.reexpression.droppedKeys).toBe(true)
        expect(r.graph.nodes.find(n => n.id === "vf2")!.params!.keyframes).toBe(undefined)
        expect(pathIn(r.graph, "n-m1")).toBeTruthy()
    })

    test("a key past the target Frame's end is kept and counted, not clamped", () => {
        const g = twoFrames([bar("m1", 150, 150, "vf1")], [], keyed({ m1: { visible: [{ t: 1.5, v: false }] } }, 2), keyed({}, 1))
        const r = paste(g, clipOf(g, ["m1"]), "vf2", { dx: 500, dy: 0 })
        expect(r.reexpression.keysPastEnd).toBe(1)
        expect((r.graph.nodes.find(n => n.id === "vf2")!.params!.keyframes as FrameKeyframes).tracks["n-m1"]?.visible).toEqual([{ t: 1.5, v: false }])
    })

    test("a cut's clip still pastes: the slice carries what the paste needs", () => {
        const turned: VectorGroup = { id: "g", frameId: "vf1", order: 0, transform: XF({ pivot: { x: 200, y: 170 }, rotation: 0.5 }) }
        const g = twoFrames([bar("m1", 150, 150, "vf1", { parentId: "g" })], [turned])
        const before = drawn(g, "m1")
        const clip = clipOf(g, ["m1"])
        // The cut, and then its group goes too.
        let cut = applyGraphAction(g, { type: "removeFrameMembers", ids: copiedIds(g.annotations, ["m1"]) })
        cut = applyGraphAction(cut, { type: "removeVectorGroup", groupId: "g" })
        expect(cut.annotations!.paths!.length).toBe(0)
        const r = paste(cut, clip, "vf1")
        const after = drawn(r.graph, "n-m1")
        expect([near(after.minX, before.minX), near(after.minY, before.minY), near(after.maxX, before.maxX), near(after.maxY, before.maxY)]).toEqual([true, true, true, true])
    })
})

describe("member clipboard (#1008): a cut", () => {
    test("takes a group's subtree and their keys, one action", () => {
        const grp: VectorGroup = { id: "g", frameId: "vf1", order: 0 }
        const g = twoFrames([bar("m1", 150, 150, "vf1", { parentId: "g" }), bar("keep", 150, 250, "vf1")], [grp],
            keyed({ m1: { visible: [{ t: 0.5, v: false }] }, g: { opacity: [{ t: 0, v: 1 }] }, keep: { visible: [{ t: 0.5, v: false }] } }))
        const ids = copiedIds(g.annotations, ["g"])
        expect(ids.sort()).toEqual(["g", "m1"])
        const next = applyGraphAction(g, { type: "removeFrameMembers", ids })
        expect(next.annotations!.paths!.map(p => p.id)).toEqual(["keep"])
        expect(next.annotations!.groups).toEqual([])
        expect(Object.keys((next.nodes[0].params!.keyframes as FrameKeyframes).tracks)).toEqual(["keep"])
    })
})

// On the board, through the command bridge (Cmd+C / X / V)

interface Host { graph: Graph; undo: () => void; cursor: () => number }
function RoundTrip({ initial, host, log, onBridge }: { initial: Graph; host: { current: Host | null }; log: NodeGraphAction[]; onBridge: (b: GraphCommandBridge) => void }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    host.current = { graph, undo, cursor: () => actionLog.getCursor() }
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
}
const count = (log: NodeGraphAction[], type: NodeGraphAction["type"]) => log.filter(a => a.type === type).length
const paths = (host: { current: Host | null }) => host.current!.graph.annotations!.paths ?? []

describe("member clipboard (#1008): Cmd+C / X / V on the board", () => {
    test("copy and paste a selected shape: one paste, stepped off the original, one undo", () => {
        const { host, log, bridge } = mount(twoFrames([bar("m1", 150, 150, "vf1")]))
        tap(200, 170)
        // Liveness: the shape is selected and Cmd+C is live for it.
        expect(elementExists("vector-path-selection-m1")).toBe(true)
        expect(bridge.hasMemberSelection()).toBe(true)
        bridge.copy()
        flushAll()
        const before = host.current!.cursor()
        bridge.paste()
        flushAll()
        expect(count(log, "pasteFrameMembers")).toBe(1)
        expect(paths(host).length).toBe(2)
        const copy = paths(host).find(p => p.id !== "m1")!
        expect([copy.frameId, copy.anchors[0].x, copy.anchors[0].y]).toEqual(["vf1", 160, 160])
        expect(host.current!.cursor()).toBe(before + 1)
        host.current!.undo()
        flushAll()
        expect(paths(host).map(p => p.id)).toEqual(["m1"])
    })

    test("cut is one undo step, and its paste lands in place", () => {
        const { host, log, bridge } = mount(twoFrames([bar("m1", 150, 150, "vf1")]))
        tap(200, 170)
        expect(bridge.hasMemberSelection()).toBe(true)
        const before = host.current!.cursor()
        bridge.cut()
        flushAll()
        expect(count(log, "removeFrameMembers")).toBe(1)
        expect(paths(host).length).toBe(0)
        expect(host.current!.cursor()).toBe(before + 1)
        bridge.paste()
        flushAll()
        expect(paths(host).length).toBe(1)
        expect(paths(host)[0].anchors[0]).toEqual(A(150, 150))
        host.current!.undo()
        flushAll()
        host.current!.undo()
        flushAll()
        expect(paths(host).map(p => p.id)).toEqual(["m1"])
    })

    test("a selected Frame node takes the paste, at the same place in it", () => {
        const { host, bridge } = mount(twoFrames([bar("m1", 150, 150, "vf1")]))
        tap(200, 170)
        bridge.copy()
        bridge.setSelection(["vf2"])
        flushAll()
        bridge.paste()
        flushAll()
        const copy = paths(host).find(p => p.id !== "m1")!
        expect([copy.frameId, copy.anchors[0].x, copy.anchors[0].y]).toEqual(["vf2", 650, 150])
    })

    test("with only nodes selected, copy and paste still copy the nodes", () => {
        const g = twoFrames([bar("m1", 150, 150, "vf1")])
        g.nodes.push(createGraphNode({ type: "blur", id: "bl", x: 120, y: 500 }))
        const { host, log, bridge } = mount(g)
        bridge.setSelection(["bl"])
        flushAll()
        expect(bridge.hasMemberSelection()).toBe(false)
        bridge.copy()
        bridge.paste()
        flushAll()
        expect(host.current!.graph.nodes.filter(n => n.type === "blur").length).toBe(2)
        expect(count(log, "pasteFrameMembers")).toBe(0)
    })
})
