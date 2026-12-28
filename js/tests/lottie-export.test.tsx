// Lottie export (K-P3, #634): round trip through the importer, States
// sampling, the visibility -> in/out reduction, text / image members
// counted, and the panel buttons routing to the node button action.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, click } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode } from "./node-graph-utils"
import { exportLottie, importLottie, sampleAnimationToTracks, describeLottieExportLoss } from "../src/lottie"
import type { LottieExportMember } from "../src/lottie"
import { evaluateStates, evaluateTracks } from "../src/pipeline-core"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorPaint, VectorGradientPaint } from "../src/graph-model"
import { isGradientPaint } from "../src/graph-model"
import type { FrameKeyframes, FrameState, MemberKeyTracks } from "../src/node-types"

function near(a: number, b: number, eps = 1e-2) {
    expect(Math.abs(a - b) < eps).toBe(true)
}

const square = (id: string, x: number, y: number, size: number): LottieExportMember => {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return { id, anchors: [a(x, y), a(x + size, y), a(x + size, y + size), a(x, y + size)], closed: true, style: { fill: "#ff000080", stroke: "#0000ff", strokeWidth: 2, strokeCap: "butt", strokeDasharray: [4, 2] }, pivot: { x: x + size / 2, y: y + size / 2 }, kind: "path" }
}

describe("lottie export - Keyframes round trip", () => {
    test("tracks come back through the importer within a hair; geometry + paints survive", () => {
        const tracks: Record<string, MemberKeyTracks> = {
            m1: {
                pivot: { x: 30, y: 30 },
                translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "bezier", x1: 0.42, y1: 0, x2: 0.58, y2: 1 } }, { t: 1, v: { x: 40, y: 10 } }],
                scale: [{ t: 0, v: { x: 1, y: 1 }, ease: { kind: "hold" } }, { t: 1, v: { x: 2, y: 2 } }],
                rotation: [{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 1, v: Math.PI / 2 }],
                opacity: [{ t: 0, v: 1 }, { t: 1, v: 0.25 }],
            },
        }
        // 2 px per unit: the export is in pixels, the importer's px land as units.
        const out = exportLottie({ name: "rt", width: 100, height: 100, pixelsPerUnit: 2, fps: 30, duration: 1, members: [square("m1", 20, 20, 20)], tracks })
        expect(out.lossy).toBe(false)
        expect(out.anim.w).toBe(200)
        expect(out.anim.fr).toBe(30)
        expect(out.anim.op).toBe(30)
        expect(out.anim.layers.length).toBe(1)
        const layer = out.anim.layers[0]
        expect(layer.ks.a!.k).toEqual([60, 60])
        const st = (layer.shapes![0].it ?? []).find(s => s.ty === "st")!
        expect(st.lc).toBe(1)
        expect(Array.isArray(st.d) && st.d.length === 3).toBe(true)
        // Round trip.
        let n = 0
        const back = importLottie(out.anim, { newId: () => `b${++n}`, frameId: "vf" })
        expect(back.paths.length).toBe(1)
        expect(back.paths[0].style.fill).toBe("#ff000080")
        expect(back.paths[0].style.stroke).toBe("#0000ff")
        near(back.paths[0].style.strokeWidth, 4)
        const tr = back.tracks[back.paths[0].id]
        expect(tr.translate!.length).toBe(2)
        near(tr.translate![1].v.x, 80)     // 40 units * 2 px
        near(tr.translate![1].v.y, 20)
        expect(tr.translate![0].ease).toEqual({ kind: "bezier", x1: 0.42, y1: 0, x2: 0.58, y2: 1 })
        near(tr.scale![1].v.x, 2)
        expect(tr.scale![0].ease).toEqual({ kind: "hold" })
        near(tr.rotation![1].v, Math.PI / 2)
        near(tr.opacity![1].v, 0.25)
        // Playing both at t=0.5 agrees (translate in px vs units).
        const a = evaluateTracks({ keyframes: { tracks }, t: 0.5, elementIds: ["m1"] }).get("m1")!
        const b = evaluateTracks({ keyframes: { tracks: back.tracks }, t: 0.5, elementIds: [back.paths[0].id] }).get(back.paths[0].id)!
        near(b.transform.translate.x, a.transform.translate.x * 2, 0.1)
        near(b.opacity, a.opacity, 0.01)
    })

    test("visibility maps to in / out; a third toggle is counted; text + image members are counted", () => {
        const tracks: Record<string, MemberKeyTracks> = {
            m1: { visible: [{ t: 0, v: false }, { t: 0.5, v: true }, { t: 1.5, v: false }] },
            m2: { visible: [{ t: 0, v: true }, { t: 0.5, v: false }, { t: 1, v: true }, { t: 1.5, v: false }] },
        }
        const out = exportLottie({
            name: "vis", width: 100, height: 100, pixelsPerUnit: 1, fps: 10, duration: 2,
            members: [square("m1", 0, 0, 10), square("m2", 20, 0, 10), { ...square("t1", 40, 0, 10), kind: "text" }],
            tracks,
        })
        const l1 = out.anim.layers.find(l => l.nm === "Path 1")!
        expect(l1.ip).toBe(5)
        expect(l1.op).toBe(15)
        expect(out.stats.approximatedVisibility).toBe(1)
        expect(out.stats.skipped).toEqual({ text: 1 })
        expect(out.lossy).toBe(true)
        expect(describeLottieExportLoss(out.stats)).toBe("1 visibility track reduced to in/out; skipped 1 text")
        // Top layer first: Lottie lists the LAST painted member first.
        expect(out.anim.layers[0].nm).toBe("Path 2")
    })
})

describe("lottie export - States mode samples the springs", () => {
    test("sampleAnimationToTracks yields per-frame linear keys the exporter turns into a moving layer", () => {
        const states: FrameState[] = [
            { id: "s0", holdSec: 0.2, overrides: {} },
            { id: "s1", holdSec: 0.2, overrides: { m1: { transform: { pivot: { x: 5, y: 5 }, translate: { x: 50, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 }, opacity: 0.5 } } },
        ]
        const resolve = (t: number) => evaluateStates({ states, transitions: [{ duration: 0.4, bounce: 0, stagger: 0, staggerFrom: "start", staggerSeed: 0, enterExit: "fade" }], loop: false, t, elementIds: ["m1"], pivots: new Map([["m1", { x: 5, y: 5 }]]) })
        const tracks = sampleAnimationToTracks(resolve, ["m1"], 10, 1)
        expect(tracks.m1.translate!.length).toBe(11)
        expect(tracks.m1.translate!.every(k => k.ease?.kind === "linear")).toBe(true)
        near(tracks.m1.translate![10].v.x, 50, 0.5)
        near(tracks.m1.opacity![10].v, 0.5, 0.01)
        const out = exportLottie({ name: "st", width: 100, height: 100, pixelsPerUnit: 1, fps: 10, duration: 1, members: [square("m1", 0, 0, 10)], tracks })
        const p = out.anim.layers[0].ks.p!
        expect(p.a).toBe(1)
        expect((p.k as unknown[]).length).toBe(11)
    })
})

describe("lottie export - the panel buttons route to the node button action", () => {
    function frame(id: string, params: Record<string, unknown>): GraphNode {
        return { id, type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false, ...params } }
    }
    const member: VectorPath = { id: "m1", anchors: [{ x: 150, y: 150, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }, { x: 250, y: 150, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }, { x: 250, y: 250, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }
    const TWO_KEYS: FrameKeyframes = { tracks: { m1: { translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 60, y: 0 } }] } }, playhead: 0 }

    function mount(params: Record<string, unknown>, log: NodeGraphAction[]) {
        const graph: Graph = { nodes: [frame("vf1", params)], connections: [], annotations: { strokes: [], paths: [member] } }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        click("vector-frame-tab-states-vf1")
        flushAll()
    }
    const pressed = (log: NodeGraphAction[]) => log.filter(a => a.type === "nodeButtonPress" && (a as { buttonKey?: string }).buttonKey === "exportLottieButton")

    test("Keyframes gear -> Export Lottie", () => {
        const log: NodeGraphAction[] = []
        mount({ animationMode: "keyframes", keyframes: TWO_KEYS }, log)
        click("frame-kf-gear-vf1")
        flushAll()
        click("frame-kf-export-lottie-vf1")
        flushAll()
        expect(pressed(log).length).toBe(1)
    })

    test("States transport -> Lottie", () => {
        const log: NodeGraphAction[] = []
        mount({ states: [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: {} }], activeState: 1 }, log)
        click("frame-export-lottie-vf1")
        flushAll()
        expect(pressed(log).length).toBe(1)
    })
})

// Gradient paints (#639 phase A5)

describe("lottie export - gradient paints round trip", () => {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    /** A SQUARE member, so the geometry round trips exactly (a non-square box
     *  stretches the model's ramp and Lottie's does not - see below). */
    const gradMember = (paint: VectorPaint, slot: "fill" | "stroke" = "fill"): LottieExportMember => ({
        id: "g1",
        anchors: [a(0, 0), a(100, 0), a(100, 100), a(0, 100)],
        closed: true,
        style: slot === "fill"
            ? { fill: paint, stroke: "none", strokeWidth: 0 }
            : { fill: "none", stroke: paint, strokeWidth: 4, strokeCap: "butt" },
        pivot: { x: 50, y: 50 },
        kind: "path",
    })
    const RAMP: VectorGradientPaint = {
        kind: "linear",
        stops: [{ position: 0, color: "#ff0000" }, { position: 1, color: "#0000ff" }],
        angle: 0,
    }
    const exportOne = (m: LottieExportMember) =>
        exportLottie({ name: "g", width: 100, height: 100, pixelsPerUnit: 1, fps: 30, duration: 0, members: [m] })
    const shapeOf = (out: ReturnType<typeof exportOne>, ty: string) =>
        (out.anim.layers[0].shapes![0].it ?? []).find(s => s.ty === ty)

    test("a gradient FILL emits gf, not a flattened fl", () => {
        const out = exportOne(gradMember(RAMP))
        expect(shapeOf(out, "fl")).toBe(undefined)
        const gf = shapeOf(out, "gf")!
        expect(gf.t).toBe(1)                                   // linear
        expect(gf.g!.p).toBe(2)
        expect(gf.g!.k.k).toEqual([0, 1, 0, 0, 1, 0, 0, 1])    // two OPAQUE stops: no alpha ramp
        // angle 0 spans the paint box left to right, in layer pixels.
        expect(gf.s!.k).toEqual([0, 50])
        expect((gf.e as { k: number[] }).k).toEqual([100, 50])
        // A square box and an axis-aligned angle is an EXACT mapping.
        expect(out.stats.approximatedGradients).toBe(0)
        expect(out.lossy).toBe(false)
    })

    test("the ramp comes back through the importer as the same gradient", () => {
        const out = exportOne(gradMember(RAMP))
        let n = 0
        const back = importLottie(out.anim, { newId: () => `b${++n}`, frameId: "vf" })
        const fill = back.paths[0].style.fill
        expect(isGradientPaint(fill)).toBe(true)
        if (!isGradientPaint(fill)) return
        expect(fill.kind).toBe("linear")
        expect(fill.stops.map(s => s.color)).toEqual(["#ff0000", "#0000ff"])
        expect(fill.stops.map(s => s.position)).toEqual([0, 1])
        near(fill.angle ?? 0, 0)
    })

    test("a translucent stop rides the SEPARATE alpha ramp Lottie packs after the colours", () => {
        const fade: VectorGradientPaint = {
            kind: "linear",
            stops: [{ position: 0, color: "#ffffff" }, { position: 1, color: "#ffffff", alpha: 0 }],
        }
        const out = exportOne(gradMember(fade))
        const gf = shapeOf(out, "gf")!
        // 2 colour stops (4 floats each), then 2 alpha stops (2 floats each).
        expect(gf.g!.k.k).toEqual([0, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 0])
        let n = 0
        const back = importLottie(out.anim, { newId: () => `b${++n}`, frameId: "vf" })
        const fill = back.paths[0].style.fill
        expect(isGradientPaint(fill) && fill.stops[0].alpha).toBe(1)
        expect(isGradientPaint(fill) && fill.stops[1].alpha).toBe(0)
    })

    test("a gradient STROKE emits gs, keeping width, cap and dash", () => {
        const m = gradMember(RAMP, "stroke")
        m.style.strokeDasharray = [6, 3]
        const out = exportOne(m)
        expect(shapeOf(out, "st")).toBe(undefined)
        const gs = shapeOf(out, "gs")!
        // `w` is declared LottieProperty<number>; exporters wrap a scalar in a
        // one-element array, so read it without asserting the lie away.
        expect(JSON.stringify(gs.w!.k)).toBe("[4]")
        expect(gs.lc).toBe(1)
        expect(Array.isArray(gs.d) && gs.d.length === 3).toBe(true)
        // The stroke's outer half lies outside the fill bbox, so the box grows
        // by half the width - the same rule the board and the raster use.
        expect(gs.s!.k).toEqual([-2, 50])
        expect((gs.e as { k: number[] }).k).toEqual([102, 50])
    })

    test("a radial carries its centre; a non-square box is NAMED, not silent", () => {
        const radial: VectorGradientPaint = { kind: "radial", stops: RAMP.stops, center: { x: 0.25, y: 0.75 } }
        const square = exportOne(gradMember(radial))
        const gf = shapeOf(square, "gf")!
        expect(gf.t).toBe(2)
        expect(gf.s!.k).toEqual([25, 75])       // the centre, in layer px
        expect((gf.e as { k: number[] }).k).toEqual([75, 75])   // + half the box width
        expect(square.stats.approximatedGradients).toBe(0)

        // A WIDE box: Lottie's radial is a circle, the model's spans the box.
        const wide = gradMember(radial)
        wide.anchors = [a(0, 0), a(200, 0), a(200, 100), a(0, 100)]
        const out = exportOne(wide)
        expect(out.stats.approximatedGradients).toBe(1)
        expect(out.lossy).toBe(true)
        expect(describeLottieExportLoss(out.stats)).toBe("1 gradient reshaped to a non-square box")

        // A LINEAR ramp on the same wide box is exact while it stays axis
        // aligned, and a near miss once it does not.
        const flat = exportOne({ ...wide, style: { ...wide.style, fill: RAMP } })
        expect(flat.stats.approximatedGradients).toBe(0)
        const diag = exportOne({ ...wide, style: { ...wide.style, fill: { ...RAMP, angle: Math.PI / 4 } } })
        expect(diag.stats.approximatedGradients).toBe(1)
    })

    test("a keyed colour still wins: paint keys hold colours, so the ramp stands down", () => {
        const m = gradMember(RAMP)
        const out = exportLottie({
            name: "g", width: 100, height: 100, pixelsPerUnit: 1, fps: 30, duration: 1, members: [m],
            tracks: { g1: { pivot: { x: 50, y: 50 }, fill: [{ t: 0, v: "#00ff00" }, { t: 1, v: "#ffff00" }] } },
        })
        expect(shapeOf(out, "gf")).toBe(undefined)
        const fl = shapeOf(out, "fl")!
        expect(fl.c!.a).toBe(1)      // animated, from the keys
    })
})
