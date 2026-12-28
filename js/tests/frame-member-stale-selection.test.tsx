// A Frame member that an undo takes away leaves the member selection (#926
// A10 member store 1b): the frame store prunes the selected paths, images and
// groups the board does not show, and the text tool's resync its texts. The
// way a person makes one: Cmd+D on a member selects the copy, Cmd+Z takes the
// copy away. Before 1b the id stayed and the readers acted on it; each test
// says what it did, and docs/frame-member-store-design.md records it reader
// by reader. (No arrow test beside a selected node: the board has no node
// nudge.) And the board's own clear, an empty click, lets go of every kind
// (3c): before it, an image stayed selected. Through the board's round trip:
// key -> board -> one undo entry -> graph.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300. p1 loose; p2 in g1; i1 and t1 loose.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, clickAt, pressKey, primaryModifier, elementExists } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, GraphCommandBridge } from "../src/node-graph"
import type { Graph, GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../src/graph-model"
import { PlaybackStore } from "../src/pipeline"

const CMD = primaryModifier()

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number, order: number, parentId?: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true, order,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", ...(parentId ? { parentId } : {}),
    }
}

const G1: VectorGroup = { id: "g1", frameId: "vf1", order: 1 }
const P1 = rect("p1", 130, 140, 60, 60, 0)
const P2 = rect("p2", 230, 140, 40, 40, 0, "g1")
const I1: FrameImageElement = { id: "i1", frameId: "vf1", x: 300, y: 250, width: 60, height: 60, source: { kind: "node", nodeId: "src1" }, order: 2 }
const T1: TextObject = { id: "t1", x: 420, y: 160, text: "Hi", fontFamily: "Helvetica", fontSize: 24, color: "#000000", frameId: "vf1", order: 3 }

function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

interface Host {
    graph: Graph
    bridge: GraphCommandBridge | null
    undo: () => void
    redo: () => void
    cursor: () => number
    /** Every action the board emitted, in order. */
    actions: NodeGraphAction[]
}

function RoundTrip({ initial, host, store }: { initial: Graph; host: { current: Host }; store: PlaybackStore }) {
    const { graph, handleAction, actionLog, undo, redo } = useGraphActions(initial)
    host.current.graph = graph
    host.current.undo = undo
    host.current.redo = redo
    host.current.cursor = () => actionLog.getCursor()
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => { host.current.actions.push(a); handleAction(a) }}
            onBridgeReady={b => { host.current.bridge = b }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            playbackStore={store}
        />
    )
}

function mount(): { current: Host } {
    const host: { current: Host } = { current: { graph: { nodes: [], connections: [] }, bridge: null, undo: () => {}, redo: () => {}, cursor: () => 0, actions: [] } }
    magerie.setWindowSize(1200, 900)
    const annotations = { strokes: [], paths: [P1, P2], groups: [G1], images: [I1], texts: [T1] }
    mountTestHarness(<RoundTrip initial={{ nodes: [frame()], connections: [], annotations }} host={host} store={texturedStore()} />)
    flushAll()
    advanceFrames(2)
    hideFrameContents()
    return host
}

function tap(x: number, y: number) {
    clickAt(x, y)
    advanceFrames(1)
}

function key(k: string, code: string, modifiers?: number) {
    pressKey(k, code, modifiers)
    magerie.forceRender()
    flushAll()
}

function memberIds(h: { current: Host }): string[] {
    const a = h.current.graph.annotations!
    return [...(a.paths ?? []), ...(a.groups ?? []), ...(a.images ?? []), ...(a.texts ?? [])].map(x => x.id)
}

/** Picks the member at (x, y), copies it with Cmd+D (the copy is then the
 *  selection) and undoes the copy. Returns the copy's ids, the ones the
 *  selection may still hold; the board is back to the mount's members. */
function staleCopy(h: { current: Host }, x: number, y: number): string[] {
    tap(x, y)
    const before = new Set(memberIds(h))
    expect(h.current.bridge!.hasMemberSelection()).toBe(true)
    key("d", "KeyD", CMD)
    const made = memberIds(h).filter(id => !before.has(id))
    expect(made.length).toBeGreaterThan(0)
    h.current.undo()
    flushAll()
    advanceFrames(1)
    expect(memberIds(h).sort()).toEqual([...before].sort())
    return made
}

/** The emitted actions since `from`, the fields that say what they touch. */
function emitted(h: { current: Host }, from: number): unknown[] {
    return h.current.actions.slice(from).map(a => {
        const { type, ...rest } = a as { type: string } & Record<string, unknown>
        const touched: Record<string, unknown> = { type }
        for (const k of ["pathIds", "pathId", "groupId", "groupIds", "elementId", "elementIds", "nodeIds"]) if (k in rest) touched[k] = rest[k]
        return touched
    })
}

function titleClick() {
    const t = magerie.findElementByTestId("node-title-vf1")!.getScreenRect()
    tap(t.x + t.width / 2, t.y + t.height / 2)
}

const leftOf = (h: { current: Host }, id: string) => Math.min(...h.current.graph.annotations!.paths!.find(p => p.id === id)!.anchors.map(q => q.x))

const MEMBERS = ["g1", "i1", "p1", "p2", "t1"]
const selected = (h: { current: Host }) => h.current.bridge!.hasMemberSelection()

describe("frame member selection: an undo that takes a selected copy away drops it", () => {
    // Before 1b: the id stayed selected and the selection layer stayed up.
    test("a path's copy: nothing stays selected, the selection layer goes", () => {
        const host = mount()
        expect(elementExists("vector-selection-layer")).toBe(false)
        staleCopy(host, 160, 170)
        expect({ selected: selected(host), selectionLayer: elementExists("vector-selection-layer") })
            .toEqual({ selected: false, selectionLayer: false })
    })

    // Before 1b: Delete sent a removeVectorPaths for the missing id.
    test("Delete after it sends nothing", () => {
        const host = mount()
        staleCopy(host, 160, 170)
        const from = host.current.actions.length
        key("Backspace", "Backspace")
        expect({ emitted: emitted(host, from), members: memberIds(host).sort(), selected: selected(host) })
            .toEqual({ emitted: [], members: MEMBERS, selected: false })
    })

    // Before 1b: the stale id kept the members scope up, and Delete kept the Frame.
    test("the Frame selected after it: Delete deletes the Frame", () => {
        const host = mount()
        staleCopy(host, 160, 170)
        titleClick()
        expect({ nodes: host.current.bridge!.getSelectedNodeIds(), selected: selected(host) }).toEqual({ nodes: ["vf1"], selected: false })
        key("Backspace", "Backspace")
        expect(host.current.graph.nodes.map(n => n.id)).toEqual([])
    })

    // Before 1b: redo brought the copy back selected, and an arrow moved it.
    test("redo brings the copy back unselected: an arrow moves nothing", () => {
        const host = mount()
        const [copy] = staleCopy(host, 160, 170)
        host.current.redo()
        flushAll()
        advanceFrames(1)
        expect({ back: memberIds(host).includes(copy), selected: selected(host) }).toEqual({ back: true, selected: false })
        const x0 = leftOf(host, copy), p1x = leftOf(host, "p1")
        key("ArrowRight", "ArrowRight")
        expect({ copy: leftOf(host, copy) - x0, p1: leftOf(host, "p1") - p1x }).toEqual({ copy: 0, p1: 0 })
    })

    // Before 1b: Cmd+G made no group either, and the stale selection stayed.
    test("Cmd+G after it makes no group (a live one does)", () => {
        const live = mount()
        tap(160, 170)
        key("g", "KeyG", CMD)
        expect((live.current.graph.annotations!.groups ?? []).length).toBe(2)

        const host = mount()
        staleCopy(host, 160, 170)
        const from = host.current.actions.length
        key("g", "KeyG", CMD)
        expect({ emitted: emitted(host, from), selected: selected(host) }).toEqual({ emitted: [], selected: false })
    })

    // Before 1b: the group's id stayed selected until a Delete cleared it.
    test("a group's copy: nothing stays selected, Delete sends nothing", () => {
        const host = mount()
        const made = staleCopy(host, 250, 160)
        expect(made.length).toBe(2)   // the group's copy and its member's
        expect(selected(host)).toBe(false)
        const from = host.current.actions.length
        key("Backspace", "Backspace")
        expect({ emitted: emitted(host, from), members: memberIds(host).sort() }).toEqual({ emitted: [], members: MEMBERS })
    })

    // Before 1b: Delete sent a removeFrameImage for the missing id.
    test("an image's copy: nothing stays selected, Delete sends nothing", () => {
        const host = mount()
        staleCopy(host, 330, 280)
        expect(selected(host)).toBe(false)
        const from = host.current.actions.length
        key("Backspace", "Backspace")
        expect({ emitted: emitted(host, from), members: memberIds(host).sort() }).toEqual({ emitted: [], members: MEMBERS })
    })

    // Before 1b: the text tool's selection kept the id too.
    test("a text's copy: nothing stays selected", () => {
        const host = mount()
        const made = staleCopy(host, 430, 172)
        expect({ made: made.length, selected: selected(host) }).toEqual({ made: 1, selected: false })
    })
})

describe("frame member selection: an empty-board click lets go of every kind", () => {
    const box = () => elementExists("lasso-transform-handle-corner-br")
    const EMPTY = [900, 800] as const

    // Before 3c: the image stayed selected; a path, a group and a text let go.
    test("a path, a group, an image and a text each leave the selection", () => {
        const picks = { path: [160, 170], group: [250, 160], image: [330, 280], text: [430, 172] } as const
        const seen = Object.entries(picks).map(([kind, [x, y]]) => {
            const host = mount()
            tap(x, y)
            const picked = selected(host)
            tap(...EMPTY)
            return { kind, picked, after: selected(host) }
        })
        expect(seen).toEqual(Object.keys(picks).map(kind => ({ kind, picked: true, after: false })))
    })

    // Before 3c: the box stayed up and Delete sent removeFrameImage.
    test("an image's box goes, and Delete after it sends nothing", () => {
        const host = mount()
        tap(330, 280)
        expect({ selected: selected(host), box: box() }).toEqual({ selected: true, box: true })
        tap(...EMPTY)
        const after = { selected: selected(host), box: box() }
        const from = host.current.actions.length
        key("Backspace", "Backspace")
        expect({ after, emitted: emitted(host, from), members: memberIds(host).sort() })
            .toEqual({ after: { selected: false, box: false }, emitted: [], members: MEMBERS })
    })
})
