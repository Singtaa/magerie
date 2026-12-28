// Every Frame member's eye and lock (#1009, Figma parity): a path, an image or
// a text stores its own visible / locked, as a group does. Hidden: the board,
// the raster, the bounds and the Lottie export leave it out. Locked: drawn,
// but a press falls through it and snapping ignores it, while Contents can
// still pick it. In an animated Frame the eye keeps writing the state or the
// key (THE RULE). Every press, from a Contents row or Cmd+Shift+H / L, is one
// hideLockVectorItems and one undo step.

import React, { useEffect, useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, elementExists, pressKey, getVisibility, pixelAt, primaryModifier, pointerSequence, getElement, scratchFolder, removeScratchFolder } from "./framework"
import { showFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { applyGraphAction, computeFrameMembers, useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import { frameMemberBoxes } from "../src/node-graph/frame/frameSnapBounds"
import { marqueeHits } from "../src/node-graph/frame/frameMarquee"
import { useLottieExport } from "../src/app"
import type { LottieAnimation } from "../src/lottie/types"
import { normalizeAnnotations } from "../src/graph-model"
import type { Graph, GraphNode, VectorAnchor, VectorPath, FrameImageElement, TextObject } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"

const A = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const SHIFT = magerie.Modifier.Shift

function frame(id: string, x: number, y: number, w: number, h: number, extra: Record<string, unknown> = {}): GraphNode {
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
const image = (id: string, extra: Partial<FrameImageElement> = {}): FrameImageElement =>
    ({ id, frameId: "vf1", x: 150, y: 260, width: 40, height: 40, source: { kind: "asset", assetRef: "a" }, ...extra })
const text = (id: string, extra: Partial<TextObject> = {}): TextObject =>
    // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
    ({ id, frameId: "vf1", x: 150, y: 320, text: "Hi", fontFamily: "", fontSize: 12, color: "#fff", ...extra }) as TextObject

function graphOf(annotations: Graph["annotations"], params: Record<string, unknown> = {}): Graph {
    return { nodes: [frame("vf1", 100, 100, 400, 300, params)], connections: [], annotations }
}
const hideLock = (items: { kind: "path" | "image" | "text" | "group"; id: string }[], flags: { visible?: boolean; locked?: boolean }): NodeGraphAction =>
    ({ type: "hideLockVectorItems", items, ...flags })

/** The app's round trip: NodeGraph emits, useGraphActions applies, the graph
 *  flows back in. */
interface Host { graph: Graph; undo: () => void; cursor: () => number }
function RoundTrip({ initial, host, log }: { initial: Graph; host: { current: Host | null }; log: NodeGraphAction[] }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    host.current = { graph, undo, cursor: () => actionLog.getCursor() }
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }}
            activeDesignTool="pointer"
            initialViewport={{ x: PAN, y: 0, scale: 1 }}
        />
    )
}
/** The board panned right, so Contents, left of the Frame, covers none of
 *  it. The helpers below take board points and give them back. */
const PAN = 200
function mount(annotations: Graph["annotations"], params: Record<string, unknown> = {}) {
    const host: { current: Host | null } = { current: null }
    const log: NodeGraphAction[] = []
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={graphOf(annotations, params)} host={host} log={log} />)
    flushAll()
    return { host, log }
}
function tap(x: number, y: number, modifiers = 0) {
    pointerSequence([{ type: "down", x: x + PAN, y, modifiers }])
    pointerSequence([{ type: "up", x: x + PAN, y, modifiers }])
    magerie.forceRender(); flushAll()
}
function drag(x0: number, y0: number, x1: number, y1: number, modifiers?: number) {
    pointerSequence([{ type: "down", x: x0 + PAN, y: y0, modifiers }])
    for (let i = 1; i <= 4; i++) pointerSequence([{ type: "move", x: x0 + PAN + (x1 - x0) * i / 4, y: y0 + (y1 - y0) * i / 4, modifiers }])
    pointerSequence([{ type: "up", x: x1 + PAN, y: y1, modifiers }])
}
const isRed = (x: number, y: number) => { magerie.forceRender(); const p = pixelAt(x + PAN, y); return p.r > 200 && p.g < 80 && p.b < 80 }
const presses = (log: NodeGraphAction[]) => log.filter(a => a.type === "hideLockVectorItems")
const pathOf = (host: { current: Host | null }, id: string) => host.current!.graph.annotations!.paths!.find(p => p.id === id)!
function openContents() {
    showFrameContents()
    flushAll()
}
/** Whether the path is selected: its selection border shows. */
const picked = (id: string) => elementExists(`vector-path-selection-${id}`)
/** The one picked path's box as [x, y, width, height], from its corner handles, or null. */
function pickedBox(id: string): [number, number, number, number] | null {
    if (!picked(id) || !elementExists("lasso-transform-handle-corner-tl")) return null
    const centre = (testId: string) => { const r = getElement(testId).getScreenRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }
    const tl = centre("lasso-transform-handle-corner-tl"), br = centre("lasso-transform-handle-corner-br")
    return [Math.round(tl.x - PAN), Math.round(tl.y), Math.round(br.x - tl.x), Math.round(br.y - tl.y)]
}
/** Bar m1 at (150, 150)..(250, 190); m2 below it at y 230..270. */
const twoBars = () => ({ strokes: [], paths: [bar("m1", 150, 150, "vf1"), bar("m2", 150, 230, "vf1")] })

describe("member eye and lock (#1009): the model", () => {
    test("a still Frame's member stores its own flags; showing and unlocking store nothing", () => {
        let g = graphOf({ strokes: [], paths: [bar("m1", 150, 150, "vf1")], groups: [], images: [image("i1")], texts: [text("t1")] })
        const all = [{ kind: "path" as const, id: "m1" }, { kind: "image" as const, id: "i1" }, { kind: "text" as const, id: "t1" }]
        g = applyGraphAction(g, hideLock(all, { visible: false }))
        g = applyGraphAction(g, hideLock(all, { locked: true }))
        const a = g.annotations!
        expect([a.paths![0].visible, a.images![0].visible, a.texts![0].visible]).toEqual([false, false, false])
        expect([a.paths![0].locked, a.images![0].locked, a.texts![0].locked]).toEqual([true, true, true])
        // No key or state: the Frame is still.
        expect(g.nodes[0].params!.keyframes).toBe(undefined)
        g = applyGraphAction(g, hideLock(all, { visible: true, locked: false }))
        for (const m of [g.annotations!.paths![0], g.annotations!.images![0], g.annotations!.texts![0]]) {
            expect(["visible" in m, "locked" in m]).toEqual([false, false])
        }
    })

    test("in an animated Frame the eye keys the playhead, and a show clears a stored hide too", () => {
        let g = graphOf({ strokes: [], paths: [bar("m1", 150, 150, "vf1"), bar("m2", 150, 230, "vf1", { visible: false })] }, { keyframes: { playhead: 0.5, tracks: {} } })
        g = applyGraphAction(g, hideLock([{ kind: "path", id: "m1" }], { visible: false }))
        const tracks = (g.nodes[0].params!.keyframes as FrameKeyframes).tracks
        expect(tracks.m1?.visible?.find(k => k.t === 0.5)?.v).toBe(false)
        // THE RULE: the key, not the member's own flag (hidden in every state).
        expect("visible" in g.annotations!.paths![0]).toBe(false)
        // m2 was hidden while the Frame was still: the eye shows it.
        g = applyGraphAction(g, hideLock([{ kind: "path", id: "m2" }], { visible: true }))
        expect("visible" in g.annotations!.paths![1]).toBe(false)
        expect((g.nodes[0].params!.keyframes as FrameKeyframes).tracks.m2).toBeUndefined()
        // The lock is always the member's own, animated or not.
        g = applyGraphAction(g, hideLock([{ kind: "path", id: "m1" }], { locked: true }))
        expect(g.annotations!.paths![0].locked).toBe(true)
    })

    test("a loose path takes no flags: nothing would draw them", () => {
        const g = applyGraphAction(graphOf({ strokes: [], paths: [{ ...bar("w", 600, 150, "vf1"), frameId: undefined }] }), hideLock([{ kind: "path", id: "w" }], { visible: false, locked: true }))
        const w = g.annotations!.paths![0]
        expect(["visible" in w, "locked" in w]).toEqual([false, false])
    })

    test("a file keeps them", () => {
        const a = normalizeAnnotations(JSON.parse(JSON.stringify({ paths: [bar("m1", 0, 0, "vf1", { visible: false, locked: true })], images: [image("i1", { locked: true })], texts: [text("t1", { visible: false })] })))!
        expect([a.paths![0].visible, a.paths![0].locked, a.images![0].locked, a.texts![0].visible]).toEqual([false, true, true, false])
    })
})

describe("member eye and lock (#1009): a hidden member", () => {
    test("the raster leaves out a hidden path, image and text", () => {
        const node = frame("vf1", 0, 0, 400, 300)
        const ids = (hidden: boolean) => computeFrameMembers(node,
            [bar("p1", 10, 10, "vf1", hidden ? { visible: false } : {}), bar("p2", 10, 60, "vf1")], [],
            [image("i1", hidden ? { visible: false } : {})], [text("t1", hidden ? { visible: false } : {})]).map(m => m.id).sort()
        // Liveness: all four, shown.
        expect(ids(false)).toEqual(["i1", "p1", "p2", "t1"])
        expect(ids(true)).toEqual(["p2"])
    })

    test("snapping and the bounds leave out a hidden member and a locked one", () => {
        const scene = (flags: Partial<VectorPath>) => ({
            frame: frame("vf1", 0, 0, 400, 300), groups: [], images: [], texts: [],
            paths: [bar("p1", 10, 10, "vf1", flags), bar("p2", 10, 60, "vf1")],
        })
        expect(frameMemberBoxes(scene({})).map(b => b.id).sort()).toEqual(["p1", "p2"])
        expect(frameMemberBoxes(scene({ visible: false })).map(b => b.id)).toEqual(["p2"])
        expect(frameMemberBoxes(scene({ locked: true })).map(b => b.id)).toEqual(["p2"])
    })

    test("Export Lottie writes no layer for a hidden member", () => {
        function Harness({ graph, onReady }: { graph: Graph; onReady: (press: (id: string, args: Record<string, unknown>) => void) => void }) {
            const graphRef = useRef<Graph>(graph)
            const dispatchRef = useRef(() => {})
            const { handleLottieExportFromNode } = useLottieExport({ graphRef, dispatchGraphActionRef: dispatchRef as never })
            // eslint-disable-next-line react-hooks/exhaustive-deps -- once, at mount
            useEffect(() => { onReady(handleLottieExportFromNode) }, [])
            return null
        }
        const node = frame("f1", 0, 0, 400, 300, { lastBakeAt: 0, keyframes: { fps: 10, duration: 1, playhead: 0, tracks: {} } })
        const graph = { nodes: [node], connections: [], annotations: { paths: [bar("p1", 60, 100, "f1"), bar("p2", 260, 100, "f1", { visible: false })], groups: [] } } as unknown as Graph
        let press: ((id: string, args: Record<string, unknown>) => void) | null = null
        mountTestHarness(<Harness graph={graph} onReady={p => { press = p }} />)
        flushAll()
        const dir = scratchFolder("magerie-1009-lottie")
        magerie.fs.mkdir(dir, true)
        try {
            const file = magerie.fs.join(dir, "f.json")
            press!("f1", { path: file })
            const r = magerie.fs.readFile(file)
            expect(r.ok).toBe(true)
            if (!r.ok) return
            const anim = JSON.parse(r.value) as LottieAnimation
            expect(anim.layers.length).toBe(1)
        } finally {
            removeScratchFolder(dir)
        }
    })

    test("the Contents eye on a still Frame's member hides it on the board, one undo step", () => {
        const { host, log } = mount(twoBars())
        openContents()
        expect(getVisibility("vector-path-m1").isOccluded).toBe(false)
        expect(isRed(200, 170)).toBe(true)
        const before = host.current!.cursor()
        expect(click("vfrow-eye-m1")).toBe(true)
        flushAll()
        expect(presses(log)).toHaveLength(1)
        expect(pathOf(host, "m1").visible).toBe(false)
        expect(isRed(200, 170)).toBe(false)
        // Its row dims and its eye closes; m2 is untouched.
        expect(isRed(200, 250)).toBe(true)
        expect(host.current!.cursor()).toBe(before + 1)
        host.current!.undo()
        flushAll()
        expect("visible" in pathOf(host, "m1")).toBe(false)
        expect(isRed(200, 170)).toBe(true)
    })
})

describe("member eye and lock (#1009): a locked member", () => {
    test("a marquee across it leaves it out, and a locked group's subtree", () => {
        const g = graphOf({
            strokes: [],
            groups: [{ id: "gL", frameId: "vf1", name: "G", order: 0, locked: true }],
            paths: [bar("m1", 150, 150, "vf1", { locked: true }), bar("m2", 150, 230, "vf1"), bar("m3", 300, 150, "vf1", { parentId: "gL" })],
        })
        const src = { nodes: g.nodes, paths: g.annotations!.paths!, groups: g.annotations!.groups!, images: [], texts: [] }
        const hits = marqueeHits(src, { minX: 0, minY: 0, maxX: 1000, maxY: 1000 }, false)
        // Liveness: the open bar is picked.
        expect(hits.paths).toEqual(["m2"])
        expect(hits.groups).toEqual([])
        expect(marqueeHits(src, { minX: 0, minY: 0, maxX: 1000, maxY: 1000 }, true).paths).toEqual(["m2"])
    })

    test("drawn, but a press falls through it; the Contents lock is one undo step", () => {
        const { host, log } = mount(twoBars())
        // Liveness: a press on m1 picks it.
        tap(200, 170)
        expect(picked("m1")).toBe(true)
        tap(300, 650)
        expect(picked("m1")).toBe(false)
        openContents()
        const before = host.current!.cursor()
        expect(click("vfrow-lock-m1")).toBe(true)
        flushAll()
        expect(presses(log)).toHaveLength(1)
        expect(pathOf(host, "m1").locked).toBe(true)
        expect(host.current!.cursor()).toBe(before + 1)
        // Each empty-board tap in its own spot: two in one spot within 300 ms
        // are a double-click, which opens Omni.
        tap(340, 650)
        expect(isRed(200, 170)).toBe(true)
        tap(200, 170)
        expect(picked("m1")).toBe(false)
        host.current!.undo()
        flushAll()
        tap(380, 650)
        tap(200, 170)
        expect(picked("m1")).toBe(true)
    })

    test("an Alt+drag on it lands on what is under it: the Frame's body draws a selection box, which skips it", () => {
        const { host, log } = mount({ strokes: [], paths: [bar("m1", 150, 150, "vf1", { locked: true }), bar("m2", 150, 230, "vf1")] })
        // From m1 (150..250 x 150..190) down into m2 (y 230..270).
        drag(200, 170, 230, 240, magerie.Modifier.Alt)
        magerie.forceRender(); flushAll()
        // Liveness: the press reached the Frame's body, whose box picked m2
        // alone: m2's own box shows, not m1's.
        expect(picked("m1")).toBe(false)
        expect(pickedBox("m2")).toEqual([150, 230, 100, 40])
        expect(log.filter(a => a.type === "updateVectorPath")).toHaveLength(0)
        const f = host.current!.graph.nodes.find(n => n.id === "vf1")!
        expect([f.x, f.y]).toEqual([100, 100])
    })

    test("picked in Contents, it gets no box and stays drawn, and Enter opens no points", () => {
        mount({ strokes: [], paths: [bar("m1", 150, 150, "vf1", { locked: true }), bar("m2", 150, 230, "vf1")] })
        openContents()
        // Liveness: an unlocked row's pick shows its box.
        click("vfrow-m2")
        flushAll()
        expect(pickedBox("m2")).toEqual([150, 230, 100, 40])
        click("vfrow-m1")
        flushAll()
        expect(picked("m1")).toBe(true)
        expect(elementExists("lasso-transform-handle-corner-tl")).toBe(false)
        // The board layer leaves out the path the chrome draws; with no
        // chrome, it must still draw m1.
        expect(isRed(200, 170)).toBe(true)
        pressKey("Enter", "Enter")
        expect(elementExists("vector-body")).toBe(false)
        // Unlocked, it shows its box: the Enter pressed while locked left
        // no points waiting to open.
        expect(click("vfrow-lock-m1")).toBe(true)
        flushAll()
        expect(pickedBox("m1")).toEqual([150, 150, 100, 40])
        expect(elementExists("vector-body")).toBe(false)
    })
})

describe("member eye and lock (#1009): the keys", () => {
    test("Cmd+Shift+H hides a still Frame's member and shows it again; Cmd+Shift+L locks it", () => {
        const { host, log } = mount(twoBars())
        tap(200, 170)
        expect(picked("m1")).toBe(true)
        pressKey("h", "KeyH", primaryModifier() | SHIFT)
        expect(presses(log)).toHaveLength(1)
        expect(pathOf(host, "m1").visible).toBe(false)
        expect(isRed(200, 170)).toBe(false)
        pressKey("h", "KeyH", primaryModifier() | SHIFT)
        expect("visible" in pathOf(host, "m1")).toBe(false)
        expect(isRed(200, 170)).toBe(true)
        pressKey("l", "KeyL", primaryModifier() | SHIFT)
        expect(pathOf(host, "m1").locked).toBe(true)
        expect(presses(log)).toHaveLength(3)
    })
})
