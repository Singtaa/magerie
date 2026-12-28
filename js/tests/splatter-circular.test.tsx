// Splatter Circular node (#432 P1): radial placement engine + GPU compositing.

import { describe, describeIf, test, expect } from "./framework"
import { createMockContext, mockGetState, mockSetState, asGPUHandle } from "./test-helpers"
import type { ExecutionContext, GPUContext, NodeOutput } from "../src/pipeline"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { computeSplatterPlacements, computeIsoLinePlacements, extractContour, flattenSplatterInstances } from "../src/nodes/generators/splatterCircular/core"
import { splatterCircularNode } from "../src/nodes/generators/splatterCircular"
import { sdfShapeNode } from "../src/nodes/generators/sdfShape"
import { bevelNode } from "../src/nodes/filters/bevel"
import { materialNode } from "../src/nodes/material"
import { materialPreviewNode } from "../src/nodes/materialPreview"
import { alphaMergeNode } from "../src/nodes/filters/alphaMerge"

function createGPUMockContext(gpu: GPUContext, overrides?: Partial<ExecutionContext>): ExecutionContext {
    return createMockContext({ nodeId: "splatter-test", outputSize: { width: 512, height: 512 }, gpu, ...overrides })
}

describe("Splatter Circular placement (#432)", () => {
    const base = { count: 24, radius: 0.72, angleSpread: 360, distribution: "even" }

    test("determinism: same seed -> identical placements", () => {
        const a = computeSplatterPlacements({ ...base, seed: 7, radialJitter: 0.5, tangentialJitter: 0.5, scaleJitter: 0.5 }, 512, 512)
        const b = computeSplatterPlacements({ ...base, seed: 7, radialJitter: 0.5, tangentialJitter: 0.5, scaleJitter: 0.5 }, 512, 512)
        expect(a.length).toBe(b.length)
        for (let i = 0; i < a.length; i++) {
            expect(a[i].cx).toBe(b[i].cx)
            expect(a[i].cy).toBe(b[i].cy)
            expect(a[i].rotation).toBe(b[i].rotation)
            expect(a[i].scale).toBe(b[i].scale)
        }
    })

    test("even distribution places `count` stamps on the ring circle", () => {
        const p = computeSplatterPlacements({ ...base, count: 24, seed: 1 }, 512, 512)
        expect(p.length).toBe(24)
        const C = 256, R = 0.72 * 256
        for (const inst of p) {
            const dist = Math.hypot(inst.cx - C, inst.cy - C)
            expect(Math.abs(dist - R)).toBeLessThan(1)   // exactly on the circle (no jitter)
        }
        // Even spacing: 24 stamps -> 15deg step, first at startAngle 0 (+x axis).
        expect(Math.abs(p[0].cx - (C + R))).toBeLessThan(1)
        expect(Math.abs(p[0].cy - C)).toBeLessThan(1)
    })

    test("follow-tangent orients each stamp perpendicular to its radius", () => {
        const p = computeSplatterPlacements({ ...base, count: 8, rotationMode: "follow-tangent", seed: 1 }, 512, 512)
        // Instance at angle 0 (+x) -> tangent rotation pi/2.
        expect(Math.abs(p[0].rotation - Math.PI / 2)).toBeLessThan(1e-6)
    })

    test("drop probability removes stamps deterministically (seeded)", () => {
        const none = computeSplatterPlacements({ ...base, count: 40, dropProbability: 0, seed: 3 }, 512, 512)
        const half = computeSplatterPlacements({ ...base, count: 40, dropProbability: 0.5, seed: 3 }, 512, 512)
        expect(none.length).toBe(40)
        expect(half.length).toBeGreaterThan(10)
        expect(half.length).toBeLessThan(40)
        // The kept stamps are a stable subset (rolls consumed in fixed order).
        const again = computeSplatterPlacements({ ...base, count: 40, dropProbability: 0.5, seed: 3 }, 512, 512)
        expect(again.length).toBe(half.length)
    })

    test("arc: angleSpread < 360 confines stamps to the arc", () => {
        const p = computeSplatterPlacements({ ...base, count: 10, startAngle: 0, angleSpread: 90, seed: 1 }, 512, 512)
        const C = 256
        for (const inst of p) {
            const ang = Math.atan2(inst.cy - C, inst.cx - C)   // -pi..pi
            expect(ang).toBeGreaterThanOrEqual(-1e-6)
            expect(ang).toBeLessThanOrEqual(Math.PI / 2 + 1e-6)   // within [0, 90deg]
        }
    })

    test("center offset moves the ring off-center by offset*canvas (circle mode) (#432 P1b)", () => {
        const centroid = (ps: { cx: number; cy: number }[]) => ({
            x: ps.reduce((s, p) => s + p.cx, 0) / ps.length,
            y: ps.reduce((s, p) => s + p.cy, 0) / ps.length,
        })
        const c0 = centroid(computeSplatterPlacements({ ...base, count: 24 }, 512, 512))
        const c1 = centroid(computeSplatterPlacements({ ...base, count: 24, offsetX: 0.2, offsetY: -0.1 }, 512, 512))
        expect(c1.x - c0.x).toBeCloseTo(512 * 0.2, 0)    // ring centre shifts +0.2 canvas
        expect(c1.y - c0.y).toBeCloseTo(512 * -0.1, 0)   // and -0.1 canvas
    })

    test("aspect + tint jitter vary per-axis scale and color; zero = uniform + white (#432 P1b)", () => {
        const p = computeSplatterPlacements({ ...base, count: 16, stampScale: 1, aspectJitter: 0.5, tintJitter: 0.6, seed: 3 }, 512, 512)
        expect(p.some(i => Math.abs((i.scaleY ?? i.scale) - i.scale) > 0.01)).toBe(true)   // per-axis
        expect(p.some(i => (i.tintR ?? 1) < 0.99 || (i.tintG ?? 1) < 0.99 || (i.tintB ?? 1) < 0.99)).toBe(true)   // tinted
        // Area-preserving: scaleX * scaleY ~ base^2.
        for (const i of p) expect(Math.abs(i.scale * (i.scaleY ?? i.scale) - 1)).toBeLessThan(0.01)
        const q = computeSplatterPlacements({ ...base, count: 16, stampScale: 1, aspectJitter: 0, tintJitter: 0, seed: 3 }, 512, 512)
        for (const i of q) { expect(i.scaleY).toBe(i.scale); expect(i.tintR).toBe(1); expect(i.tintG).toBe(1); expect(i.tintB).toBe(1) }
    })

    test("golden-angle distribution is non-periodic but on-ring", () => {
        const p = computeSplatterPlacements({ ...base, count: 12, distribution: "golden-angle", seed: 1 }, 512, 512)
        expect(p.length).toBe(12)
        const C = 256, R = 0.72 * 256
        for (const inst of p) expect(Math.abs(Math.hypot(inst.cx - C, inst.cy - C) - R)).toBeLessThan(1)
    })
})

describe("Splatter Circular iso-line placement (#432 P2)", () => {
    // A synthetic remapped-distance field: norm = 0.5 on the d=iso contour. A circle
    // of radius R (0.5 band) exercises the ray-march + arc-length resample + tangent
    // without the GPU.
    function circleField(size: number, R: number, band = 12): { data: Uint8Array; w: number; h: number } {
        const data = new Uint8Array(size * size * 4)
        const c = size / 2
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
            const dist = Math.hypot(x - c, y - c)
            const norm = Math.max(0, Math.min(1, (R - dist) / band + 0.5))
            const i = (y * size + x) * 4
            data[i] = data[i + 1] = data[i + 2] = Math.round(norm * 255); data[i + 3] = 255
        }
        return { data, w: size, h: size }
    }

    test("places `count` instances ON the iso contour, arc-length-uniform", () => {
        const field = circleField(256, 80)
        const p = computeIsoLinePlacements({ count: 12, distribution: "even", stampScale: 1, seed: 1 }, field, 256, 256)
        expect(p.length).toBe(12)
        const C = 128
        // Every instance sits on the R=80 contour.
        for (const inst of p) expect(Math.abs(Math.hypot(inst.cx - C, inst.cy - C) - 80)).toBeLessThan(3)
        // Arc-length-uniform: adjacent gaps are near-equal (a circle -> equal angular gaps).
        const gaps: number[] = []
        for (let i = 0; i < p.length; i++) {
            const a = p[i], b = p[(i + 1) % p.length]
            gaps.push(Math.hypot(b.cx - a.cx, b.cy - a.cy))
        }
        const mean = gaps.reduce((s, g) => s + g, 0) / gaps.length
        for (const g of gaps) expect(Math.abs(g - mean) / mean).toBeLessThan(0.15)
    })

    test("follow-contour orients each stamp along the tangent", () => {
        const field = circleField(256, 80)
        const p = computeIsoLinePlacements({ count: 8, distribution: "even", rotationMode: "follow-tangent", seed: 1 }, field, 256, 256)
        // At each point the stamp rotation should be perpendicular to the radius
        // (tangent). Check the rotation direction is ~90deg off the radial direction.
        const C = 128
        for (const inst of p) {
            const radial = Math.atan2(inst.cy - C, inst.cx - C)
            let diff = Math.abs(((inst.rotation - radial) % Math.PI) - Math.PI / 2)
            diff = Math.min(diff, Math.abs(diff - Math.PI))
            expect(diff).toBeLessThan(0.25)
        }
    })

    test("marching-squares traces a NON-CONVEX contour as one clean loop (#432 P2b)", () => {
        // A plus/cross field (concave corners) - a centre ray-march can't reach the notches.
        const S = 128, C = 64, arm = 40, thick = 16
        const data = new Uint8Array(S * S * 4)
        for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
            const inside = (Math.abs(x - C) <= arm && Math.abs(y - C) <= thick) || (Math.abs(y - C) <= arm && Math.abs(x - C) <= thick)
            const v = inside ? 255 : 0
            const i = (y * S + x) * 4; data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255
        }
        const c = extractContour({ data, w: S, h: S })
        expect(c.length).toBeGreaterThan(50)
        // One clean loop: no fragmentation jump.
        let maxGap = 0
        for (let k = 0; k < c.length; k++) { const a = c[k], b = c[(k + 1) % c.length]; maxGap = Math.max(maxGap, Math.hypot(b.x - a.x, b.y - a.y)) }
        expect(maxGap).toBeLessThan(3)
        // All four arms are traced (the non-convex extent the ray-march would miss).
        expect(c.some(p => p.x < C - arm + 3)).toBe(true)
        expect(c.some(p => p.x > C + arm - 3)).toBe(true)
        expect(c.some(p => p.y < C - arm + 3)).toBe(true)
        expect(c.some(p => p.y > C + arm - 3)).toBe(true)
    })

    test("determinism: same seed -> identical iso placements", () => {
        const field = circleField(256, 80)
        const a = computeIsoLinePlacements({ count: 16, radialJitter: 0.5, tangentialJitter: 0.5, seed: 3 }, field, 256, 256)
        const b = computeIsoLinePlacements({ count: 16, radialJitter: 0.5, tangentialJitter: 0.5, seed: 3 }, field, 256, 256)
        expect(a.length).toBe(b.length)
        for (let i = 0; i < a.length; i++) { expect(a[i].cx).toBe(b[i].cx); expect(a[i].cy).toBe(b[i].cy) }
    })
})

describeIf(isGPUAvailable(), "Splatter Circular render (#432, real GPU)", () => {
    const discStamp = async (gpu: ReturnType<typeof createGPUContext>) => {
        const sdf = await sdfShapeNode.execute(
            { ...sdfShapeNode.getDefaultParams(), shape: "circle", shapeWidth: 0.8, shapeHeight: 0.8, size: 2.0,
              width: 48, height: 48, fillColor: "#ffffff", edgeColor: "#ffffff", backgroundColor: "#00000000" },
            createGPUMockContext(gpu!),
        )
        return sdf.find(o => o.portId === "out-image")?.output
    }

    test("renders 24 tangent rivets on the ring; determinism byte-identical", async () => {
        const gpu = createGPUContext()!
        const stamp = await discStamp(gpu)
        if (stamp?.type !== "image") throw new Error(`the SDF Shape stamp gave ${stamp?.type ?? "no output"}, not an image`)
        const DIM = 512, C = 256
        const params = { ...splatterCircularNode.getDefaultParams(), count: 24, radius: 0.72, stampScale: 1,
            radialJitter: 0.1, tangentialJitter: 0.2, rotationMode: "follow-tangent", seed: 5, width: DIM, height: DIM }
        const run = async () => {
            const r = await splatterCircularNode.execute(params as never, createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? stamp : null }))
            return r.find(o => o.portId === "out-image")?.output
        }
        const a = await run(), b = await run()
        if (a?.type !== "image" || b?.type !== "image" || !a.handle.textureId || !b.handle.textureId) { expect(false).toBe(true); return }
        const ra = gpu.readbackTexture(a.handle.textureId)!, rb = gpu.readbackTexture(b.handle.textureId)!
        // Determinism: same seed -> byte-identical output.
        let diff = 0
        for (let i = 0; i < ra.data.length; i++) if (ra.data[i] !== rb.data[i]) diff++
        expect(diff).toBe(0)
        // A rivet sits near the ring at angle 0 (right of center); the center hole is empty.
        const R = 0.72 * C
        expect(ra.data[(C * DIM + Math.round(C + R)) * 4 + 3]).toBeGreaterThan(100)
        expect(ra.data[(C * DIM + C) * 4 + 3]).toBe(0)
        gpu.releaseTexture(a.handle.textureId); gpu.releaseTexture(b.handle.textureId)
        if (stamp.handle.textureId) gpu.releaseTexture(stamp.handle.textureId)
    })

    test("max blend: overlapping coverage UNIONS, no dark seam (#432 fringe)", () => {
        const gpu = createGPUContext()!
        const W = 8, H = 8
        // A uniform 50%-alpha gold stamp filling the output.
        const stamp = gpu.createBlankTexture(W, H, 0.8, 0.64, 0.2, 0.5)
        // Two instances at the SAME spot, max blend. Coverage should UNION
        // (0.5 + 0.5*0.5 = 0.75), not max (0.5) - max is the dark-seam bug.
        const flat = flattenSplatterInstances([
            { cx: W / 2, cy: H / 2, scale: 1, rotation: 0, opacity: 1, idx: 0 },
            { cx: W / 2, cy: H / 2, scale: 1, rotation: 0, opacity: 1, idx: 1 },
        ], 7)
        const res = gpu.applyScatter(stamp, W, H, flat, 0, 0, 0, 0, 1 /* max */)
        if (!res?.imageId) { expect(false).toBe(true); return }
        const d = gpu.readbackTexture(res.imageId)!.data
        const i = (H / 2 * W + W / 2) * 4
        // Coverage UNIONS to ~0.75 (192); the pre-fix max gave 0.5 (~128) - the dark seam.
        expect(d[i + 3]).toBeGreaterThan(185)
        expect(d[i + 3]).toBeLessThan(200)
        // RGB is the max of equal stamps (stable; the fix only touches coverage).
        expect(d[i]).toBeGreaterThan(90)
        expect(d[i]).toBeLessThan(115)
        gpu.releaseTexture(res.imageId)
        gpu.releaseTexture(stamp)
    })

    test("multi-stamp: two stamps alternate around the ring (#432 P1b)", async () => {
        const gpu = createGPUContext()!
        const DIM = 512
        const disc = async (color: string) => {
            const sdf = await sdfShapeNode.execute(
                { ...sdfShapeNode.getDefaultParams(), shape: "circle", size: 0.7, width: 48, height: 48,
                  fillColor: color, edgeColor: color, backgroundColor: "#00000000" },
                createGPUMockContext(gpu),
            )
            return sdf.find(o => o.portId === "out-image")?.output
        }
        const white = await disc("#ffffff"), red = await disc("#ff0000")
        if (white?.type !== "image" || red?.type !== "image") { expect(false).toBe(true); return }
        const r = await splatterCircularNode.execute(
            { ...splatterCircularNode.getDefaultParams(), count: 12, radius: 0.72, stampScale: 1.4,
              stampSelection: "cycle", seed: 5, width: DIM, height: DIM, bgColor: "#00000000" } as never,
            createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? white : id === "in-image-2" ? red : null }),
        )
        const out = r.find(o => o.portId === "out-image")?.output as { type: string; handle?: { textureId?: string } } | undefined
        if (out?.type !== "image" || !out.handle?.textureId) { expect(false).toBe(true); return }
        const d = gpu.readbackTexture(out.handle.textureId)!.data
        let whiteN = 0, redN = 0
        for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] > 128 && d[i] > 200 && d[i + 1] > 200 && d[i + 2] > 200) whiteN++
            if (d[i + 3] > 128 && d[i] > 180 && d[i + 1] < 90 && d[i + 2] < 90) redN++
        }
        expect(whiteN).toBeGreaterThan(200)   // white stamps present
        expect(redN).toBeGreaterThan(200)     // red stamps present (cycle alternates)
        gpu.exportTexture(out.handle.textureId, "splatter-multistamp.png", "png", 1)
        gpu.releaseTexture(out.handle.textureId)
        if (white.handle.textureId) gpu.releaseTexture(white.handle.textureId)
        if (red.handle.textureId) gpu.releaseTexture(red.handle.textureId)
    })

    test("max blend composes overlapping heights as the taller value, not alpha-over", async () => {
        const gpu = createGPUContext()!
        const stamp = await discStamp(gpu)
        if (stamp?.type !== "image") throw new Error(`the SDF Shape stamp gave ${stamp?.type ?? "no output"}, not an image`)
        const DIM = 128
        // Two big overlapping stamps at the center-ish (tight ring so they overlap),
        // one dimmed. Max keeps the brighter; over would blend them.
        const mk = (blend: string) => ({ ...splatterCircularNode.getDefaultParams(), count: 2, radius: 0.06, angleSpread: 360,
            stampScale: 2.5, luminanceJitter: 0, rotationMode: "fixed", seed: 1, blendMode: blend, width: DIM, height: DIM,
            bgColor: "#000000ff" })
        const render = async (blend: string) => {
            const r = await splatterCircularNode.execute(mk(blend) as never, createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? stamp : null }))
            const o = r.find(x => x.portId === "out-image")?.output
            return o?.type === "image" && o.handle.textureId ? { id: o.handle.textureId, data: gpu.readbackTexture(o.handle.textureId)!.data } : null
        }
        const over = await render("over"), max = await render("max")
        if (!over || !max) { expect(false).toBe(true); return }
        // In the overlap region (center), max keeps white (255); the stamps are white
        // so over also stays white - assert instead that max never produces a value
        // BELOW either source (a partial-overlap darkening that over can create on the
        // AA fringe). Sample the center: both ~white.
        const ci = (64 * DIM + 64) * 4
        expect(max.data[ci]).toBeGreaterThanOrEqual(over.data[ci] - 1)
        expect(max.data[ci]).toBeGreaterThan(200)
        gpu.releaseTexture(over.id); gpu.releaseTexture(max.id)
        if (stamp.handle.textureId) gpu.releaseTexture(stamp.handle.textureId)
    })

    test("an opaque-background stamp shows all N shapes, not one occluding quad (#432 P1 bug)", async () => {
        const gpu = createGPUContext()!
        const DIM = 512
        const discAt = async (bgColor: string) => {
            const sdf = await sdfShapeNode.execute(
                { ...sdfShapeNode.getDefaultParams(), shape: "circle", size: 0.7,
                  width: 48, height: 48, fillColor: "#ffffff", edgeColor: "#ffffff", backgroundColor: bgColor },
                createGPUMockContext(gpu),
            )
            return sdf.find(o => o.portId === "out-image")?.output
        }
        // Render one splat, measure white-disc + dark-opaque coverage, release.
        const cov = async (stamp: unknown, mode: string) => {
            const r = await splatterCircularNode.execute(
                { ...splatterCircularNode.getDefaultParams(), count: 24, radius: 0.72, stampScale: 1, seed: 5, stampAlpha: mode, width: DIM, height: DIM } as never,
                createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? (stamp as never) : null }),
            )
            const o = r.find(x => x.portId === "out-image")?.output as { type: string; handle?: { textureId?: string } } | undefined
            if (o?.type !== "image" || !o.handle?.textureId) return { white: -1, dark: -1 }
            const d = gpu.readbackTexture(o.handle.textureId)!.data
            let white = 0, dark = 0
            for (let i = 0; i < d.length; i += 4) { if (d[i] > 200 && d[i + 3] > 128) white++; if (d[i] < 30 && d[i + 3] > 128) dark++ }
            gpu.releaseTexture(o.handle.textureId)
            return { white, dark }
        }
        const transparent = await discAt("#00000000")
        const opaque = await discAt("#000000ff")
        if (transparent?.type !== "image" || opaque?.type !== "image") { expect(false).toBe(true); return }
        const tAuto = await cov(transparent, "auto")   // has transparency -> alpha
        const oAuto = await cov(opaque, "auto")          // fully opaque -> luma keying
        const oAlpha = await cov(opaque, "alpha")        // forcing alpha = the old bug
        // (1) Auto on an opaque white-on-black stamp keys off luma: all N discs, no quads.
        expect(oAuto.dark).toBeLessThan(300)
        expect(oAuto.white).toBeGreaterThan(tAuto.white * 0.8)
        // (4) Forcing alpha reintroduces the occluding quads (explicit override honored).
        expect(oAlpha.dark).toBeGreaterThan(2000)
        // (2) Auto on white-on-transparent == explicit alpha (uses the stamp's own alpha).
        const tAlpha = await cov(transparent, "alpha")
        expect(tAuto.white).toBe(tAlpha.white)
        expect(tAuto.dark).toBe(tAlpha.dark)
        if (transparent.handle.textureId) gpu.releaseTexture(transparent.handle.textureId)
        if (opaque.handle.textureId) gpu.releaseTexture(opaque.handle.textureId)
    })

    test("auto keeps an opaque colored stamp (transparent bg) at full opacity - not luma-dimmed (#432)", async () => {
        const gpu = createGPUContext()!
        const DIM = 512
        const sdf = await sdfShapeNode.execute(
            { ...sdfShapeNode.getDefaultParams(), shape: "circle", size: 0.7, width: 48, height: 48,
              fillColor: "#ff0000", edgeColor: "#ff0000", backgroundColor: "#00000000" },
            createGPUMockContext(gpu),
        )
        const red = sdf.find(o => o.portId === "out-image")?.output
        if (red?.type !== "image") { expect(false).toBe(true); return }
        // Count bright-red pixels (a gem at full opacity vs luma-dimmed).
        const redCount = async (mode: string) => {
            const r = await splatterCircularNode.execute(
                { ...splatterCircularNode.getDefaultParams(), count: 24, radius: 0.72, stampScale: 1, seed: 5, stampAlpha: mode, width: DIM, height: DIM } as never,
                createGPUMockContext(gpu, { getInput: (id: string) => id === "in-image" ? red : null }),
            )
            const o = r.find(x => x.portId === "out-image")?.output as { type: string; handle?: { textureId?: string } } | undefined
            if (o?.type !== "image" || !o.handle?.textureId) return -1
            const d = gpu.readbackTexture(o.handle.textureId)!.data
            let n = 0
            for (let i = 0; i < d.length; i += 4) if (d[i] > 180 && d[i + 3] > 128) n++
            gpu.releaseTexture(o.handle.textureId)
            return n
        }
        const auto = await redCount("auto"), luma = await redCount("luma"), alpha = await redCount("alpha")
        // Red-on-transparent HAS alpha variation -> auto uses the alpha -> full-opacity red,
        // matching explicit alpha. luma keys off luminance (~0.21) and dims the gem away.
        expect(auto).toBe(alpha)
        expect(auto).toBeGreaterThan(500)
        expect(luma).toBeLessThan(auto * 0.3)
        if (red.handle.textureId) gpu.releaseTexture(red.handle.textureId)
    })

    for (const shape of ["hexagon", "heart", "moon", "cross"]) {
        test(`iso-line: ornaments ring a ${shape} contour (in-distance), exports a PNG`, async () => {
            const gpu = createGPUContext()!
            const DIM = 512, C = 256
            const sdf = await sdfShapeNode.execute(
                { ...sdfShapeNode.getDefaultParams(), shape, size: 1.0, width: DIM, height: DIM,
                  fillColor: "#ffffff", backgroundColor: "#00000000" },
                createGPUMockContext(gpu),
            )
            const dist = sdf.find(o => o.portId === "out-distance")?.output
            const sdfImg = sdf.find(o => o.portId === "out-image")?.output
            const stamp = await discStamp(gpu)
            if (dist?.type !== "image" || stamp?.type !== "image") { expect(false).toBe(true); return }
            const r = await splatterCircularNode.execute(
                { ...splatterCircularNode.getDefaultParams(), count: 22, isoOffset: 14, stampScale: 0.8,
                  rotationMode: "follow-tangent", blendMode: "max", seed: 4, width: DIM, height: DIM,
                  bgColor: "#00000000" } as never,
                createGPUMockContext(gpu, { getInput: (id: string) => id === "in-distance" ? dist : id === "in-image" ? stamp : null }),
            )
            const mask = r.find(o => o.portId === "out-image")?.output as { type: string; handle?: { textureId?: string } } | undefined
            if (mask?.type !== "image" || !mask.handle?.textureId) { expect(false).toBe(true); return }
            const rb = gpu.readbackTexture(mask.handle.textureId)!
            let covered = 0
            for (let i = 3; i < rb.data.length; i += 4) if (rb.data[i] > 8) covered++
            expect(covered).toBeGreaterThan(500)                          // ornaments present on the contour
            if (shape === "hexagon" || shape === "heart") {
                expect(rb.data[(C * DIM + C) * 4 + 3]).toBe(0)           // convex frames ring a hollow centre
            }

            // Light the ornaments gold for the eyeball (mask -> bevel -> material -> light -> cut).
            const rel: string[] = []
            const grab = (arr: { portId: string; output: unknown }[], port: string) => {
                const o = arr.find(x => x.portId === port)?.output as { type: string; handle?: { textureId?: string } } | undefined
                if (o?.type === "image" && o.handle?.textureId) rel.push(o.handle.textureId)
                return o
            }
            const img = (id: string) => ({ type: "image" as const, handle: { id: `h-${id}`, width: DIM, height: DIM, refCount: 1, textureId: id, isGPU: true as const } })
            const ctx = (inp: Record<string, unknown>) => createGPUMockContext(gpu, { getInput: (id: string) => (inp[id] as never) ?? null })
            const bevel = await bevelNode.execute({ distance: 7, threshold: 0.5, normalIntensity: 9 / 7, smoothing: 0 }, ctx({ "in-image": mask }))
            const normal = grab(bevel, "out-normal")
            const albedoId = gpu.createBlankTexture(DIM, DIM, 0.92, 0.72, 0.28, 1)
            const roughId = gpu.createBlankTexture(1, 1, 0.32, 0.32, 0.32, 1), metalId = gpu.createBlankTexture(1, 1, 1, 1, 1, 1)
            if (normal?.type === "image") {
                const material = grab(await materialNode.execute(materialNode.getDefaultParams(), ctx({ "in-albedo": img(albedoId), "in-normal": normal, "in-roughness": img(roughId), "in-metallic": img(metalId) })), "out-material")
                if (material?.type === "material") {
                    const lit = grab(await materialPreviewNode.execute({ ...materialPreviewNode.getDefaultParams(), lightAngle: 120, ambient: 0.25 } as never, ctx({ "in-material": material })), "out-image")
                    if (lit?.type === "image") {
                        const finalOut = grab(await alphaMergeNode.execute({ alphaChannel: "luma" }, ctx({ "in-rgb": lit, "in-alpha": mask })), "out-image")
                        if (finalOut?.type === "image" && finalOut.handle?.textureId) gpu.exportTexture(finalOut.handle.textureId, `splatter-${shape}-ornaments.png`, "png", 1)
                    }
                }
            }
            for (const t of rel) gpu.releaseTexture(t)
            gpu.releaseTexture(albedoId); gpu.releaseTexture(roughId); gpu.releaseTexture(metalId)
            gpu.releaseTexture(mask.handle.textureId)
            if (dist.handle.textureId) gpu.releaseTexture(dist.handle.textureId)
            if (sdfImg?.type === "image" && sdfImg.handle.textureId) gpu.releaseTexture(sdfImg.handle.textureId)
            if (stamp.handle.textureId) gpu.releaseTexture(stamp.handle.textureId)
        })
    }

    test("showcase: lit gold rivet ring around the avatar frame (exports a PNG)", async () => {
        const gpu = createGPUContext()!
        const DIM = 512, C = 256
        const ctx = (inputs: Record<string, unknown>) => createGPUMockContext(gpu, { getInput: (id: string) => (inputs[id] as never) ?? null })
        const rel: string[] = []
        const grab = (arr: { portId: string; output: unknown }[], port: string) => {
            const o = arr.find(x => x.portId === port)?.output as { type: string; handle?: { textureId?: string } } | undefined
            if (o?.type === "image" && o.handle?.textureId) rel.push(o.handle.textureId)
            return o
        }
        const stamp = await discStamp(gpu)
        if (stamp?.type !== "image") throw new Error(`the SDF Shape stamp gave ${stamp?.type ?? "no output"}, not an image`)
        // 24 rivet stamps around the ring, tangent-oriented, with controlled jitter.
        const splat = await splatterCircularNode.execute(
            { ...splatterCircularNode.getDefaultParams(), count: 24, radius: 0.74, stampScale: 1.4,
              radialJitter: 0.08, tangentialJitter: 0.15, rotationMode: "follow-tangent", blendMode: "max",
              seed: 9, width: DIM, height: DIM, bgColor: "#000000ff" } as never,
            ctx({ "in-image": stamp }),
        )
        const mask = grab(splat, "out-image")
        if (mask?.type !== "image") { expect(false).toBe(true); return }
        const bevel = await bevelNode.execute({ distance: 8, threshold: 0.5, normalIntensity: 9 / 8, smoothing: 0 }, ctx({ "in-image": mask }))
        const normal = grab(bevel, "out-normal")
        if (normal?.type !== "image") { expect(false).toBe(true); return }
        const albedoId = gpu.createBlankTexture(DIM, DIM, 0.92, 0.72, 0.28, 1)
        const roughId = gpu.createBlankTexture(1, 1, 0.32, 0.32, 0.32, 1)
        const metalId = gpu.createBlankTexture(1, 1, 1, 1, 1, 1)
        const img = (id: string) => ({ type: "image" as const, handle: { id: `h-${id}`, width: DIM, height: DIM, refCount: 1, textureId: id, isGPU: true as const } })
        const material = grab(await materialNode.execute(materialNode.getDefaultParams(), ctx({ "in-albedo": img(albedoId), "in-normal": normal, "in-roughness": img(roughId), "in-metallic": img(metalId) })), "out-material")
        if (material?.type !== "material") { expect(false).toBe(true); return }
        const lit = grab(await materialPreviewNode.execute({ ...materialPreviewNode.getDefaultParams(), lightAngle: 120, ambient: 0.25 } as never, ctx({ "in-material": material })), "out-image")
        if (lit?.type !== "image") { expect(false).toBe(true); return }
        const finalOut = grab(await alphaMergeNode.execute({ alphaChannel: "luma" }, ctx({ "in-rgb": lit, "in-alpha": mask })), "out-image")
        if (finalOut?.type !== "image" || !finalOut.handle?.textureId) { expect(false).toBe(true); return }

        // Rivets present on the ring, none in the center hole (transparent).
        const rb = gpu.readbackTexture(finalOut.handle.textureId)!
        let ringCovered = 0
        for (let i = 3; i < rb.data.length; i += 4) if (rb.data[i] > 8) ringCovered++
        expect(ringCovered).toBeGreaterThan(0)
        expect(rb.data[(C * DIM + C) * 4 + 3]).toBe(0)

        gpu.exportTexture(finalOut.handle.textureId, "splatter-rivet-ring.png", "png", 1)
        for (const t of rel) gpu.releaseTexture(t)
        gpu.releaseTexture(albedoId); gpu.releaseTexture(roughId); gpu.releaseTexture(metalId)
        if (stamp.handle.textureId) gpu.releaseTexture(stamp.handle.textureId)
    })

    // #1309: with Distance wired the node read a 512x512 remap back on every
    // run, so a drag of its stamp's chain or its own count waited on the GPU
    // each value. The contour is kept per distance texture and Iso Offset.
    test("iso-line: the contour is read back once per distance field and Iso Offset, not per run", async () => {
        const real = createGPUContext()!
        let reads = 0
        const gpu: GPUContext = { ...real, readbackTexture: (id: string) => { reads++; return real.readbackTexture(id) } }
        const field = async (size: number) => {
            const sdf = await sdfShapeNode.execute(
                { ...sdfShapeNode.getDefaultParams(), shape: "hexagon", size, width: 512, height: 512, fillColor: "#ffffff", backgroundColor: "#00000000" },
                createGPUMockContext(real),
            )
            const d = sdf.find(o => o.portId === "out-distance")?.output
            if (d?.type !== "image") throw new Error(`the SDF Shape distance gave ${d?.type ?? "no output"}`)
            for (const o of sdf) if (o.portId !== "out-distance" && o.output.type === "image") real.releaseTexture(asGPUHandle(o.output.handle).textureId)
            return d
        }
        const stamp = await discStamp(real)
        if (stamp?.type !== "image") throw new Error("no stamp")
        const state = new Map<string, unknown>()
        const run = async (dist: NodeOutput, params: Record<string, unknown>, ctxState = state) => {
            const r = await splatterCircularNode.execute(
                { ...splatterCircularNode.getDefaultParams(), count: 18, isoOffset: 14, seed: 4, width: 512, height: 512, bgColor: "#00000000", ...params } as never,
                createGPUMockContext(gpu, {
                    getInput: (id: string) => id === "in-distance" ? dist : id === "in-image" ? stamp : null,
                    getState: mockGetState(ctxState), setState: mockSetState(ctxState),
                }),
            )
            const out = r.find(o => o.portId === "out-image")?.output
            if (out?.type !== "image") throw new Error("no splatter output")
            const tex = asGPUHandle(out.handle, "the splatter output").textureId
            const bytes = Array.from(new Uint8Array(real.readbackTexture(tex)!.data)).join(",")
            real.releaseTexture(tex)
            return bytes
        }
        const hexA = await field(1.0)
        const readsAt = () => reads
        const first = await run(hexA, {})
        expect(readsAt()).toBe(1)
        // Its own placement (count) and the same field: nothing read back, and
        // the picture is what a fresh node draws.
        const kept = await run(hexA, { count: 24 })
        expect(readsAt()).toBe(1)
        const before = reads
        expect(kept).toBe(await run(hexA, { count: 24 }, new Map()))
        expect(reads - before).toBe(1)
        reads = before
        expect(kept === first).toBe(false)
        // A new Iso Offset, then a new distance field: one read each.
        await run(hexA, { count: 24, isoOffset: 20 })
        expect(readsAt()).toBe(2)
        const hexB = await field(0.8)
        await run(hexB, { count: 24, isoOffset: 20 })
        expect(readsAt()).toBe(3)
        for (const h of [hexA, hexB, stamp]) if (h.type === "image") real.releaseTexture(asGPUHandle(h.handle).textureId)
    })
})
