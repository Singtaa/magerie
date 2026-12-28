// The Circular Splatter's contour walk, native (#1309).
//
// magerie.imaging.isoContour (src/core/imaging/ImagingOps.cpp) is the only
// walk: its JS twin pinned it point for point on both platforms (Mac, and
// MSVC on Windows) and was then removed. These pins hold what the twin
// stood for:
// - every point sits on the 0.5 crossing of a cell edge, in doubles (a float
//   crossing is off by about 1e-7 and goes red);
// - the points form one closed loop, each step within a cell;
// - of two loops the longest wins (the small one is met first in scan order,
//   so a walk that kept the first loop goes red);
// - saddles, an odd size, an empty and an all-inside field, bad dimensions,
//   and a real SDF Shape remap.

import { describeIf, test, expect, stubNative, Pixels } from "./framework"
import { createMockContext, asGPUHandle } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { extractContour, type IsoField } from "../src/nodes/generators/splatterCircular/core"
import { DISTANCE_ISO_REMAP_KERNEL } from "../src/nodes/generators/splatterCircular/definition"
import { sdfShapeNode } from "../src/nodes/generators/sdfShape"

const HAS_NATIVE = typeof magerie !== "undefined" && typeof magerie.imaging?.isoContour === "function"

// A remapped field as the node reads it back: 0.5 on the contour, a band of
// `band` px either side, channel 0 only matters.
function fieldFrom(w: number, h: number, sd: (x: number, y: number) => number, band = 8): IsoField {
    const data = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const v = Math.max(0, Math.min(1, 0.5 - sd(x, y) / band))
        const i = (y * w + x) * 4
        data[i] = Math.round(v * 255); data[i + 1] = data[i]; data[i + 2] = data[i]; data[i + 3] = 255
    }
    return { data, w, h }
}

const disc = (cx: number, cy: number, r: number) => (x: number, y: number) => Math.hypot(x - cx, y - cy) - r
const hexagon = (cx: number, cy: number, r: number) => (x: number, y: number) => {
    const px = Math.abs(x - cx), py = Math.abs(y - cy)
    return Math.max(px * 0.866 + py * 0.5, py) - r
}

function walk(field: IsoField): Array<{ x: number; y: number }> {
    const buf = magerie.imaging!.isoContour(field.data, field.w, field.h)
    if (!buf) throw new Error("isoContour gave undefined on a valid field")
    const xy = new Float64Array(buf)
    return Array.from({ length: xy.length / 2 }, (_, i) => ({ x: xy[2 * i], y: xy[2 * i + 1] }))
}

/** How far each point is off the 0.5 crossing of the cell edge it sits on
 *  (the worst one), and how many points sit on no edge. */
function offCrossing(field: IsoField, pts: Array<{ x: number; y: number }>): { worst: number; offEdge: number } {
    const px = new Pixels(field.w, field.h, new Uint8Array(field.data), "iso field")
    const at = (x: number, y: number) => px.at(x, y).r / 255
    let worst = 0, offEdge = 0
    for (const p of pts) {
        let v: number
        if (Number.isInteger(p.y)) {
            const i = Math.floor(p.x)
            v = at(i, p.y) + (at(Math.min(field.w - 1, i + 1), p.y) - at(i, p.y)) * (p.x - i)
        } else if (Number.isInteger(p.x)) {
            const j = Math.floor(p.y)
            v = at(p.x, j) + (at(p.x, Math.min(field.h - 1, j + 1)) - at(p.x, j)) * (p.y - j)
        } else { offEdge++; continue }
        worst = Math.max(worst, Math.abs(v - 0.5))
    }
    return { worst, offEdge }
}

/** The longest step between neighbours, the closing step included. */
function longestStep(pts: Array<{ x: number; y: number }>): number {
    let worst = 0
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length]
        worst = Math.max(worst, Math.hypot(a.x - b.x, a.y - b.y))
    }
    return worst
}

function expectLoopOnCrossing(field: IsoField, pts: Array<{ x: number; y: number }>, minPoints: number) {
    expect(pts.length).toBeGreaterThan(minPoints)   // liveness: a real contour
    const c = offCrossing(field, pts)
    expect(c.offEdge).toBe(0)
    expect(c.worst).toBeLessThan(1e-9)
    expect(longestStep(pts)).toBeLessThan(1.5)      // a cell's diagonal is 1.414
}

describeIf(HAS_NATIVE, "Circular Splatter contour walk (#1309)", () => {
    const W = 512, H = 512

    test("a hexagon frame: one closed loop on the 0.5 crossing, around the frame", () => {
        const f = fieldFrom(W, H, hexagon(256, 256, 170))
        const pts = walk(f)
        expectLoopOnCrossing(f, pts, 500)
        for (const p of pts) expect(Math.abs(hexagon(256, 256, 170)(p.x, p.y))).toBeLessThan(1)
    })

    test("a crescent (non-convex): the loop follows both arcs", () => {
        const sd = (x: number, y: number) => Math.max(disc(256, 256, 180)(x, y), -disc(320, 220, 150)(x, y))
        const f = fieldFrom(W, H, sd)
        const pts = walk(f)
        expectLoopOnCrossing(f, pts, 500)
        // Points on the inner (concave) arc: a centre ray-march never finds them.
        const inner = pts.filter(p => Math.abs(disc(320, 220, 150)(p.x, p.y)) < 1).length
        expect(inner).toBeGreaterThan(100)
    })

    test("two loops: the longer one wins, though the small one comes first in scan order", () => {
        const f = fieldFrom(W, H, (x, y) => Math.min(disc(130, 110, 60)(x, y), disc(340, 320, 110)(x, y)))
        const pts = walk(f)
        expectLoopOnCrossing(f, pts, 300)
        for (const p of pts) expect(Math.abs(disc(340, 320, 110)(p.x, p.y))).toBeLessThan(1)
    })

    test("saddles, a ripple field: steps stay within a cell", () => {
        const f = fieldFrom(W, H, (x, y) => 6 * Math.sin(x * 0.09) * Math.cos(y * 0.07), 4)
        const pts = walk(f)
        expect(pts.length).toBeGreaterThan(20)
        const c = offCrossing(f, pts)
        expect(c.offEdge).toBe(0)
        expect(c.worst).toBeLessThan(1e-9)
        // The longest loop of a ripple meets the border, so only the inner steps.
        let worst = 0
        for (let i = 1; i < pts.length; i++) worst = Math.max(worst, Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y))
        expect(worst).toBeLessThan(1.5)
    })

    test("an odd size, 301x187", () => {
        const f = fieldFrom(301, 187, disc(150, 93, 70))
        expectLoopOnCrossing(f, walk(f), 200)
    })

    test("an empty field and an all-inside field give no contour", () => {
        for (const v of [0, 255]) {
            const data = new Uint8Array(64 * 64 * 4).fill(v)
            expect(walk({ data, w: 64, h: 64 }).length).toBe(0)
        }
    })

    test("bad dimensions give undefined, and extractContour no contour", () => {
        const data = new Uint8Array(16 * 16 * 4)
        expect(magerie.imaging!.isoContour(data, 32, 32)).toBe(undefined)
        expect(magerie.imaging!.isoContour(data, 0, 16)).toBe(undefined)
        expect(extractContour({ data, w: 32, h: 32 })).toEqual([])
    })

    test("extractContour is the native walk, called once", () => {
        const f = fieldFrom(W, H, hexagon(256, 256, 170))
        const imaging = magerie.imaging!
        const real = imaging.isoContour
        let calls = 0
        stubNative(imaging, "isoContour", (d, w, h) => { calls++; return real(d, w, h) })
        const t0 = Date.now(); const a = extractContour(f); const nativeMs = Date.now() - t0
        expect(calls).toBe(1)
        expect(a).toEqual(walk(f))
        console.log(`[contour-parity] 512x512 hexagon: native ${nativeMs} ms`)
    })
})

describeIf(HAS_NATIVE && isGPUAvailable(), "Circular Splatter contour walk on a real SDF Shape remap (#1309)", () => {
    test("a hexagon's distance field, remapped as the node does: one closed loop on the crossing", async () => {
        const gpu = createGPUContext()!
        const ctx = createMockContext({ nodeId: "contour-parity", outputSize: { width: 1024, height: 1024 }, gpu })
        const sdf = await sdfShapeNode.execute(
            { ...sdfShapeNode.getDefaultParams(), shape: "hexagon", size: 0.9, width: 1024, height: 1024, fillColor: "#ffffff", backgroundColor: "#00000000" } as never, ctx)
        const dist = sdf.find(o => o.portId === "out-distance")?.output
        if (dist?.type !== "image") throw new Error(`the SDF Shape distance gave ${dist?.type ?? "no output"}`)
        const remap = gpu.compileAndRunShader!(DISTANCE_ISO_REMAP_KERNEL.forPlatform(), asGPUHandle(dist.handle).textureId, 512, 512, 14, 8, 0, 0)
        if (!remap) throw new Error("the remap kernel gave no texture")
        const rb = gpu.readbackTexture(remap.textureId)
        gpu.releaseTexture(remap.textureId)
        for (const o of sdf) if (o.output.type === "image") gpu.releaseTexture(asGPUHandle(o.output.handle).textureId)
        if (!rb) throw new Error("the remap read back nothing")
        const f = { data: new Uint8Array(rb.data), w: rb.width, h: rb.height }
        expectLoopOnCrossing(f, walk(f), 100)
    })
})
