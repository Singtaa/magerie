// A lone member beside a selected group is a mixed selection: a path shows no
// box of its own and no anchor chrome (whose Delete would take the key from
// the group's), and an image no box of its own. Alone, each shows its box,
// and the path's anchors open on Enter. The arrow key is the liveness
// gate: it moves both picks only when both really are selected.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300. p1 and the image i1 loose; p2, p3 in g1.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, clickAt, pressKey, elementExists, getPathBounds } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, Graph, GraphNode } from "../src/node-graph"
import type { VectorPath, VectorGroup, FrameImageElement } from "../src/graph-model"
import { PlaybackStore } from "../src/pipeline"

const SHIFT = magerie.Modifier.Shift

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
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", ...(parentId ? { parentId } : {}),
    }
}

const G1: VectorGroup = { id: "g1", frameId: "vf1", order: 1 }
const PATHS = [
    rect("p1", 130, 140, 60, 60, 0),
    rect("p2", 230, 140, 40, 40, 0, "g1"),
    rect("p3", 290, 140, 40, 40, 1, "g1"),
]
const I1: FrameImageElement = { id: "i1", frameId: "vf1", x: 300, y: 250, width: 60, height: 60, source: { kind: "node", nodeId: "src1" }, order: 2 }

function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

function RoundTrip({ initial, host, store }: { initial: Graph; host: { current: Graph }; store: PlaybackStore }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.current = graph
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

function mount(): { current: Graph } {
    const host: { current: Graph } = { current: { nodes: [], connections: [] } }
    magerie.setWindowSize(1200, 900)
    const initial: Graph = { nodes: [frame()], connections: [], annotations: { strokes: [], paths: PATHS, groups: [G1], images: [I1] } }
    mountTestHarness(<RoundTrip initial={initial} host={host} store={texturedStore()} />)
    flushAll()
    hideFrameContents()
    advanceFrames(2)
    return host
}

function tap(x: number, y: number, modifiers = 0) {
    clickAt(x, y, modifiers ? { modifiers } : undefined)
    advanceFrames(1)
}

/** Drawn left edge of a member (a grouped path through its group's rest translate). */
function left(h: { current: Graph }, id: string): number {
    const a = h.current.annotations!
    const img = a.images?.find(e => e.id === id)
    if (img) return img.x
    const p = a.paths!.find(q => q.id === id)!
    const tx = a.groups?.find(g => g.id === p.parentId)?.transform?.translate.x ?? 0
    return Math.min(...p.anchors.map(q => q.x)) + tx
}

/** Arrow right, then left: whether the press moved both members. */
function bothSelected(h: { current: Graph }, a: string, b: string): boolean {
    const [a0, b0] = [left(h, a), left(h, b)]
    pressKey("ArrowRight", "ArrowRight")
    advanceFrames(1)
    const [a1, b1] = [left(h, a), left(h, b)]
    pressKey("ArrowLeft", "ArrowLeft")
    advanceFrames(1)
    return a1 !== a0 && b1 !== b0
}

/** A path's edit chrome: its anchors and body. */
const anchorChrome = () => ({ anchors: elementExists("vector-anchor-0"), body: elementExists("vector-body") })

/** A transform box on a 60 x 60 member's own rect, centred at (cx, cy): its
 *  size plus the outline's stroke (a group's box, if one shows, sits
 *  elsewhere and is wider). */
function ownBox(cx: number, cy: number): boolean {
    const b = elementExists("lasso-transform-bbox") ? getPathBounds("lasso-transform-bbox") : null
    if (!b) return false
    const centred = Math.abs(b.x + b.width / 2 - cx) < 1 && Math.abs(b.y + b.height / 2 - cy) < 1
    return centred && b.width >= 60 && b.width < 66 && b.height >= 60 && b.height < 66
}
const pathBox = () => ownBox(160, 170)
const imageBox = () => ownBox(330, 280)

describe("frame edit path: a lone member beside a selected group is a mixed selection", () => {
    test("the path alone: its box, and Enter opens its anchors (control)", () => {
        mount()
        tap(160, 170)
        expect(pathBox()).toBe(true)
        pressKey("Enter", "Enter")
        advanceFrames(1)
        expect(anchorChrome()).toEqual({ anchors: true, body: true })
    })

    test("a group, then Shift+click the loose path: no box of its own, no anchors", () => {
        const host = mount()
        tap(250, 160)
        tap(160, 170, SHIFT)
        expect(bothSelected(host, "p1", "p2")).toBe(true)
        expect(pathBox()).toBe(false)
        expect(anchorChrome()).toEqual({ anchors: false, body: false })
    })

    test("the loose path, then Shift+click the group: no box of its own, no anchors", () => {
        const host = mount()
        tap(160, 170)
        tap(250, 160, SHIFT)
        expect(bothSelected(host, "p1", "p2")).toBe(true)
        expect(pathBox()).toBe(false)
        expect(anchorChrome()).toEqual({ anchors: false, body: false })
    })

    test("the image alone: its own box (control)", () => {
        mount()
        tap(330, 280)
        expect(imageBox()).toBe(true)
    })

    test("a group, then Shift+click the image: no box of the image's own", () => {
        const host = mount()
        tap(250, 160)
        tap(330, 280, SHIFT)
        expect(bothSelected(host, "i1", "p2")).toBe(true)
        expect(imageBox()).toBe(false)
    })
})
