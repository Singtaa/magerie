// A path's rest rotation (docs/frame-path-box-design.md, option C): radians
// about the centre of its anchors' box, under its own override, as an
// image's rotation is about its rect's centre. Every surface that draws or
// measures a path turns it alike; the pins hold a 30 degree path to the same
// place on each.

import React, { useRef } from "react"
import { describe, describeIf, test, beforeEach, expect, mountTestHarness, flushAll, pixelAt, pointerSequence, pressKey, getElement } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { TooltipProvider } from "../src/tooltip"
import { assertGPUPixel } from "./framework"
import { pathRestAffine, anchorsUnderRotation, bakePathAffine, affineApply, affineApplyVector, affineMultiply, trsAffine } from "../src/pipeline-core"
import { elementFrameBounds, type FrameScene } from "../src/frame-hierarchy"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { createMockContext } from "./test-helpers"
import { computeFrameMembers, buildFrameRenderLists, useGraphActions, displayAnchorsForPath, pathReach, applyGraphAction } from "../src/node-graph"
import { frameAnchorPoints } from "../src/node-graph/frame/frameSnapBounds"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorAnchor, VectorPath } from "../src/graph-model"
import { exportLottie, type LottieExportMember } from "../src/lottie"

const DEG30 = Math.PI / 6
const ORANGE = { r: 255, g: 136, b: 0, a: 255 }
const CLEAR = { r: 0, g: 0, b: 0, a: 0 }

const corner = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const rect = (x0: number, y0: number, x1: number, y1: number) => [corner(x0, y0), corner(x1, y0), corner(x1, y1), corner(x0, y1)]
/** `p` turned by `angle` about `c`, as the rest rotation turns a point. */
function turn(p: { x: number; y: number }, c: { x: number; y: number }, angle: number) {
    const cos = Math.cos(angle), sin = Math.sin(angle)
    return { x: c.x + cos * (p.x - c.x) - sin * (p.y - c.y), y: c.y + sin * (p.x - c.x) + cos * (p.y - c.y) }
}
function drawn(anchors: readonly VectorAnchor[], angle: number) {
    const m = pathRestAffine({ rotation: angle, anchors })
    return anchors.map(a => affineApply(m, a.x, a.y))
}
const xy = (p: { x: number; y: number }): [number, number] => [p.x, p.y]
function expectNear(a: { x: number; y: number }, b: { x: number; y: number }, tol = 1e-9) {
    expect(Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol).toBe(true)
}

describe("path rotation: the turn and the one write-back function", () => {
    test("the turn is about the centre of the anchors' box; none when unset", () => {
        // 40 x 20 at (100, 100): centre (120, 110).
        const r = rect(100, 100, 140, 120)
        expectNear(drawn(r, Math.PI / 2)[0], { x: 130, y: 90 })
        expectNear(drawn(r, 0)[0], { x: 100, y: 100 })
        const m = pathRestAffine({ anchors: r })
        expectNear(affineApply(m, 100, 100), { x: 100, y: 100 })
    })

    test("writing back what a turned path draws gives its stored anchors", () => {
        const r = rect(100, 100, 140, 120)
        const shown = drawn(r, DEG30).map((p, i) => ({ ...r[i], ...p }))
        const stored = anchorsUnderRotation(shown, DEG30)
        stored.forEach((a, i) => expectNear(a, r[i], 1e-9))
    })

    test("one point moved where it draws: only that point moves on screen", () => {
        const r = rect(100, 100, 140, 120)
        const shown = drawn(r, DEG30).map((p, i) => ({ ...r[i], ...p }))
        // Out past the box, so the box and its centre change.
        const moved = shown.map((a, i) => i === 2 ? { ...a, x: a.x + 30, y: a.y + 12 } : a)
        const after = drawn(anchorsUnderRotation(moved, DEG30), DEG30)
        after.forEach((p, i) => expectNear(p, moved[i], 1e-9))
    })

    test("handles turn back as vectors", () => {
        const a: VectorAnchor = { x: 0, y: 0, inDx: 0, inDy: 0, outDx: 10, outDy: 0 }
        const b = corner(20, 0)
        const [s] = anchorsUnderRotation([a, b], Math.PI / 2)
        expectNear({ x: s.outDx, y: s.outDy }, { x: 0, y: -10 })
    })
})

const FRAME: GraphNode = {
    id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
    inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
    params: { width: 400, height: 300, clipContents: false },
}
// World 200..280 x 180..220, centre (240, 200); Frame-local 100..180 x 80..120.
const BAR: VectorPath = {
    id: "p1", anchors: rect(200, 180, 280, 220), closed: true, rotation: DEG30,
    style: { fill: "#ff8800", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
}
const scene = (paths: VectorPath[]): FrameScene => ({ frame: FRAME, paths, images: [], texts: [], groups: [] }) as unknown as FrameScene

describe("path rotation: a box gesture's affine (bakePathAffine)", () => {
    const c = { x: 240, y: 200 }
    /** What `m` should make of the bar: m times where each corner drew. */
    const wanted = (m: readonly number[]) => BAR.anchors.map(a => affineApply(m as never, ...xy(turn(a, c, DEG30))))
    const check = (m: number[], rotation: number) => {
        const r = bakePathAffine(BAR, m as never)
        expect(Math.abs((r.rotation ?? 0) - rotation) < 1e-12).toBe(true)
        drawn(r.anchors, r.rotation ?? 0).forEach((q, i) => expectNear(q, wanted(m)[i], 1e-9))
    }
    test("a turn about the box's centre adds to the rotation and leaves the anchors", () => {
        const m = trsAffine({ pivot: c, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0.4 })
        check(m as never, DEG30 + 0.4)
        bakePathAffine(BAR, m).anchors.forEach((a, i) => expectNear(a, BAR.anchors[i], 1e-9))
    })
    test("a move moves the anchors; a stretch and a skew bake in, the rotation kept", () => {
        check([1, 0, 0, 1, 12, -7], DEG30)
        check([2, 0, 0, 0.5, 0, 0], DEG30)
        check([1, 0, 0.3, 1, 0, 0], DEG30 + Math.atan2(-0.3, 2))
    })
    test("a flip bakes whole: what it draws is the mirror, the rotation stays", () => {
        check([-1, 0, 0, 1, 480, 0], DEG30)
    })
    test("an unturned path stays unturned under a stretch", () => {
        const r = bakePathAffine({ ...BAR, rotation: undefined }, [2, 0, 0, 1, 0, 0])
        expect(r.rotation).toBe(undefined)
    })
})

describe("path rotation: Frame-space bounds", () => {
    test("a 30 degree bar's bounds are its turned corners' box", () => {
        const cs = BAR.anchors.map(a => turn(a, { x: 240, y: 200 }, DEG30))
        const want = {
            minX: Math.min(...cs.map(p => p.x)) - 100, minY: Math.min(...cs.map(p => p.y)) - 100,
            maxX: Math.max(...cs.map(p => p.x)) - 100, maxY: Math.max(...cs.map(p => p.y)) - 100,
        }
        const got = elementFrameBounds(scene([BAR]), "p1")!
        for (const k of ["minX", "minY", "maxX", "maxY"] as const) expect(Math.abs(got[k] - want[k]) < 1e-6).toBe(true)
    })
})

describe("path rotation: the raster's feed", () => {
    test("a turned path's member carries its rotation; an unturned one has no key", () => {
        const flat: VectorPath = { ...BAR, id: "p2", rotation: undefined }
        const members = computeFrameMembers(FRAME, [BAR, flat], [])
        expect(members.find(m => m.id === "p1")!.rotation).toBe(DEG30)
        expect("rotation" in members.find(m => m.id === "p2")!).toBe(false)
    })
})

function params(members: unknown[]) {
    return { width: 64, height: 64, backgroundColor: "transparent", clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [], _members: members }
}

describeIf(isGPUAvailable(), "path rotation: the raster", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })

    test("a 30 degree bar draws turned about its box's centre", async () => {
        // 32 x 8 at Frame-local (8..40, 24..32), centre (24, 28).
        const member = { id: "m1", anchors: rect(8, 24, 40, 32), closed: true, rotation: DEG30, style: { fill: "#ff8800", stroke: "none", strokeWidth: 0 } }
        const result = await vectorFrameNode.execute(params([member]) as never, createMockContext({ gpu }))
        const out = result[0].output
        if (out.type !== "image" || !out.handle.isGPU) throw new Error("the frame produced no GPU image")
        const tex = out.handle.textureId
        // 12 along the turned bar: inside it, outside the stored one.
        const along = turn({ x: 36, y: 28 }, { x: 24, y: 28 }, DEG30)
        assertGPUPixel(tex, Math.round(along.x), Math.round(along.y), ORANGE, 16)
        // A stored corner the turn moves off.
        assertGPUPixel(tex, 38, 25, CLEAR, 16)
        gpu.releaseTexture(tex)
    })
})

// The board, both branches: a clipping Frame draws Frame-local items, a
// loose one world-space items.
function mountBoard(clip: boolean) {
    magerie.setWindowSize(1100, 900)
    const frame = { ...FRAME, params: { ...FRAME.params, clipContents: clip } }
    mountTestHarness(
        <TooltipProvider>
            <NodeGraphTestWrapper
                initialGraph={{ nodes: [frame], connections: [], annotations: { strokes: [], paths: [BAR] } }}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />
        </TooltipProvider>,
    )
    flushAll()
}
const near = (p: { r: number; g: number; b: number }, q: { r: number; g: number; b: number }) =>
    Math.max(Math.abs(p.r - q.r), Math.abs(p.g - q.g), Math.abs(p.b - q.b)) <= 24

describe("path rotation: the board", () => {
    // About the bar's centre (240, 200): (268, 228) is 38 along it and 10
    // across, inside the turned bar and below the stored one; (278, 182) is
    // a stored corner the turn moves off.
    for (const clip of [true, false]) {
        test(`a 30 degree bar draws turned (${clip ? "a clipping" : "a loose"} Frame)`, () => {
            mountBoard(clip)
            // The centre, which the turn keeps: the bar draws at all.
            expect(near(pixelAt(240, 200), ORANGE)).toBe(true)
            expect(near(pixelAt(268, 228), ORANGE)).toBe(true)
            expect(near(pixelAt(278, 182), ORANGE)).toBe(false)
        })
    }
})

describe("path rotation: the playback lane's lists", () => {
    // The lane builds its frame's lists per tick with `nativeLane` set: a
    // turned bar's geometry is the same as a bar stored at its turned corners.
    const lane = new Map([["vf1", { origin: { x: 100, y: 100 }, overrides: {}, nativeLane: true }]])
    const rect = new Map([["vf1", { x: 100, y: 100, width: 400, height: 300 }]])
    const pathItem = (path: VectorPath) => {
        const lists = buildFrameRenderLists({ paths: [path], frameClips: rect, frameStateData: lane as never })
        const it = lists.clipGroups[0].items.find(i => "path" in i)
        if (!it || !("path" in it)) throw new Error("no path item")
        return it.path
    }
    const numbers = (d: string) => (d.match(/-?\d+(\.\d+)?(e-?\d+)?/g) ?? []).map(Number)
    test("a 30 degree bar's lane geometry is its turned corners, with no native transform", () => {
        const corners = BAR.anchors.map(a => ({ ...a, ...turn(a, { x: 240, y: 200 }, DEG30) }))
        const turned = pathItem(BAR)
        const stored = pathItem({ ...BAR, rotation: undefined, anchors: corners })
        const a = numbers(turned.d), b = numbers(stored.d)
        expect(a.length).toBe(b.length)
        a.forEach((v, i) => expect(Math.abs(v - b[i]) < 1e-6).toBe(true))
        expect("xf" in turned).toBe(false)
    })
})

describe("path rotation: Lottie export", () => {
    test("a 30 degree bar's shape group turns about its box's centre, under the layer's track", () => {
        // Frame-local 100..180 x 80..120, centre (140, 100); 2 px per unit.
        const m: LottieExportMember = { id: "p1", anchors: rect(100, 80, 180, 120), closed: true, style: BAR.style, pivot: { x: 140, y: 100 }, kind: "path", rotation: DEG30 }
        const out = exportLottie({ name: "turn", width: 400, height: 300, pixelsPerUnit: 2, fps: 10, duration: 1, members: [m], tracks: {} })
        const it = out.anim.layers[0].shapes![0].it ?? []
        const tr = it[it.length - 1] as unknown as { ty: string; a: { k: number[] }; p: { k: number[] }; r: { k: number[] } }
        expect(tr.ty).toBe("tr")
        expect(tr.r.k[0]).toBe(30)
        expect(tr.a.k).toEqual([280, 200])
        expect(tr.p.k).toEqual([280, 200])
        // The stored contour goes out unturned: the group turns it.
        const sh = it.find(s => s.ty === "sh") as unknown as { ks: { k: { v: number[][] } } }
        expect(sh.ks.k.v[0]).toEqual([200, 160])
    })
})

describe("path rotation: anchor snap targets", () => {
    test("a turned path's anchors are targets where they draw", () => {
        const pts = frameAnchorPoints({ frame: FRAME, paths: [BAR], images: [], texts: [], groups: [] } as never, { pathId: "other", indices: [0] })
        BAR.anchors.forEach((a, i) => {
            const q = turn(a, { x: 240, y: 200 }, DEG30)
            const got = pts.find(p => p.id === `anchor:p1:${i}`)!
            expectNear(got, { x: q.x - 100, y: q.y - 100 }, 1e-9)
        })
    })
})

// The points chrome at base (Enter opens it): a turned path's points draw
// turned, and a drag on one moves only that point on screen.
function mountEditable(frameParams: Record<string, unknown> = {}, paths: VectorPath[] = [BAR]): { current: { graph: Graph } | null } {
    const host: { current: { graph: Graph } | null } = { current: null }
    function Board() {
        const { graph, handleAction, actionLog } = useGraphActions({ nodes: [{ ...FRAME, params: { ...FRAME.params, snap: { shapes: false, frame: false, pixels: false }, ...frameParams } }], connections: [], annotations: { strokes: [], paths } })
        const ref = useRef(host)
        ref.current.current = { graph }
        return (
            <TooltipProvider>
                <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => handleAction(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
            </TooltipProvider>
        )
    }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<Board />)
    flushAll()
    return host
}

describe("path rotation: the points chrome", () => {
    test("a drag on a turned path's corner moves only that corner on screen", () => {
        const host = mountEditable()
        pointerSequence([{ type: "down", x: 240, y: 200 }, { type: "up", x: 240, y: 200 }])
        pressKey("Enter", "Enter")
        // Stored corner 2 (280, 220) draws at about (264.6, 237.3).
        const from = turn(BAR.anchors[2], { x: 240, y: 200 }, DEG30)
        const x0 = Math.round(from.x), y0 = Math.round(from.y)
        pointerSequence([
            { type: "down", x: x0, y: y0 },
            { type: "move", x: x0 + 15, y: y0 + 6 },
            { type: "move", x: x0 + 30, y: y0 + 12 },
            { type: "up", x: x0 + 30, y: y0 + 12 },
        ])
        const p = host.current!.graph.annotations!.paths!.find(q => q.id === "p1")!
        expect(p.rotation).toBe(DEG30)
        const now = drawn(p.anchors, p.rotation!)
        const was = BAR.anchors.map(a => turn(a, { x: 240, y: 200 }, DEG30))
        expectNear(now[2], { x: was[2].x + 30, y: was[2].y + 12 }, 1e-6)
        for (const i of [0, 1, 3]) expectNear(now[i], was[i], 1e-6)
    })
    test("an arrow on a turned path's selected corner moves only that corner on screen", () => {
        const host = mountEditable()
        pointerSequence([{ type: "down", x: 240, y: 200 }, { type: "up", x: 240, y: 200 }])
        pressKey("Enter", "Enter")
        const was = BAR.anchors.map(a => turn(a, { x: 240, y: 200 }, DEG30))
        const x0 = Math.round(was[2].x), y0 = Math.round(was[2].y)
        pointerSequence([{ type: "down", x: x0, y: y0 }, { type: "up", x: x0, y: y0 }])
        magerie.injectKey("ArrowRight", "ArrowRight")
        flushAll()
        const p = host.current!.graph.annotations!.paths!.find(q => q.id === "p1")!
        expect(p.rotation).toBe(DEG30)
        const now = drawn(p.anchors, p.rotation!)
        expectNear(now[2], { x: was[2].x + 1, y: was[2].y }, 1e-6)
        for (const i of [0, 1, 3]) expectNear(now[i], was[i], 1e-6)
    })
    test("a turned path's corner snaps to another path's point where the corner draws", () => {
        // p2's anchor 2 (300, 262) is on no edge line of either box.
        const notch = { ...BAR, id: "p2", rotation: undefined, anchors: [corner(280, 250), corner(320, 250), corner(300, 262), corner(320, 290), corner(280, 290)] }
        const host = mountEditable({ snap: { shapes: true, frame: false, pixels: false, distances: false } }, [BAR, notch])
        pointerSequence([{ type: "down", x: 240, y: 200 }, { type: "up", x: 240, y: 200 }])
        pressKey("Enter", "Enter")
        const was = BAR.anchors.map(a => turn(a, { x: 240, y: 200 }, DEG30))
        const x0 = Math.round(was[2].x), y0 = Math.round(was[2].y)
        pointerSequence([
            { type: "down", x: x0, y: y0 },
            { type: "move", x: 290, y: 255 },
            { type: "move", x: 301.6, y: 263.2 },
            { type: "up", x: 301.6, y: 263.2 },
        ])
        const p = host.current!.graph.annotations!.paths!.find(q => q.id === "p1")!
        const now = drawn(p.anchors, p.rotation!)
        expectNear(now[2], { x: 300, y: 262 }, 1e-6)
        for (const i of [0, 1, 3]) expectNear(now[i], was[i], 1e-6)
    })
    test("under a Shape key, a corner drag keys the shape and the corner draws where it was dropped", () => {
        // The key lifts corner 1 by 20 at the playhead; the base stays put.
        const zero = corner(0, 0)
        const lift = [zero, corner(0, -20), zero, zero]
        const host = mountEditable({ animationMode: "keyframes", keyframes: { fps: 10, duration: 1, playhead: 0, tracks: { p1: { anchors: [{ t: 0, v: lift }] } } } })
        const rest = pathRestAffine(BAR)
        const posed = BAR.anchors.map((a, i) => affineApply(rest, a.x + lift[i].x, a.y + lift[i].y))
        pointerSequence([{ type: "down", x: 240, y: 200 }, { type: "up", x: 240, y: 200 }])
        pressKey("Enter", "Enter")
        const x0 = Math.round(posed[2].x), y0 = Math.round(posed[2].y)
        pointerSequence([
            { type: "down", x: x0, y: y0 },
            { type: "move", x: x0 + 15, y: y0 + 6 },
            { type: "move", x: x0 + 30, y: y0 + 12 },
        ])
        // Mid-drag the corner is drawn under the pointer, where the release
        // will put it, not turned about a moved centre.
        const r = getElement("vector-anchor-2")!.getScreenRect()
        expectNear({ x: r.x + r.width / 2, y: r.y + r.height / 2 }, { x: posed[2].x + 30, y: posed[2].y + 12 }, 0.6)
        pointerSequence([{ type: "up", x: x0 + 30, y: y0 + 12 }])
        const g = host.current!.graph
        const p = g.annotations!.paths!.find(q => q.id === "p1")!
        expect(p.anchors).toEqual(BAR.anchors)
        const key = (g.nodes[0].params as { keyframes: { tracks: Record<string, { anchors: { t: number; v: VectorAnchor[] }[] }> } }).keyframes.tracks.p1.anchors.find(k => k.t === 0)!.v
        const now = BAR.anchors.map((a, i) => affineApply(rest, a.x + key[i].x, a.y + key[i].y))
        expectNear(now[2], { x: posed[2].x + 30, y: posed[2].y + 12 }, 1e-6)
        for (const i of [0, 1, 3]) expectNear(now[i], posed[i], 1e-6)
    })
})

describe("path rotation: display anchors", () => {
    const corners = BAR.anchors.map(a => turn(a, { x: 240, y: 200 }, DEG30))
    test("a turned path's display anchors are where it draws", () => {
        displayAnchorsForPath(BAR, undefined).forEach((a, i) => expectNear(a, corners[i], 1e-9))
    })
    test("under a state's move, the turn comes first, then the move", () => {
        const data = new Map([["vf1", { origin: { x: 100, y: 100 }, overrides: { p1: { transform: { pivot: { x: 140, y: 100 }, translate: { x: 10, y: -5 }, scale: { x: 1, y: 1 }, rotation: 0 } } } }]])
        displayAnchorsForPath(BAR, data as never).forEach((a, i) => expectNear(a, { x: corners[i].x + 10, y: corners[i].y - 5 }, 1e-9))
    })
})

describe("path rotation: raw-anchor readers", () => {
    test("Use as mask: a turned path's mask is where it drew, its turn baked in", () => {
        const graph = { nodes: [FRAME], connections: [], annotations: { strokes: [], paths: [{ ...BAR, parentId: "g1" }], groups: [{ id: "g1", frameId: "vf1", order: 0 }] } } as unknown as Graph
        const next = applyGraphAction(graph, { type: "convertPathToMask", pathId: "p1", groupId: "g1", maskId: "mk", mode: "add" } as NodeGraphAction)
        const mask = next.annotations!.groups![0].masks![0]
        mask.anchors.forEach((a, i) => expectNear(a, turn(BAR.anchors[i], { x: 240, y: 200 }, DEG30), 1e-9))
    })
    test("Frame All's reach for a turned bar is its turned corners' box", () => {
        const cs = BAR.anchors.map(a => turn(a, { x: 240, y: 200 }, DEG30))
        const r = pathReach(BAR)!
        expect(Math.abs(r.minX - Math.min(...cs.map(p => p.x))) < 1e-9).toBe(true)
        expect(Math.abs(r.maxY - Math.max(...cs.map(p => p.y))) < 1e-9).toBe(true)
    })
})

describe("path rotation: reparenting", () => {
    // Grown more across than down, so the group's turn and scale don't
    // commute with the path's own turn.
    const XF = { pivot: { x: 100, y: 80 }, translate: { x: 10, y: -5 }, scale: { x: 1.5, y: 0.8 }, rotation: 0.7, opacity: 1 }
    const GROUP = { id: "g1", frameId: "vf1", order: 0, transform: XF }
    const FRAME2: GraphNode = { ...FRAME, id: "vf2", x: 600, y: 50, outputs: [{ id: "vf2-out-image", name: "Image", type: "image" }] }
    const graphOf = (paths: VectorPath[], frameParams?: Record<string, unknown>) => ({
        nodes: [frameParams ? { ...FRAME, params: { ...FRAME.params, ...frameParams } } : FRAME, FRAME2], connections: [],
        annotations: { strokes: [], paths, groups: [GROUP], images: [], texts: [] },
    }) as unknown as Graph
    /** The group's chain in world space: its Frame-local TRS under the Frame's origin. */
    const groupWorld = affineMultiply(affineMultiply([1, 0, 0, 1, 100, 100], trsAffine(XF)), [1, 0, 0, 1, -100, -100])
    const inGroup = BAR.anchors.map(a => affineApply(groupWorld, ...xy(turn(a, { x: 240, y: 200 }, DEG30))))
    const reparent = (g: Graph, frameId: string) =>
        applyGraphAction(g, { type: "reparentVectorItem", kind: "path", id: "p1", parentId: null, frameId, order: 0 } as NodeGraphAction).annotations!.paths![0]

    // Figma's rule: a shape keeps its look, and its angle reads relative to
    // its new parent, so the group's turn (0.7) goes into the path's own.
    const TURNED = DEG30 + 0.7
    test("out of a turned and squashed group, a turned path draws where it did; its angle takes the group's turn", () => {
        const p = reparent(graphOf([{ ...BAR, parentId: "g1" }]), "vf1")
        expect(Math.abs(p.rotation! - TURNED) < 1e-12).toBe(true)
        drawn(p.anchors, p.rotation!).forEach((q, i) => expectNear(q, inGroup[i], 1e-9))
    })
    test("into another Frame, a turned path draws where it did", () => {
        const p = reparent(graphOf([{ ...BAR, parentId: "g1" }]), "vf2")
        expect(p.frameId).toBe("vf2")
        drawn(p.anchors, p.rotation!).forEach((q, i) => expectNear(q, inGroup[i], 1e-9))
    })
    test("out of a group that only turns, its anchors stay the same rectangle in their own axes", () => {
        const g = graphOf([{ ...BAR, parentId: "g1" }])
        const turnOnly = { ...g, annotations: { ...g.annotations!, groups: [{ ...GROUP, transform: { ...XF, scale: { x: 1, y: 1 } } }] } } as Graph
        const p = reparent(turnOnly, "vf1")
        expect(Math.abs(p.rotation! - TURNED) < 1e-12).toBe(true)
        const [a0, a1, a2, a3] = p.anchors
        expectNear({ x: a1.x - a0.x, y: a1.y - a0.y }, { x: 80, y: 0 }, 1e-9)
        expectNear({ x: a2.x - a1.x, y: a2.y - a1.y }, { x: 0, y: 40 }, 1e-9)
        expectNear({ x: a3.x - a0.x, y: a3.y - a0.y }, { x: 0, y: 40 }, 1e-9)
    })
    test("its shape keys stay in its own axes: a delta draws as the group drew it", () => {
        const d = [corner(5, 2), corner(0, 0), corner(0, 0), corner(0, 0)]
        const keyframes = { fps: 10, duration: 1, playhead: 0, tracks: { p1: { anchors: [{ t: 0, v: d }] } } }
        const next = applyGraphAction(graphOf([{ ...BAR, parentId: "g1" }], { keyframes }), { type: "reparentVectorItem", kind: "path", id: "p1", parentId: null, frameId: "vf1", order: 0 } as NodeGraphAction)
        const moved = (next.nodes[0].params as { keyframes: typeof keyframes }).keyframes.tracks.p1.anchors[0].v[0]
        const want = affineApplyVector(groupWorld, ...xy(turn(d[0], { x: 0, y: 0 }, DEG30)))
        expectNear(turn(moved, { x: 0, y: 0 }, TURNED), want, 1e-9)
    })
})
