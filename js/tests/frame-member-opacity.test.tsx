// A member's rest opacity (#998, docs/frame-hierarchy-design.md): a path, an
// image or a text has its own opacity, and a state's or a key's multiplies
// over it. The board, the raster and the Lottie export draw it alike;
// Ungroup and a drag in Contents keep what is drawn, as they keep geometry;
// on a still Frame, Contents' Opacity edits it.

import React, { useEffect, useRef } from "react"
import { describe, describeIf, test, beforeEach, expect, mountTestHarness, flushAll, click, type, pressKey, clearInput, elementExists, getText, getVisibility, pixelAt, scratchFolder, removeScratchFolder } from "./framework"
import { hideFrameContents, showFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { computeFrameMembers, applyUngroupVectorGroup, applyReparentVectorItem, reexpressStructure, applyReexpression, useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import { imageMemberPlacement, textMemberPlacement } from "../src/node-graph/frame/frameMemberPlacement"
import { groupIndex, parentChainOpacity } from "../src/pipeline-core"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { useLottieExport } from "../src/app"
import type { LottieAnimation } from "../src/lottie/types"
import { createMockContext } from "./test-helpers"
import type { Graph, GraphNode, VectorAnchor, VectorPath, VectorGroup, VectorGroupTransform, FrameImageElement, TextObject } from "../src/graph-model"
import type { FrameKeyframes, FrameState } from "../src/node-types"

const A = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const XF = (o: Partial<VectorGroupTransform>): VectorGroupTransform => ({
    pivot: { x: 0, y: 0 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, opacity: 1, ...o,
})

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

/** The app's round trip: NodeGraph emits, useGraphActions applies, the graph
 *  flows back in. `host` exposes the live graph and undo. */
interface Host { graph: Graph; undo: () => void }
function RoundTrip({ initial, host, log }: { initial: Graph; host: { current: Host | null }; log: NodeGraphAction[] }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    const ref = useRef<Host | null>(null)
    ref.current = { graph, undo }
    host.current = ref.current
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}

function mount(annotations: Graph["annotations"], params: Record<string, unknown> = {}) {
    const host: { current: Host | null } = { current: null }
    const log: NodeGraphAction[] = []
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={{ nodes: [frame("vf1", 100, 100, 400, 300, params)], connections: [], annotations }} host={host} log={log} />)
    flushAll()
    return { host, log }
}

/** The board's colour at a bar's centre, after checking nothing covers it. */
function colourOf(id: string, x: number, y: number) {
    const v = getVisibility(`vector-path-${id}`)
    if (v.isOccluded) throw new Error(`${id} is covered by ${v.occludedBy}`)
    magerie.forceRender()
    return pixelAt(x, y)
}
const near = (a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }, tol = 3) =>
    Math.abs(a.r - b.r) <= tol && Math.abs(a.g - b.g) <= tol && Math.abs(a.b - b.b) <= tol

/** The one-member slider's typed entry (an animated Frame's row). */
function typeSlider(valueTestID: string, text: string): void {
    click(valueTestID)
    flushAll()
    expect(elementExists("node-slider-edit")).toBe(true)
    clearInput("node-slider-edit")
    type("node-slider-edit", text)
    pressKey("Enter", "Enter")
    flushAll()
}

function typeField(valueTestID: string, text: string): void {
    click(valueTestID)
    flushAll()
    expect(elementExists("number-control-edit")).toBe(true)
    clearInput("number-control-edit")
    type("number-control-edit", text)
    pressKey("Enter", "Enter")
    flushAll()
}

const pathOf = (host: { current: Host | null }, id: string) => host.current!.graph.annotations!.paths!.find(p => p.id === id)!

describe("member rest opacity (#998): drawn by every reader", () => {
    test("the board draws a 50% bar halfway between its colour and what is under it", () => {
        mount({ strokes: [], paths: [bar("faded", 150, 150, "vf1", { opacity: 0.5 }), bar("solid", 150, 230, "vf1")] })
        const faded = colourOf("faded", 200, 170)
        const solid = colourOf("solid", 200, 250)
        // Under the bars: the Frame's own fill, beside them.
        magerie.forceRender()
        const under = pixelAt(300, 170)
        const half = { r: (solid.r + under.r) / 2, g: (solid.g + under.g) / 2, b: (solid.b + under.b) / 2 }
        expect(near(faded, half, 6)).toBe(true)
    })

    test("an image's and a text's placement carry the rest under the override", () => {
        const img: FrameImageElement = { id: "i", frameId: "f", x: 0, y: 0, width: 10, height: 10, opacity: 0.5, source: { kind: "asset", assetRef: "a" } }
        const txt = { id: "t", frameId: "f", x: 0, y: 0, text: "Hi", fontFamily: "", fontSize: 12, color: "#fff", opacity: 0.4 } as TextObject
        expect(imageMemberPlacement(img, 0, 0, 0, 0, undefined).opacity).toBe(0.5)
        expect(imageMemberPlacement(img, 0, 0, 0, 0, { opacity: 0.5 }).opacity).toBe(0.25)
        expect(textMemberPlacement(txt, 0, 0, 0, 0, undefined).opacity).toBe(0.4)
        expect(Math.abs(textMemberPlacement(txt, 0, 0, 0, 0, { opacity: 0.5 }).opacity - 0.2) < 1e-9).toBe(true)
    })

    test("Export Lottie writes the rest into the layer's opacity", () => {
        function Harness({ graph, onReady }: { graph: Graph; onReady: (press: (id: string, args: Record<string, unknown>) => void) => void }) {
            const graphRef = useRef<Graph>(graph)
            const dispatchRef = useRef(() => {})
            const { handleLottieExportFromNode } = useLottieExport({ graphRef, dispatchGraphActionRef: dispatchRef as never })
            useEffect(() => { onReady(handleLottieExportFromNode) }, [])
            return null
        }
        // p3 sits in a turned group, a precomp (#995): its rest is its own
        // layer's, inside the precomp, and the precomp's opacity stays the group's.
        const node = frame("f1", 0, 0, 400, 300, { lastBakeAt: 0, keyframes: { fps: 10, duration: 1, playhead: 0, tracks: {} } })
        const turned: VectorGroup = { id: "g", frameId: "f1", order: 0, name: "Turned", transform: XF({ pivot: { x: 200, y: 200 }, rotation: 0.3 }) }
        const paths = [bar("p1", 60, 100, "f1", { opacity: 0.5 }), bar("p2", 260, 100, "f1"), bar("p3", 160, 200, "f1", { opacity: 0.5, parentId: "g" })]
        const graph = { nodes: [node], connections: [], annotations: { paths, groups: [turned] } } as unknown as Graph
        let press: ((id: string, args: Record<string, unknown>) => void) | null = null
        mountTestHarness(<Harness graph={graph} onReady={p => { press = p }} />)
        flushAll()
        const dir = scratchFolder("magerie-998-lottie")
        magerie.fs.mkdir(dir, true)
        try {
            const file = magerie.fs.join(dir, "f.json")
            press!("f1", { path: file })
            const r = magerie.fs.readFile(file)
            expect(r.ok).toBe(true)
            if (!r.ok) return
            const anim = JSON.parse(r.value) as LottieAnimation
            const byName = new Map(anim.layers.map(l => [l.nm, l]))
            expect(byName.get("Path 1")!.ks.o as unknown).toEqual({ a: 0, k: [50] })
            expect(byName.get("Path 2")!.ks.o as unknown).toEqual({ a: 0, k: [100] })
            const pre = byName.get("Turned")!
            expect(pre.ty).toBe(0)
            expect(pre.ks.o as unknown).toEqual({ a: 0, k: [100] })
            const inside = anim.assets!.find(a => a.id === pre.refId)!.layers!.find(l => l.nm === "Path 3")!
            expect(inside.ks.o as unknown).toEqual({ a: 0, k: [50] })
        } finally {
            removeScratchFolder(dir)
        }
    })
})

describeIf(isGPUAvailable(), "member rest opacity (#998): the raster", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })

    test("a 50% member rasters at half alpha", async () => {
        const node = frame("f", 0, 0, 64, 64)
        const p: VectorPath = { id: "m1", anchors: [A(8, 8), A(40, 8), A(40, 40), A(8, 40)], closed: true, style: RED, frameId: "f", opacity: 0.5 }
        const members = computeFrameMembers(node, [p], [], [], [])
        const params = { width: 64, height: 64, backgroundColor: "transparent", clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [], _members: members }
        const out = (await vectorFrameNode.execute(params as never, createMockContext({ gpu })))[0].output
        if (out.type !== "image" || !out.handle.isGPU) throw new Error("the frame produced no GPU image")
        const px = gpu.readbackTexture(out.handle.textureId)
        if (!px) throw new Error("no readback")
        const alpha = px.data[(24 * 64 + 24) * 4 + 3]
        expect(Math.abs(alpha - 128) <= 3).toBe(true)
        gpu.releaseTexture(out.handle.textureId)
    })
})

// The re-expression as the reducer runs it (frame-hierarchy-reparent.test.tsx).
interface World { node: GraphNode; paths: VectorPath[]; groups: VectorGroup[]; images: FrameImageElement[]; texts: TextObject[] }
function edit(w: World, op: (w: World) => { paths: VectorPath[]; groups: VectorGroup[]; images?: FrameImageElement[]; texts?: TextObject[] }): { after: World; dropped: boolean } {
    const moved = op(w)
    const lists = { paths: moved.paths, groups: moved.groups, images: moved.images ?? w.images, texts: moved.texts ?? w.texts }
    const r = reexpressStructure(w.node, { paths: w.paths, groups: w.groups, images: w.images, texts: w.texts }, lists)
    const out = applyReexpression(lists, r)
    const node = r.frameParams ? { ...w.node, params: r.frameParams as unknown as Record<string, unknown> } : w.node
    return { after: { node, paths: out.paths, groups: out.groups, images: out.images, texts: out.texts }, dropped: !!r.droppedKeys }
}
/** A still Frame's drawn opacity: the rest under every ancestor's. */
function drawn(w: World, id: string): number {
    const g = w.groups.find(x => x.id === id)
    if (g) return (g.transform?.opacity ?? 1) * parentChainOpacity(groupIndex(w.groups), g.parentId)
    const e = [...w.paths, ...w.images, ...w.texts].find(x => x.id === id)!
    return (e.opacity ?? 1) * parentChainOpacity(groupIndex(w.groups), e.parentId)
}
const square = (id: string, parentId?: string, extra: Partial<VectorPath> = {}): VectorPath =>
    ({ ...bar(id, 140, 90, "f"), ...(parentId ? { parentId } : {}), ...extra })
const close = (a: number, b: number) => Math.abs(a - b) < 1e-9

describe("member rest opacity (#998): structural edits keep what is drawn", () => {
    const fadedG = (): VectorGroup => ({ id: "g", frameId: "f", order: 0, transform: XF({ opacity: 0.5 }) })

    test("Ungroup a 50% group: a path, an image, a text and a child group each keep their fade", () => {
        const w: World = {
            node: frame("f", 100, 50, 200, 200),
            paths: [square("p", "g")],
            groups: [fadedG(), { id: "child", frameId: "f", order: 1, parentId: "g", transform: XF({ opacity: 0.8 }) }],
            images: [{ id: "i", frameId: "f", parentId: "g", x: 150, y: 120, width: 30, height: 20, opacity: 0.6, source: { kind: "asset", assetRef: "a" } }],
            texts: [{ id: "t", frameId: "f", parentId: "child", x: 130, y: 80, text: "Hi", fontFamily: "", fontSize: 12, color: "#000" } as TextObject],
        }
        const ids = ["p", "i", "t", "child"]
        const before = ids.map(id => drawn(w, id))
        const { after } = edit(w, x => applyUngroupVectorGroup(x.paths, x.groups, "g", x.images, x.texts))
        expect(after.groups.map(g => g.id)).toEqual(["child"])
        ids.forEach((id, k) => expect(close(drawn(after, id), before[k])).toBe(true))
        expect(after.paths[0].opacity).toBe(0.5)
        expect(close(after.images[0].opacity!, 0.3)).toBe(true)
        expect(close(after.groups[0].transform!.opacity, 0.4)).toBe(true)
        // The text sits under the child group, which took the fade for it.
        expect(after.texts[0].opacity).toBe(undefined)
    })

    test("Ungroup bakes a keyed group opacity at the playhead", () => {
        const keyframes: FrameKeyframes = { fps: 10, duration: 1, playhead: 0.5, tracks: { g: { opacity: [{ t: 0, v: 1, ease: { kind: "linear" } }, { t: 1, v: 0 }] } } }
        const w: World = { node: frame("f", 100, 50, 200, 200, { keyframes }), paths: [square("p", "g")], groups: [{ ...fadedG(), transform: XF({ opacity: 0.8 }) }], images: [], texts: [] }
        const { after, dropped } = edit(w, x => applyUngroupVectorGroup(x.paths, x.groups, "g", x.images, x.texts))
        expect(dropped).toBe(true)
        // 0.8 at rest, the key halfway down at 0.5.
        expect(close(after.paths[0].opacity!, 0.4)).toBe(true)
    })

    test("a path dragged out of a faded group keeps its fade; one dragged in from clear keeps its look", () => {
        const w: World = { node: frame("f", 100, 50, 200, 200), paths: [square("p", "g"), square("q", undefined, { opacity: 0.5 })], groups: [fadedG()], images: [], texts: [] }
        const out = edit(w, x => applyReparentVectorItem(x.paths, x.groups, { kind: "path", id: "p", parentId: null, frameId: "f", order: 1 }, x.images, x.texts)).after
        expect(out.paths.find(p => p.id === "p")!.opacity).toBe(0.5)
        const into = edit(w, x => applyReparentVectorItem(x.paths, x.groups, { kind: "path", id: "q", parentId: "g", frameId: "f", order: 1 }, x.images, x.texts)).after
        // 0.5 under a 0.5 group would be 0.25: its rest goes to 1 instead,
        // stored as absent.
        expect("opacity" in into.paths.find(p => p.id === "q")!).toBe(false)
        expect(close(drawn(into, "q"), 0.5)).toBe(true)
    })

    test("into a fade it cannot undo, a member's rest stops at 1", () => {
        const w: World = { node: frame("f", 100, 50, 200, 200), paths: [square("p", "g"), square("r")], groups: [fadedG()], images: [], texts: [] }
        const into = edit(w, x => applyReparentVectorItem(x.paths, x.groups, { kind: "path", id: "r", parentId: "g", frameId: "f", order: 1 }, x.images, x.texts)).after
        expect("opacity" in into.paths.find(p => p.id === "r")!).toBe(false)
        expect(close(drawn(into, "r"), 0.5)).toBe(true)
    })
})

describe("member rest opacity (#998): the board's Ungroup and Contents' Opacity", () => {
    test("a 50% group's member keeps its drawn colour after Ungroup, in one undo step", () => {
        const g: VectorGroup = { id: "g1", frameId: "vf1", order: 0, transform: XF({ pivot: { x: 100, y: 70 }, opacity: 0.5 }) }
        const { host } = mount({ strokes: [], paths: [bar("m1", 150, 150, "vf1", { parentId: "g1" })], groups: [g] })
        // Each sample with Contents shut: open, it sits over the bar.
        const before = colourOf("m1", 200, 170)
        // Liveness: faded, not full red.
        if (!(before.g > 40 || before.r < 230)) throw new Error(`not faded: ${JSON.stringify(before)}`)
        showFrameContents()
        flushAll()
        click("vfrow-g1")
        flushAll()
        click("vector-frame-ungroup-btn-vf1")
        flushAll()
        expect(host.current!.graph.annotations!.groups ?? []).toEqual([])
        expect(pathOf(host, "m1").opacity).toBe(0.5)
        hideFrameContents()
        const after = colourOf("m1", 200, 170)
        if (!near(after, before)) throw new Error(`before ${JSON.stringify(before)} after ${JSON.stringify(after)}`)
        host.current!.undo()
        flushAll()
        expect((host.current!.graph.annotations!.groups ?? []).map(x => x.id)).toEqual(["g1"])
        // The group is back, faded, and selected (its box covers the bar).
        expect("opacity" in pathOf(host, "m1")).toBe(false)
    })

    test("on a still Frame, Opacity edits the member's rest, one undo step", () => {
        const { host, log } = mount({ strokes: [], paths: [bar("m1", 150, 150, "vf1")] })
        showFrameContents()
        flushAll()
        click("vfrow-m1")
        flushAll()
        expect(getText("frame-member-opacity-vf1")).toBe("100%")
        typeField("frame-member-opacity-vf1", "50")
        expect(log.filter(a => a.type === "setVectorMemberOpacity")).toHaveLength(1)
        expect(pathOf(host, "m1").opacity).toBe(0.5)
        expect(getText("frame-member-opacity-vf1")).toBe("50%")
        host.current!.undo()
        flushAll()
        expect("opacity" in pathOf(host, "m1")).toBe(false)
    })

    test("a multi-selection on a still Frame shows the shared rest and sets every member", () => {
        const { host, log } = mount({ strokes: [], paths: [bar("a", 150, 150, "vf1", { opacity: 0.5 }), bar("b", 150, 230, "vf1", { opacity: 0.5 })] })
        magerie.injectPointerEvent("down", 200, 170)
        magerie.injectPointerEvent("up", 200, 170)
        magerie.injectPointerEvent("down", 200, 250, { modifiers: magerie.Modifier.Shift })
        magerie.injectPointerEvent("up", 200, 250, { modifiers: magerie.Modifier.Shift })
        flushAll()
        showFrameContents()
        flushAll()
        expect(getText("frame-member-opacity-vf1")).toBe("50%")
        typeField("frame-member-opacity-vf1", "80")
        expect(log.filter(a => a.type === "setVectorMemberOpacity")).toHaveLength(1)
        expect(pathOf(host, "a").opacity).toBe(0.8)
        expect(pathOf(host, "b").opacity).toBe(0.8)
    })

    test("in a keyed Frame, a member ungrouped from a 50% group goes back to 100% at the design", () => {
        // The disk's case: the Frame is keyed (m1 moves), the playhead at 0
        // and m1's opacity not keyed, so Opacity is the design's.
        const keyframes = { fps: 10, duration: 1, playhead: 0, tracks: { m1: { translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 1, v: { x: 20, y: 0 } }] } } }
        const g: VectorGroup = { id: "g1", frameId: "vf1", order: 0, transform: XF({ pivot: { x: 100, y: 70 }, opacity: 0.5 }) }
        const { host, log } = mount({ strokes: [], paths: [bar("m1", 150, 150, "vf1", { parentId: "g1" })], groups: [g] }, { keyframes })
        showFrameContents()
        flushAll()
        click("vfrow-g1")
        flushAll()
        click("vector-frame-ungroup-btn-vf1")
        flushAll()
        expect(pathOf(host, "m1").opacity).toBe(0.5)
        click("vfrow-m1")
        flushAll()
        expect(getText("frame-member-opacity-value-vf1")).toBe("50%")
        const n = log.length
        typeSlider("frame-member-opacity-value-vf1", "100")
        expect("opacity" in pathOf(host, "m1")).toBe(false)
        expect(log.slice(n).filter(a => a.type === "setVectorMemberOpacity")).toHaveLength(1)
        // No key was written for it.
        expect(log.slice(n).some(a => a.type === "paramChange")).toBe(false)
        expect(getText("frame-member-opacity-value-vf1")).toBe("100%")
    })

    test("in States, state 1 edits the rest; state 2 writes its override, under the rest", () => {
        const states: FrameState[] = [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: {} }]
        const { host, log } = mount({ strokes: [], paths: [bar("m1", 150, 150, "vf1", { opacity: 0.5 })] }, { states, activeState: 0 })
        showFrameContents()
        flushAll()
        click("vfrow-m1")
        flushAll()
        expect(getText("frame-member-opacity-value-vf1")).toBe("50%")
        typeSlider("frame-member-opacity-value-vf1", "100")
        expect("opacity" in pathOf(host, "m1")).toBe(false)
        expect(log.some(a => a.type === "paramChange" && a.paramKey === "states")).toBe(false)
        // State 2 of a 50% member: 25 drawn is an override of 0.5, and the
        // rest stays the design's.
        const faded = mount({ strokes: [], paths: [bar("m1", 150, 150, "vf1", { opacity: 0.5 })] }, { states, activeState: 1 })
        showFrameContents()
        flushAll()
        click("vfrow-m1")
        flushAll()
        typeSlider("frame-member-opacity-value-vf1", "25")
        const writes = faded.log.filter((a): a is Extract<NodeGraphAction, { type: "paramChange" }> => a.type === "paramChange" && a.paramKey === "states" && !a.interim)
        expect((writes[writes.length - 1].value as FrameState[])[1].overrides.m1).toEqual({ opacity: 0.5 })
        expect(pathOf(faded.host, "m1").opacity).toBe(0.5)
    })

    test("a file faded at state 1 by an override unfades from the field: the override moves first", () => {
        // Before #998 the only fade at the design was a state-1 override.
        const states: FrameState[] = [{ id: "s0", holdSec: 0.5, overrides: { m1: { opacity: 0.5 } } }, { id: "s1", holdSec: 0.5, overrides: {} }]
        const { host, log } = mount({ strokes: [], paths: [bar("m1", 150, 150, "vf1")] }, { states, activeState: 0 })
        showFrameContents()
        flushAll()
        click("vfrow-m1")
        flushAll()
        expect(getText("frame-member-opacity-value-vf1")).toBe("50%")
        typeSlider("frame-member-opacity-value-vf1", "100")
        expect(getText("frame-member-opacity-value-vf1")).toBe("100%")
        expect("opacity" in pathOf(host, "m1")).toBe(false)
        expect(log.some(a => a.type === "setVectorMemberOpacity")).toBe(false)
    })

    test("a keyed Frame's multi-selection at the design sets each rest", () => {
        const keyframes = { fps: 10, duration: 1, playhead: 0, tracks: {} }
        const { host, log } = mount({ strokes: [], paths: [bar("a", 150, 150, "vf1", { opacity: 0.5 }), bar("b", 150, 230, "vf1", { opacity: 0.5 })] }, { keyframes })
        magerie.injectPointerEvent("down", 200, 170)
        magerie.injectPointerEvent("up", 200, 170)
        magerie.injectPointerEvent("down", 200, 250, { modifiers: magerie.Modifier.Shift })
        magerie.injectPointerEvent("up", 200, 250, { modifiers: magerie.Modifier.Shift })
        flushAll()
        showFrameContents()
        flushAll()
        expect(getText("frame-member-opacity-vf1")).toBe("50%")
        typeField("frame-member-opacity-vf1", "100")
        expect("opacity" in pathOf(host, "a")).toBe(false)
        expect("opacity" in pathOf(host, "b")).toBe(false)
        expect(log.some(a => a.type === "paramChange")).toBe(false)
    })

    test("past the design, Opacity shows what is drawn and keys what draws the typed value", () => {
        const { log } = mount(
            { strokes: [], paths: [bar("a", 150, 150, "vf1", { opacity: 0.5 }), bar("b", 150, 230, "vf1", { opacity: 0.5 })] },
            { keyframes: { tracks: {}, playhead: 1 } },
        )
        magerie.injectPointerEvent("down", 200, 170)
        magerie.injectPointerEvent("up", 200, 170)
        magerie.injectPointerEvent("down", 200, 250, { modifiers: magerie.Modifier.Shift })
        magerie.injectPointerEvent("up", 200, 250, { modifiers: magerie.Modifier.Shift })
        flushAll()
        showFrameContents()
        flushAll()
        expect(getText("frame-member-opacity-vf1")).toBe("50%")
        typeField("frame-member-opacity-vf1", "25")
        const writes = log.filter((a): a is Extract<NodeGraphAction, { type: "paramChange" }> => a.type === "paramChange" && !a.interim)
        const tracks = (writes[writes.length - 1].value as FrameKeyframes).tracks
        // 25% drawn over a 50% rest: the key is 0.5.
        expect(tracks.a.opacity!.find(k => k.t === 1)!.v).toBe(0.5)
        expect(tracks.b.opacity!.find(k => k.t === 1)!.v).toBe(0.5)
        expect(log.some(a => a.type === "setVectorMemberOpacity")).toBe(false)
    })
})
