// Line-end heads (#847): an arrow, a triangle or a dot on an open path's ends.
//
// One geometry function (vector/markers.applyMarkers) feeds the board's
// committed layer, the playback lane, the edit overlay, the Frame raster and
// Lottie export. The pins here hold its numbers, then prove each surface draws
// the same heads in the same place: pixels on the board and in the raster, the
// lane carrying a draw-on head, a press on a head selecting its line.

import React from "react"
import { describe, test, expect, skip, mountTestHarness, flushAll, elementExists, getPathBounds, missing, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode } from "./node-graph-utils"
import { applyMarkers, markerReach, trimVectorPath } from "../src/vector"
import type { MarkerStyle } from "../src/vector"
import type { Graph, GraphNode, VectorAnchor, VectorPath, VectorPathStyle } from "../src/graph-model"
import { buildFrameRenderLists, computeFrameMembers } from "../src/node-graph"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { FrameKeyframes } from "../src/node-types"
import { exportLottie, describeLottieExportLoss } from "../src/lottie"
import type { LottieShape } from "../src/lottie"
import { createMockContext } from "./test-helpers"

const A = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const LINE = [A(0, 0), A(100, 0)]
const near = (a: number, b: number, eps = 1e-3) => Math.abs(a - b) <= eps
const hasPoint = (list: readonly VectorAnchor[], x: number, y: number, eps = 1e-3) => list.some(p => near(p.x, x, eps) && near(p.y, y, eps))
const style = (s: Partial<MarkerStyle>): MarkerStyle => ({ strokeWidth: 2, ...s })
/** A cut by arc length lands on the trim's own 32-sample flattening, so a
 *  point it places is good to about 0.13 units on a 100-unit line. */
const CUT = 0.2
/** The last point of a d-string. */
function lastXY(d: string): [number, number] {
    const n = d.trim().split(/\s+/).filter(t => !/^[A-Za-z]$/.test(t)).map(Number)
    return [n[n.length - 2], n[n.length - 1]]
}
const endsNear = (d: string, x: number, y: number) => { const [lx, ly] = lastXY(d); return near(lx, x, CUT) && near(ly, y, CUT) }
/** The first point of a d-string. */
const startsNear = (d: string | undefined, x: number, y: number) => {
    const n = (d ?? "").trim().split(/\s+/).slice(1, 3).map(Number)
    return near(n[0], x, CUT) && near(n[1], y, CUT)
}

/** Points along every cubic of a closed contour list, on-curve and between. */
function curvePoints(list: readonly VectorAnchor[]): Array<{ x: number; y: number }> {
    const out: Array<{ x: number; y: number }> = []
    const starts: number[] = [0]
    for (let i = 1; i < list.length; i++) if (list[i].newSubpath) starts.push(i)
    starts.push(list.length)
    for (let c = 0; c < starts.length - 1; c++) {
        const s = starts[c], e = starts[c + 1] - 1
        for (let i = s; i <= e; i++) {
            const p = list[i], q = list[i === e ? s : i + 1]
            for (const t of [0, 0.25, 0.5, 0.75]) {
                const mt = 1 - t
                const c1 = { x: p.x + p.outDx, y: p.y + p.outDy }, c2 = { x: q.x + q.inDx, y: q.y + q.inDy }
                out.push({
                    x: mt * mt * mt * p.x + 3 * mt * mt * t * c1.x + 3 * mt * t * t * c2.x + t * t * t * q.x,
                    y: mt * mt * mt * p.y + 3 * mt * mt * t * c1.y + 3 * mt * t * t * c2.y + t * t * t * q.y,
                })
            }
        }
    }
    return out
}

describe("arrowheads - the one geometry", () => {
    test("a triangle's tip sits ON the end point, and the stroke stops inside it", () => {
        const mk = applyMarkers(LINE, false, style({ endMarker: "triangle" }))!
        // 4.5 widths long, 2.25 wide each side: tip (100, 0), base at x = 91.
        expect(hasPoint(mk.heads, 100, 0)).toBe(true)
        expect(hasPoint(mk.heads, 91, 4.5)).toBe(true)
        expect(hasPoint(mk.heads, 91, -4.5)).toBe(true)
        // The stroke ends a quarter width past the base, inside the head.
        const last = mk.anchors[mk.anchors.length - 1]
        expect(near(last.x, 91.5, CUT) && near(last.y, 0)).toBe(true)
        expect(near(mk.anchors[0].x, 0)).toBe(true)
    })

    test("a start arrow points back along the line; the stroke enters at its notch", () => {
        const mk = applyMarkers(LINE, false, style({ startMarker: "arrow", strokeJoin: "miter" }))!
        const notch = 1 / Math.sin((35 * Math.PI) / 180)
        // Miter join: the outer tip a notch-length AHEAD of the end point.
        expect(hasPoint(mk.heads, -notch, 0)).toBe(true)
        expect(hasPoint(mk.heads, notch, 0)).toBe(true)
        expect(near(mk.anchors[0].x, notch, CUT)).toBe(true)
        expect(near(mk.anchors[mk.anchors.length - 1].x, 100)).toBe(true)
        // The arms open toward the line (+x), never past the tip.
        for (const p of mk.heads) expect(p.x > -notch - 1e-6).toBe(true)
    })

    test("a dot centres on the end point", () => {
        const mk = applyMarkers(LINE, false, style({ endMarker: "dot" }))!
        for (const p of mk.heads) expect(near(Math.hypot(p.x - 100, p.y), 3.5)).toBe(true)
        expect(mk.heads.length).toBe(4)
        const last = mk.anchors[mk.anchors.length - 1]
        expect(near(last.x, 100 - (Math.sqrt(3.5 * 3.5 - 1) - 0.5), CUT)).toBe(true)
    })

    test("closed, unmarked and zero-width paths are left alone", () => {
        expect(applyMarkers(LINE, true, style({ endMarker: "triangle" }))).toBe(undefined)
        expect(applyMarkers(LINE, false, style({}))).toBe(undefined)
        expect(applyMarkers(LINE, false, style({ endMarker: "triangle", strokeWidth: 0 }))).toBe(undefined)
        // Liveness: the same line with a head IS decorated.
        expect(applyMarkers(LINE, false, style({ endMarker: "triangle" }))?.heads.length).toBe(3)
    })

    test("several contours: the start head on the first contour, the end head on the last", () => {
        const two = [A(0, 0), A(50, 0), { ...A(0, 20), newSubpath: true }, A(50, 20)]
        const mk = applyMarkers(two, false, style({ startMarker: "triangle", endMarker: "triangle" }))!
        expect(hasPoint(mk.heads, 0, 0)).toBe(true)
        expect(hasPoint(mk.heads, 50, 20)).toBe(true)
        expect(hasPoint(mk.heads, 50, 0)).toBe(false)
        expect(hasPoint(mk.heads, 0, 20)).toBe(false)
        // Each head cuts only its own end; the second contour stays a contour.
        expect(near(mk.anchors[0].x, 8.5, CUT)).toBe(true)
        const second = mk.anchors.findIndex(p => p.newSubpath)
        expect(second).toBe(2)
        expect(near(mk.anchors[second].x, 0) && near(mk.anchors[second].y, 20)).toBe(true)
        expect(near(mk.anchors[mk.anchors.length - 1].x, 41.5, CUT)).toBe(true)
        expect(mk.anchors[0].newSubpath).toBe(undefined)
    })

    test("the heads scale with the stroke width alone, so a scaled Frame scales them exactly", () => {
        for (const kind of ["arrow", "triangle", "dot"] as const) {
            const one = applyMarkers(LINE, false, style({ startMarker: kind, endMarker: kind }))!
            const three = applyMarkers([A(0, 0), A(300, 0)], false, style({ startMarker: kind, endMarker: kind, strokeWidth: 6 }))!
            expect(three.heads.length).toBe(one.heads.length)
            three.heads.forEach((p, i) => {
                const q = one.heads[i]
                expect({ kind, i, ok: near(p.x, q.x * 3, 1e-6) && near(p.y, q.y * 3, 1e-6) && near(p.outDx, q.outDx * 3, 1e-6) && near(p.inDy, q.inDy * 3, 1e-6) }).toEqual({ kind, i, ok: true })
            })
        }
    })

    test("a draw-on trim carries the head to where the line has got to", () => {
        const cut = trimVectorPath(LINE, false, { start: 0, end: 0.5, offset: 0 })
        const mk = applyMarkers(cut.anchors, cut.closed, style({ endMarker: "triangle" }))!
        expect(hasPoint(mk.heads, 50, 0, CUT)).toBe(true)
        expect(hasPoint(mk.heads, 41, 4.5, CUT)).toBe(true)
    })

    test("a head on a curved end is aimed along the stroke that enters it", () => {
        // A quarter arc ending at (100, 100) heading +y.
        const arc = [{ ...A(0, 0), outDx: 55.23, outDy: 0 }, { ...A(100, 100), inDx: 0, inDy: -55.23 }]
        const mk = applyMarkers(arc, false, style({ endMarker: "triangle" }))!
        expect(hasPoint(mk.heads, 100, 100)).toBe(true)
        // The base midpoint sits on the chord back to where the stroke now ends.
        const base = mk.heads.filter(p => !(near(p.x, 100) && near(p.y, 100)))
        const mid = { x: (base[0].x + base[1].x) / 2, y: (base[0].y + base[1].y) / 2 }
        const end = mk.anchors[mk.anchors.length - 1]
        const toTip = { x: 100 - mid.x, y: 100 - mid.y }
        const toEnd = { x: 100 - end.x, y: 100 - end.y }
        const cross = toTip.x * toEnd.y - toTip.y * toEnd.x
        expect(Math.abs(cross) / (Math.hypot(toTip.x, toTip.y) * Math.hypot(toEnd.x, toEnd.y)) < 1e-3).toBe(true)
    })

    test("every head stays within markerReach of its end, at every cap and join", () => {
        for (const kind of ["arrow", "triangle", "dot"] as const) {
            for (const strokeCap of ["butt", "round", "square"] as const) {
                for (const strokeJoin of ["miter", "round", "bevel"] as const) {
                    const s = style({ endMarker: kind, strokeCap, strokeJoin, strokeWidth: 3 })
                    const mk = applyMarkers(LINE, false, s)!
                    const reach = markerReach(s)
                    const far = Math.max(...curvePoints(mk.heads).map(p => Math.hypot(p.x - 100, p.y)))
                    // A cubic circle runs 0.03% outside its true radius.
                    expect({ kind, strokeCap, strokeJoin, inside: far <= reach * 1.001 }).toEqual({ kind, strokeCap, strokeJoin, inside: true })
                }
            }
        }
        expect(markerReach(style({}))).toBe(0)
    })
})

const RED = "#ff0000"
const arrowPath = (id: string, anchors: VectorAnchor[], s: Partial<VectorPathStyle>, frameId?: string): VectorPath => ({
    id, anchors, closed: false,
    style: { fill: "none", stroke: RED, strokeWidth: 4, endMarker: "triangle", ...s },
    ...(frameId ? { frameId } : {}),
})

describe("arrowheads - the board's render lists", () => {
    test("the stroke is cut back and the heads ride beside it, filled in the stroke's colour", () => {
        const item = buildFrameRenderLists({ paths: [arrowPath("p1", [A(200, 300), A(400, 300)], {})] }).flat[0]
        if (!("path" in item)) throw new Error("expected a path item")
        // 4 wide: an 18-long triangle, the stroke ending 17 short of the tip.
        expect(endsNear(item.path.d, 383, 300)).toBe(true)
        expect(item.path.heads?.startsWith("M 400 300")).toBe(true)
        // A path with no heads carries no heads key at all.
        const plain = buildFrameRenderLists({ paths: [arrowPath("p2", [A(200, 300), A(400, 300)], { endMarker: undefined })] }).flat[0]
        if (!("path" in plain)) throw new Error("expected a path item")
        expect("heads" in plain.path).toBe(false)
        expect(plain.path.d.endsWith("400 300")).toBe(true)
    })

    test("a frame in the playback lane keeps an EMPTY heads entry when nothing draws, so the element exists", () => {
        const rect = { x: 0, y: 0, width: 400, height: 300 }
        const lists = buildFrameRenderLists({
            paths: [arrowPath("m1", [A(20, 50), A(180, 50)], {}, "vf1")],
            frameClips: new Map([["vf1", rect]]),
            frameStateData: new Map([["vf1", { origin: { x: 0, y: 0 }, overrides: { m1: { trim: { start: 0, end: 0, offset: 0 } } }, suppressAnchorEdit: true, nativeLane: true }]]),
        })
        const item = lists.clipGroups[0].items[0]
        if (!("path" in item)) throw new Error("expected a path item")
        expect(item.path.d).toBe("")
        expect(item.path.heads).toBe("")
        // Liveness: half way on, the head is there.
        const half = buildFrameRenderLists({
            paths: [arrowPath("m1", [A(20, 50), A(180, 50)], {}, "vf1")],
            frameClips: new Map([["vf1", rect]]),
            frameStateData: new Map([["vf1", { origin: { x: 0, y: 0 }, overrides: { m1: { trim: { start: 0, end: 0.5, offset: 0 } } }, suppressAnchorEdit: true, nativeLane: true }]]),
        }).clipGroups[0].items[0]
        if (!("path" in half)) throw new Error("expected a path item")
        // Frame-local, inset by the 1 px clip border: the tip at x 100 - 1.
        expect(startsNear(half.path.heads, 99, 49)).toBe(true)
    })

    test("a keyed stroke width sizes the head; a keyed stroke of none takes it away", () => {
        const rect = { x: 0, y: 0, width: 400, height: 300 }
        const at = (over: { stroke?: string; strokeWidth?: number }) => {
            const it = buildFrameRenderLists({
                paths: [arrowPath("m1", [A(20, 50), A(180, 50)], {}, "vf1")],
                frameClips: new Map([["vf1", rect]]),
                frameStateData: new Map([["vf1", { origin: { x: 0, y: 0 }, overrides: { m1: { style: over } }, suppressAnchorEdit: true }]]),
            }).clipGroups[0].items[0]
            if (!("path" in it)) throw new Error("expected a path item")
            return it.path
        }
        // 8 wide: the stroke ends 34 short of the tip (179 frame-local).
        expect(endsNear(at({ strokeWidth: 8 }).d, 145, 49)).toBe(true)
        expect(at({ stroke: "none" }).heads).toBe("")
        expect(at({ stroke: "none" }).d.endsWith("179 49")).toBe(true)
    })

    test("a gradient stroke's ramp paints the heads too, over a box grown to hold them", () => {
        const ramp = { kind: "linear" as const, stops: [{ position: 0, color: "#ff0000" }, { position: 1, color: "#0000ff" }], angle: 0 }
        const item = buildFrameRenderLists({ paths: [arrowPath("p1", [A(200, 300), A(400, 300)], { stroke: ramp })] }).flat[0]
        if (!("path" in item)) throw new Error("expected a path item")
        expect(item.path.style.stroke).toBe("none")
        expect(item.path.grad?.heads).toBe(item.path.heads)
        const reach = Math.hypot(4.5, 2.25) * 4
        expect(near(item.path.grad!.box.y, 300 - reach)).toBe(true)
        expect(near(item.path.grad!.box.width, 200 + 2 * reach)).toBe(true)
    })
})

const isRed = (p: { r: number; g: number; b: number } | null | undefined) => !!p && p.r > 200 && p.g < 80 && p.b < 80

describe("arrowheads - on the board", () => {
    const mount = (paths: VectorPath[], nodes: GraphNode[] = []) => {
        const graph: Graph = { nodes, connections: [], annotations: { strokes: [], paths } }
        magerie.setWindowSize(900, 700)
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
    }

    test("the head paints where the line ends, and nowhere past it", () => {
        mount([arrowPath("p1", [A(200, 300), A(400, 300)], {})])
        expect(elementExists("vector-path-heads-p1")).toBe(true)
        magerie.forceRender()
        // Liveness: the stroke itself.
        expect(isRed(magerie.readPixel(300, 300))).toBe(true)
        // 8 back from the tip the head is 4 each side; the stroke only 2.
        expect(isRed(magerie.readPixel(392, 303))).toBe(true)
        expect(isRed(magerie.readPixel(384, 307))).toBe(true)
        expect(isRed(magerie.readPixel(404, 300))).toBe(false)
        expect(isRed(magerie.readPixel(392, 306))).toBe(false)
    })

    test("without a head the same spot is empty (the head, not the stroke, painted it)", () => {
        mount([arrowPath("p1", [A(200, 300), A(400, 300)], { endMarker: undefined })])
        magerie.forceRender()
        expect(isRed(magerie.readPixel(300, 300))).toBe(true)
        expect(isRed(magerie.readPixel(392, 303))).toBe(false)
        expect(elementExists("vector-path-heads-p1")).toBe(false)
    })

    test("a press on the head selects its line, and the selected line keeps its head", () => {
        // 8 wide: the head is 18 each side at its base, and (366, 315) is 11 px
        // past the stroke's edge, beyond the stroke's own 6 px hit slop.
        mount([arrowPath("p1", [A(200, 300), A(400, 300)], { strokeWidth: 8 })])
        pointerSequence([
            { type: "down", x: 366, y: 340 },
            { type: "up", x: 366, y: 340 },
        ])
        expect(elementExists("vector-body")).toBe(false)   // liveness: empty board selects nothing
        pointerSequence([
            { type: "down", x: 366, y: 315 },
            { type: "up", x: 366, y: 315 },
        ])
        expect(elementExists("vector-body")).toBe(true)
        // The edit overlay draws the selected path, head included.
        expect(elementExists("vector-body-heads")).toBe(true)
        expect(elementExists("vector-path-heads-p1")).toBe(false)
        magerie.forceRender()
        expect(isRed(magerie.readPixel(366, 315))).toBe(true)
    })
})

function frameNode(params: Record<string, unknown>): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 200, height: 100, label: "Frame",
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { width: 200, height: 100, ...params },
    }
}

describe("arrowheads - the Frame raster draws what the board draws", () => {
    // A triangle at the end, an open arrow at the start; frame-local (20, 50)
    // to (180, 50), 4 wide.
    const member = arrowPath("m1", [A(120, 150), A(280, 150)], { startMarker: "arrow" }, "vf1")
    const SAMPLES: Array<{ at: [number, number]; red: boolean; what: string }> = [
        { at: [100, 50], red: true, what: "the stroke" },
        { at: [172, 53], red: true, what: "inside the end triangle" },
        { at: [184, 50], red: false, what: "past the tip" },
        { at: [27.4, 55.2], red: true, what: "on the start arrow's arm" },
        { at: [32, 53.5], red: false, what: "in the arrow's open notch" },
        { at: [16, 50], red: false, what: "ahead of the start tip" },
    ]

    test("the raster", async () => {
        const gpu = isGPUAvailable() ? createGPUContext() : undefined
        if (!gpu) return skip(missing("gpu"))
        if (typeof gpu.renderVectorPathsToTexture !== "function") return skip(missing("native-vector-raster"))
        const members = computeFrameMembers({ id: "vf1", x: 100, y: 100 }, [member])
        const result = await vectorFrameNode.execute({ width: 200, height: 100, backgroundColor: "#ffffff", pixelRatio: 1, _members: members } as never, createMockContext({ gpu }))
        if (result[0].output.type !== "image") throw new Error("expected an image")
        const tex = (result[0].output.handle as { textureId: string }).textureId
        const px = gpu.readbackTexture(tex)!
        const at = (x: number, y: number) => {
            const i = (Math.round(y) * 200 + Math.round(x)) * 4
            return { r: px.data[i], g: px.data[i + 1], b: px.data[i + 2] }
        }
        for (const s of SAMPLES) expect({ what: s.what, red: isRed(at(...s.at)) }).toEqual({ what: s.what, red: s.red })
        gpu.releaseTexture(tex)
    })

    test("the board", () => {
        const graph: Graph = { nodes: [frameNode({})], connections: [], annotations: { strokes: [], paths: [member] } }
        magerie.setWindowSize(900, 700)
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        magerie.forceRender()
        for (const s of SAMPLES) expect({ what: s.what, red: isRed(magerie.readPixel(Math.round(100 + s.at[0]), Math.round(100 + s.at[1]))) }).toEqual({ what: s.what, red: s.red })
    })
})

describe("arrowheads - playback carries a draw-on head", () => {
    test("the head travels with the trim while the lane plays", async () => {
        const tracks: FrameKeyframes["tracks"] = {
            m1: { trim: [{ t: 0, v: { start: 0, end: 0, offset: 0 }, ease: { kind: "linear" } }, { t: 1, v: { start: 0, end: 1, offset: 0 } }] },
        }
        const node = frameNode({ clipContents: false, animationMode: "keyframes", keyframes: { tracks, fps: 10, duration: 1, loop: false, playhead: 0 } })
        const graph: Graph = { nodes: [node], connections: [], annotations: { strokes: [], paths: [arrowPath("m1", [A(120, 150), A(280, 150)], {}, "vf1")] } }
        magerie.setWindowSize(900, 700)
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        expect(selectNode("vf1")).toBe(true)
        magerie.injectKey("Enter", "Enter"); flushAll()
        const tipX = () => { const b = getPathBounds("vector-path-heads-m1"); return b && b.width > 3 ? b.x + b.width : null }
        const seen: number[] = []
        const end = Date.now() + 2000
        while (Date.now() < end && seen.length < 40) {
            await new Promise(r => setTimeout(r, 40))
            flushAll()
            const x = tipX()
            if (x !== null) seen.push(x)
            if (x !== null && x > 260) break
        }
        magerie.injectKey("Enter", "Enter"); flushAll()
        // Seen at several places, moving right, and reaching the far end.
        expect(seen.length >= 3).toBe(true)
        expect(seen[seen.length - 1] - seen[0] > 40).toBe(true)
        expect(seen[seen.length - 1] > 260).toBe(true)
    })
})

describe("arrowheads - Lottie export", () => {
    const member = { id: "m1", anchors: [A(20, 50), A(180, 50)], closed: false, style: { fill: "none", stroke: RED, strokeWidth: 4, endMarker: "triangle" as const }, pivot: { x: 100, y: 50 } }
    const shapesOf = (anim: ReturnType<typeof exportLottie>["anim"]): LottieShape[] => (anim.layers[0].shapes?.[0] as LottieShape).it ?? []

    test("a still head exports as a filled group in the stroke's colour, the stroke cut under it", () => {
        const { anim, stats } = exportLottie({ name: "a", width: 200, height: 100, pixelsPerUnit: 1, fps: 10, duration: 0, members: [member] })
        const it = shapesOf(anim)
        const sh = it.find(s => s.ty === "sh") as unknown as { ks: { k: { v: number[][] } } }
        const [lx, ly] = sh.ks.k.v[sh.ks.k.v.length - 1]
        expect(near(lx, 163, CUT) && near(ly, 50)).toBe(true)
        const heads = it.find(s => s.ty === "gr" && s.nm === "Arrowheads")
        expect(!!heads).toBe(true)
        const fl = heads!.it!.find(s => s.ty === "fl") as unknown as { c: { k: number[] } }
        expect(fl.c.k.slice(0, 3)).toEqual([1, 0, 0])
        expect("arrowhead" in stats.skipped).toBe(false)
    })

    test("a head on a trimmed path cannot follow in Lottie: it is named in the loss note", () => {
        const tracks = { m1: { trim: [{ t: 0, v: { start: 0, end: 0, offset: 0 }, ease: { kind: "linear" as const } }, { t: 1, v: { start: 0, end: 1, offset: 0 } }] } }
        const { anim, stats, lossy } = exportLottie({ name: "a", width: 200, height: 100, pixelsPerUnit: 1, fps: 10, duration: 1, members: [member], tracks: tracks as never })
        expect(shapesOf(anim).some(s => s.ty === "gr" && s.nm === "Arrowheads")).toBe(false)
        expect(stats.skipped.arrowhead).toBe(1)
        expect(lossy).toBe(true)
        expect(describeLottieExportLoss(stats).includes("1 arrowhead")).toBe(true)
    })
})
