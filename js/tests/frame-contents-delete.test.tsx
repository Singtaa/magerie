// #987: the Frame Contents row's ✕ detached a path (and released a text)
// instead of deleting it, so a "removed" shape stayed on the board, gone from
// the only list that showed it. An image's ✕ deleted and a group's ungrouped.
// Now every ✕ deletes, as Delete does: a group with everything in it, one undo
// step. Ungroup is a button beside Group.

import React, { useRef } from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, click, hover, elementExists, getText, advanceFrames, getRect, pointerSequence } from "./framework"
import { showFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions, applyGraphAction } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, TextObject, FrameImageElement } from "../src/graph-model"
import { PlaybackStore, isGPUAvailable } from "../src/pipeline"
import { TooltipProvider, DWELL_DEFAULT_MS } from "../src/tooltip"

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    }
}

function bar(id: string, x: number, y: number): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + 100, y), a(x + 100, y + 40), a(x, y + 40)], closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
    }
}

const TEXT: TextObject = { id: "t1", frameId: "vf1", x: 160, y: 300, text: "puff", fontSize: 24, fontFamily: "", color: "#00ff00", align: "left" }
const IMG: FrameImageElement = { id: "i1", frameId: "vf1", x: 360, y: 160, width: 60, height: 60, source: { kind: "node", nodeId: "src1" } }

/** The app's round trip: NodeGraph emits, useGraphActions applies, the graph
 *  flows back in. `host` exposes the live graph and undo. */
interface Host { graph: Graph; undo: () => void }
function RoundTrip({ initial, host, store }: { initial: Graph; host: { current: Host | null }; store: PlaybackStore }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    const ref = useRef<Host | null>(null)
    ref.current = { graph, undo }
    host.current = ref.current
    return (
        <TooltipProvider>
            <NodeGraphTestWrapper
                initialGraph={graph}
                actionLog={actionLog}
                onAction={(a: NodeGraphAction) => handleAction(a)}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
                playbackStore={store}
            />
        </TooltipProvider>
    )
}

function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const gpu = magerie.gpu
    if (gpu) store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", gpu.createBlankTexture(64, 64, 1, 0, 0, 1)]]) })
    return store
}

function mount(annotations: Graph["annotations"]): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={{ nodes: [frame()], connections: [], annotations }} host={host} store={texturedStore()} />)
    flushAll()
    showFrameContents()
    flushAll()
    return host
}

function undo(host: { current: Host | null }): void {
    host.current!.undo()
    flushAll()
}

const paths = (host: { current: Host | null }) => host.current!.graph.annotations?.paths ?? []
const texts = (host: { current: Host | null }) => host.current!.graph.annotations?.texts ?? []
const images = (host: { current: Host | null }) => host.current!.graph.annotations?.images ?? []

function tooltipOf(tipTestID: string): string {
    hover(tipTestID)
    magerie.advanceTime(DWELL_DEFAULT_MS + 220)
    flushAll()
    advanceFrames(2)
    return getText("tooltip-title")
}

describe("#987 Frame Contents ✕ deletes the member", () => {
    test("a path: gone from the board and the list, not left loose; undo restores it in the Frame", () => {
        const host = mount({ strokes: [], paths: [bar("m1", 150, 150), bar("m2", 150, 220)] })
        // Liveness: the row and the shape are there.
        expect(elementExists("vfrow-m1")).toBe(true)
        expect(elementExists("vector-path-m1")).toBe(true)

        click("vfrow-remove-m1")
        flushAll()
        expect(paths(host).map(p => p.id)).toEqual(["m2"])
        expect(elementExists("vfrow-m1")).toBe(false)
        expect(elementExists("vector-path-m1")).toBe(false)

        undo(host)
        const back = paths(host).find(p => p.id === "m1")
        expect(back?.frameId).toBe("vf1")
        expect(elementExists("vfrow-m1")).toBe(true)
    })

    test("a text: deleted, not released to the board; undo restores it in the Frame", () => {
        const host = mount({ strokes: [], paths: [bar("m1", 150, 150)], texts: [TEXT] })
        expect(elementExists("vfrow-t1")).toBe(true)

        click("vfrow-remove-t1")
        flushAll()
        expect(texts(host).map(t => t.id)).toEqual([])
        expect(elementExists("vfrow-t1")).toBe(false)

        undo(host)
        expect(texts(host).find(t => t.id === "t1")?.frameId).toBe("vf1")
        expect(elementExists("vfrow-t1")).toBe(true)
    })

    test("a group: its ✕ deletes it with its members, one undo step brings all back", () => {
        const host = mount({
            strokes: [],
            paths: [bar("m0", 150, 100), { ...bar("m1", 150, 150), parentId: "g1" }, { ...bar("m2", 150, 220), parentId: "g2" }],
            groups: [{ id: "g1", name: "Group", frameId: "vf1", order: 1 }, { id: "g2", name: "Inner", frameId: "vf1", parentId: "g1", order: 1 }],
            texts: [{ ...TEXT, parentId: "g1" }],
        })
        expect(elementExists("vfrow-g1")).toBe(true)
        expect(elementExists("vector-path-m1")).toBe(true)

        click("vfrow-remove-g1")
        flushAll()
        expect((host.current!.graph.annotations?.groups ?? []).length).toBe(0)
        expect(paths(host).map(p => p.id)).toEqual(["m0"])
        expect(texts(host).length).toBe(0)
        expect(elementExists("vfrow-g1")).toBe(false)
        expect(elementExists("vector-path-m1")).toBe(false)
        expect(elementExists("vector-path-m2")).toBe(false)

        undo(host)
        expect((host.current!.graph.annotations?.groups ?? []).map(g => g.id)).toEqual(["g1", "g2"])
        expect(paths(host).map(p => p.id)).toEqual(["m0", "m1", "m2"])
        expect(texts(host).map(t => t.id)).toEqual(["t1"])
        expect(elementExists("vfrow-g1")).toBe(true)
    })

    test("Ungroup (beside Group) drops the selected group and keeps its members in the Frame", () => {
        const host = mount({
            strokes: [],
            paths: [{ ...bar("m1", 150, 150), parentId: "g1" }, { ...bar("m2", 150, 220), parentId: "g1" }],
            groups: [{ id: "g1", name: "Group", frameId: "vf1", order: 0 }],
        })
        expect(elementExists("vector-frame-ungroup-btn-vf1")).toBe(true)
        click("vfrow-g1")
        flushAll()
        click("vector-frame-ungroup-btn-vf1")
        flushAll()
        expect((host.current!.graph.annotations?.groups ?? []).length).toBe(0)
        expect(paths(host).map(p => [p.id, p.frameId, p.parentId])).toEqual([["m1", "vf1", undefined], ["m2", "vf1", undefined]])
        expect(elementExists("vfrow-m1")).toBe(true)
    })

    test("Ungroup with two groups selected ungroups both, and one undo brings both back", () => {
        const host = mount({
            strokes: [],
            paths: [{ ...bar("m1", 150, 150), parentId: "g1" }, { ...bar("m2", 150, 220), parentId: "g2" }],
            groups: [{ id: "g1", name: "A", frameId: "vf1", order: 0 }, { id: "g2", name: "B", frameId: "vf1", order: 1 }],
        })
        click("vfrow-g1")
        const r = getRect("vfrow-g2")
        const at = { x: r.x + r.width / 2, y: r.y + r.height / 2, modifiers: magerie.Modifier.Shift }
        pointerSequence([{ type: "down", ...at }, { type: "up", ...at }])
        flushAll()
        click("vector-frame-ungroup-btn-vf1")
        flushAll()
        const groups = () => (host.current!.graph.annotations?.groups ?? []).map(g => g.id)
        expect([groups(), paths(host).map(p => p.parentId)]).toEqual([[], [undefined, undefined]])
        undo(host)
        expect([groups(), paths(host).map(p => p.parentId)]).toEqual([["g1", "g2"], ["g1", "g2"]])
    })

    test("each ✕ and Ungroup say what they do", () => {
        mount({
            strokes: [],
            paths: [bar("m1", 150, 150), { ...bar("m2", 150, 220), parentId: "g1" }],
            groups: [{ id: "g1", name: "Group", frameId: "vf1", order: 0 }],
        })
        expect(tooltipOf("vfrow-remove-tip-m1")).toBe("Delete")
        expect(tooltipOf("vfrow-remove-tip-g1")).toBe("Delete")
        expect(getText("tooltip-description")).toBe("Delete this group and everything in it")
        expect(tooltipOf("vector-frame-ungroup-tip-vf1")).toBe("Ungroup")
    })
})

describeIf(isGPUAvailable(), "#987 Frame Contents ✕ on an image", () => {
    test("an image: deleted (as before); undo restores it in the Frame", () => {
        const host = mount({ strokes: [], paths: [bar("m1", 150, 150)], images: [IMG] })
        expect(elementExists("vfrow-i1")).toBe(true)

        click("vfrow-remove-i1")
        flushAll()
        expect(images(host).map(i => i.id)).toEqual([])
        expect(elementExists("vfrow-i1")).toBe(false)

        undo(host)
        expect(images(host).find(i => i.id === "i1")?.frameId).toBe("vf1")
        expect(tooltipOf("vfrow-remove-tip-i1")).toBe("Delete")
    })
})

describe("#987 removeVectorGroup in the reducer", () => {
    const g = (id: string, parentId?: string) => ({ id, name: id, frameId: "vf1", order: 0, ...(parentId ? { parentId } : {}) })
    const base = (): Graph => ({
        nodes: [{ ...frame(), params: { ...frame().params, animationMode: "keyframes", keyframes: { tracks: { m1: { rotation: [{ t: 0, v: 0 }, { t: 1, v: 1 }] }, m3: { rotation: [{ t: 0, v: 0 }, { t: 1, v: 1 }] } }, playhead: 0 } } }],
        connections: [],
        annotations: {
            strokes: [],
            paths: [{ ...bar("m1", 150, 150), parentId: "g1" }, { ...bar("m2", 150, 220), parentId: "g2" }, bar("m3", 300, 150)],
            groups: [g("g1"), g("g2", "g1"), g("g3")],
            texts: [{ ...TEXT, parentId: "g2" }],
            images: [{ ...IMG, parentId: "g1" }],
        },
    })

    test("drops the group, its subgroups and every member under them; leaves the rest", () => {
        const next = applyGraphAction(base(), { type: "removeVectorGroup", groupId: "g1" })
        expect((next.annotations?.groups ?? []).map(x => x.id)).toEqual(["g3"])
        expect((next.annotations?.paths ?? []).map(p => p.id)).toEqual(["m3"])
        expect(next.annotations?.texts ?? []).toEqual([])
        expect(next.annotations?.images ?? []).toEqual([])
    })

    test("prunes the deleted members' key tracks, keeps the others'", () => {
        const next = applyGraphAction(base(), { type: "removeVectorGroup", groupId: "g1" })
        const tracks = (next.nodes[0].params as { keyframes: { tracks: Record<string, unknown> } }).keyframes.tracks
        expect(Object.keys(tracks)).toEqual(["m3"])
    })

    test("an unknown group is a no-op (same graph)", () => {
        const g0 = base()
        expect(applyGraphAction(g0, { type: "removeVectorGroup", groupId: "nope" })).toBe(g0)
    })
})

describe("#987 ungroupVectorGroup re-homes every member kind", () => {
    const g = (id: string, parentId?: string) => ({ id, name: id, frameId: "vf1", order: 0, ...(parentId ? { parentId } : {}) })
    const nested = (): Graph => ({
        nodes: [frame()],
        connections: [],
        annotations: {
            strokes: [],
            paths: [{ ...bar("m1", 150, 150), parentId: "g2" }],
            groups: [g("g1"), g("g2", "g1"), g("g3", "g2")],
            texts: [{ ...TEXT, parentId: "g2" }],
            images: [{ ...IMG, parentId: "g2" }],
        },
    })

    test("paths, text, images and subgroups move up to the dropped group's parent", () => {
        const next = applyGraphAction(nested(), { type: "ungroupVectorGroup", groupId: "g2" })
        const a = next.annotations!
        expect((a.groups ?? []).map(x => [x.id, x.parentId])).toEqual([["g1", undefined], ["g3", "g1"]])
        expect((a.paths ?? []).map(p => p.parentId)).toEqual(["g1"])
        expect((a.texts ?? []).map(t => t.parentId)).toEqual(["g1"])
        expect((a.images ?? []).map(i => i.parentId)).toEqual(["g1"])
    })

    test("no member of any kind points at a group that no longer exists", () => {
        const next = applyGraphAction(nested(), { type: "ungroupVectorGroup", groupId: "g1" })
        const a = next.annotations!
        const live = new Set((a.groups ?? []).map(x => x.id))
        const dangling = [...(a.paths ?? []), ...(a.texts ?? []), ...(a.images ?? []), ...(a.groups ?? [])]
            .filter(m => m.parentId !== undefined && !live.has(m.parentId))
        expect((a.paths ?? []).length).toBe(1)   // liveness: the members are still there
        expect(dangling.map(m => m.id)).toEqual([])
        const top = applyGraphAction(next, { type: "ungroupVectorGroup", groupId: "g2" }).annotations!
        expect([...(top.texts ?? []), ...(top.images ?? [])].map(m => m.parentId)).toEqual([undefined, undefined])
    })

    test("a doc without text or images saves without those lists", () => {
        const g0: Graph = { nodes: [frame()], connections: [], annotations: { strokes: [], paths: [{ ...bar("m1", 150, 150), parentId: "g1" }], groups: [g("g1")] } }
        const a = applyGraphAction(g0, { type: "ungroupVectorGroup", groupId: "g1" }).annotations!
        expect("texts" in a).toBe(false)
        expect("images" in a).toBe(false)
        expect((a.paths ?? [])[0].parentId).toBe(undefined)
    })
})
