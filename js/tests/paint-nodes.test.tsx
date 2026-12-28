// The painted-texture nodes (docs/guides/wow-textures.md): Paint Planes, Paint
// Mottle and Hue Patches, and the tiling noise the last two share. Pinned
// here: what each does to the picture (the planes and their range, the dabs
// and the smear, the tints at the picture's own value), that each control
// changes the pixels, that alpha is kept, that what tiles stays tiling, and
// that the GPU draws what each CPU twin draws.

import { describe, describeIf, test, expect, readTexture } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { NodeOutput } from "../src/pipeline"
import type { HuePatchesParams, PaintMottleParams, PaintPlanesParams } from "../src/node-types"
import { getNodeRegistry, ShaderOutputFormat } from "../src/nodes"
import { paintPlanesNode } from "../src/nodes/filters/paintPlanes"
import { paintMottleNode } from "../src/nodes/filters/paintMottle"
import { huePatchesNode } from "../src/nodes/filters/huePatches"
import { paintPlanesCPU } from "../src/nodes/filters/paintPlanes/core"
import { paintMottleCPU } from "../src/nodes/filters/paintMottle/core"
import { huePatchesCPU } from "../src/nodes/filters/huePatches/core"
import { paintNoiseFbm } from "../src/nodes/_paintNoise"
import { createCPUImageHandle } from "../src/nodes/imageHandles"

const W = 64, H = 48

type AnyNode = { execute: (p: never, ctx: never) => Promise<{ output: NodeOutput }[]>; getDefaultParams?: () => unknown }

/** A grey picture from a function of (x, y) in 0..1, opaque. */
function grey(f: (x: number, y: number) => number, w = W, h = H): Uint8Array {
    const px = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const v = Math.round(255 * Math.min(1, Math.max(0, f(x, y))))
            const i = (y * w + x) * 4
            px[i] = v; px[i + 1] = v; px[i + 2] = v; px[i + 3] = 255
        }
    }
    return px
}

/** A soft bumpy value that tiles: whole sine periods across both axes. */
const bumps = () => grey((x, y) => 0.5 + 0.3 * Math.sin(2 * Math.PI * x / W * 2) * Math.cos(2 * Math.PI * y / H * 3))

/** A picture rolled dx pixels to the right, round the edge. */
function roll(px: Uint8Array, dx: number): Uint8Array {
    const out = new Uint8Array(px.length)
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out.set(px.subarray((y * W + x) * 4, (y * W + x) * 4 + 4), (y * W + (x + dx) % W) * 4)
    return out
}

function differs(a: Uint8Array, b: Uint8Array): number {
    let n = 0
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++
    return n
}

/** Mean |red(x=0) - red(x=W-1)| across the wrap, and the mean of the same
 *  step between neighbouring columns inside. */
function seamAndInside(px: Uint8Array): { seam: number; inside: number } {
    let seam = 0, inside = 0
    for (let y = 0; y < H; y++) {
        seam += Math.abs(px[(y * W) * 4] - px[(y * W + W - 1) * 4])
        for (let x = 1; x < W; x++) inside += Math.abs(px[(y * W + x) * 4] - px[(y * W + x - 1) * 4])
    }
    return { seam: seam / H, inside: inside / (H * (W - 1)) }
}

async function runNode(node: AnyNode, src: Uint8Array, p: object, gpu: boolean): Promise<{ bytes: Uint8Array; tiles: boolean }> {
    const g = gpu ? createGPUContext()! : undefined
    let input: NodeOutput
    let texture: string | undefined
    if (g) {
        texture = magerie.gpu!.createTextureFromRGBA(src, W, H)
        input = { type: "image", handle: { id: "src", isGPU: true, textureId: texture, width: W, height: H } } as NodeOutput
    } else {
        const handle = createCPUImageHandle("src", W, H)
        handle.data.set(src)
        input = { type: "image", handle }
    }
    try {
        const ctx = createMockContext({ nodeId: "paint", gpu: g, getInput: (id: string) => id === "in-image" ? input : null })
        const [out] = await node.execute({ ...(node.getDefaultParams!() as object), ...p } as never, ctx as never)
        if (out.output.type !== "image") throw new Error(`gave ${out.output.type}: ${JSON.stringify(out.output)}`)
        const h = out.output.handle
        const bytes = h.isGPU ? new Uint8Array(readTexture(h.textureId).data) : new Uint8Array(h.data)
        if (h.isGPU) g!.releaseTexture(h.textureId)
        return { bytes, tiles: h.tiles === true }
    } finally {
        if (texture) magerie.gpu!.releaseTexture(texture)
    }
}

/** GPU against the CPU twin: the share of bytes more than `tol` apart, and the worst. */
async function gpuVsCpu(node: AnyNode, src: Uint8Array, p: object, tol = 1): Promise<{ off: number; worst: number; tiles: [boolean, boolean] }> {
    const g = await runNode(node, src, p, true)
    const c = await runNode(node, src, p, false)
    let off = 0, worst = 0
    for (let i = 0; i < g.bytes.length; i++) {
        const d = Math.abs(g.bytes[i] - c.bytes[i])
        if (d > tol) off++
        worst = Math.max(worst, d)
    }
    return { off: off / g.bytes.length, worst, tiles: [g.tiles, c.tiles] }
}

describe("the painted-texture noise", () => {
    test("tiles over the picture, and spreads across most of 0..1", () => {
        let lo = 1, hi = 0
        // One seed on a 4 x 3 lattice has few extremes: five seeds between them reach both ends.
        for (let i = 0; i < 2000; i++) {
            const u = (i * 0.618) % 1, v = (i * 0.414) % 1, seed = 1 + (i % 5)
            const n = paintNoiseFbm(u, v, [4, 3], 3, seed)
            expect(Math.abs(n - paintNoiseFbm(u + 1, v, [4, 3], 3, seed))).toBeLessThan(0.0001)
            expect(Math.abs(n - paintNoiseFbm(u, v - 1, [4, 3], 3, seed))).toBeLessThan(0.0001)
            lo = Math.min(lo, n); hi = Math.max(hi, n)
        }
        expect(lo).toBeLessThan(0.2)
        expect(hi).toBeGreaterThan(0.8)
    })
})

describe("Paint Planes", () => {
    const P = (p: Partial<PaintPlanesParams> = {}): PaintPlanesParams => ({ ...paintPlanesNode.getDefaultParams!(), ...p })
    const reds = (px: Uint8Array) => { const s = new Set<number>(); for (let i = 0; i < px.length; i += 4) s.add(px[i]); return [...s].sort((a, b) => a - b) }

    test("is registered under its name, in Adjustments", () => {
        const def = getNodeRegistry().get("paintPlanes")
        expect(def?.displayName).toBe("Paint Planes")
        expect(def?.family).toBe("adjustments")
    })

    test("cuts a ramp into Levels flat planes, across the ramp's own range", () => {
        const ramp = grey((x) => 0.2 + 0.4 * x / (W - 1))
        for (const levels of [3, 6]) {
            const out = paintPlanesCPU(ramp, W, H, P({ levels, smooth: 0, soften: 0 }), false)
            const vs = reds(out)
            expect(vs.length).toBe(levels)
            expect(Math.abs(vs[0] - 51)).toBeLessThanOrEqual(1)
            expect(Math.abs(vs[vs.length - 1] - 153)).toBeLessThanOrEqual(1)
        }
    })

    test("Soften widens each border; Smooth makes fewer, broader planes out of a grainy value", () => {
        const ramp = grey((x) => x / (W - 1))
        const planeValues = new Set(reds(paintPlanesCPU(ramp, W, H, P({ smooth: 0, soften: 0 }), false)))
        const between = (px: Uint8Array) => { let n = 0; for (let i = 0; i < px.length; i += 4) if (!planeValues.has(px[i])) n++; return n }
        expect(between(paintPlanesCPU(ramp, W, H, P({ smooth: 0, soften: 4 }), false))).toBeGreaterThan(between(paintPlanesCPU(ramp, W, H, P({ smooth: 0, soften: 0.3 }), false)) + 100)
        // Grain over a ramp: the hard cut flickers along each row; smoothed, it steps cleanly.
        const grainy = grey((x, y) => x / (W - 1) + (((x * 7919 + y * 104729) % 13) / 13 - 0.5) * 0.12)
        const flips = (px: Uint8Array) => { let n = 0; for (let y = 0; y < H; y++) for (let x = 1; x < W; x++) if (px[(y * W + x) * 4] !== px[(y * W + x - 1) * 4]) n++; return n }
        expect(flips(paintPlanesCPU(grainy, W, H, P({ smooth: 0, soften: 0 }), false))).toBeGreaterThan(flips(paintPlanesCPU(grainy, W, H, P({ smooth: 4, soften: 0 }), false)) * 1.5)
    })

    test("Wrap reads round the edge: a rolled value gives the rolled planes", () => {
        const src = bumps()
        const p = P({ edges: "wrap", smooth: 2 })
        expect(differs(paintPlanesCPU(roll(src, W / 2), W, H, p, true), roll(paintPlanesCPU(src, W, H, p, true), W / 2))).toBe(0)
    })

    test("keeps the value's alpha, premultiplied: a clear pixel stays clear", () => {
        const src = bumps()
        for (let x = 0; x < W; x++) src.fill(0, (10 * W + x) * 4, (10 * W + x) * 4 + 4)
        const out = paintPlanesCPU(src, W, H, P(), false)
        expect([...out.subarray((10 * W + 5) * 4, (10 * W + 5) * 4 + 4)].join(",")).toBe("0,0,0,0")
        expect(out[(20 * W + 5) * 4 + 3]).toBe(255)
    })

    test("each control changes the pixels", () => {
        const src = bumps()
        const base = paintPlanesCPU(src, W, H, P(), false)
        expect(differs(base, paintPlanesCPU(src, W, H, P({ levels: 3 }), false))).toBeGreaterThan(200)
        expect(differs(base, paintPlanesCPU(src, W, H, P({ smooth: 8 }), false))).toBeGreaterThan(200)
        expect(differs(base, paintPlanesCPU(src, W, H, P({ soften: 4 }), false))).toBeGreaterThan(200)
        expect(differs(base, paintPlanesCPU(src, W, H, P(), true))).toBeGreaterThan(20)
    })
})

describe("Paint Mottle", () => {
    const P = (p: Partial<PaintMottleParams> = {}): PaintMottleParams => ({ ...paintMottleNode.getDefaultParams!(), ...p })

    test("is registered under its name", () => {
        expect(getNodeRegistry().get("paintMottle")?.displayName).toBe("Paint Mottle")
    })

    test("Amount 0 and Smear 0 leave the picture; more Amount departs further", () => {
        const src = bumps()
        const meanDiff = (out: Uint8Array) => { let s = 0; for (let i = 0; i < out.length; i += 4) s += Math.abs(out[i] - src[i]); return s / (W * H) }
        const none = paintMottleCPU(src, W, H, P({ amount: 0, smear: 0 }), false)
        let worst = 0
        for (let i = 0; i < src.length; i++) worst = Math.max(worst, Math.abs(none[i] - src[i]))
        expect(worst).toBeLessThanOrEqual(1)
        const some = meanDiff(paintMottleCPU(src, W, H, P({ amount: 0.3, smear: 0 }), false))
        const more = meanDiff(paintMottleCPU(src, W, H, P({ amount: 0.8, smear: 0 }), false))
        expect(some).toBeGreaterThan(2)
        expect(more).toBeGreaterThan(some * 2)
    })

    test("on mid grey the dabs are flat tones: few values cover most of the picture", () => {
        const out = paintMottleCPU(grey(() => 0.5), W, H, P({ amount: 1, smear: 0, levels: 3, fineScale: 3 }), false)
        const counts = new Map<number, number>()
        for (let i = 0; i < out.length; i += 4) counts.set(out[i], (counts.get(out[i]) ?? 0) + 1)
        const top = [...counts.values()].sort((a, b) => b - a).slice(0, 6).reduce((a, b) => a + b, 0)
        expect(top / (W * H)).toBeGreaterThan(0.5)
    })

    test("Smear drags the picture: a fine stripe loses contrast", () => {
        const stripes = grey((x) => (x % 4 < 2 ? 0.2 : 0.8))
        const contrast = (px: Uint8Array) => { let s = 0; for (let i = 4; i < px.length; i += 4) s += Math.abs(px[i] - px[i - 4]); return s }
        const sharp = contrast(paintMottleCPU(stripes, W, H, P({ amount: 0, smear: 0 }), false))
        const smeared = contrast(paintMottleCPU(stripes, W, H, P({ amount: 0, smear: 8 }), false))
        expect(smeared).toBeLessThan(sharp * 0.8)
    })

    test("wrapped, the dabs and the smear join round the edge", () => {
        const out = paintMottleCPU(grey(() => 0.5), W, H, P({ amount: 1, smear: 3 }), true)
        const { seam, inside } = seamAndInside(out)
        expect(seam).toBeLessThanOrEqual(inside * 2 + 1)
    })

    test("keeps the picture's alpha: a clear pixel stays clear", () => {
        const src = bumps()
        for (let x = 0; x < W; x++) src.fill(0, (10 * W + x) * 4, (10 * W + x) * 4 + 4)
        const out = paintMottleCPU(src, W, H, P(), false)
        expect([...out.subarray((10 * W + 5) * 4, (10 * W + 5) * 4 + 4)].join(",")).toBe("0,0,0,0")
        expect(out[(20 * W + 5) * 4 + 3]).toBe(255)
    })

    test("each control changes the pixels", () => {
        const src = bumps()
        const base = paintMottleCPU(src, W, H, P(), false)
        for (const p of [{ amount: 0.6 }, { scale: 3 }, { fineScale: 40 }, { levels: 10 }, { smear: 10 }, { seed: 9 }]) {
            expect(differs(base, paintMottleCPU(src, W, H, P(p), false))).toBeGreaterThan(200)
        }
    })
})

describe("Hue Patches", () => {
    const P = (p: Partial<HuePatchesParams> = {}): HuePatchesParams => ({ ...huePatchesNode.getDefaultParams!(), ...p })
    const lum = (px: Uint8Array, i: number) => 0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2]

    test("is registered under its name, in Adjustments", () => {
        const def = getNodeRegistry().get("huePatches")
        expect(def?.displayName).toBe("Hue Patches")
        expect(def?.family).toBe("adjustments")
    })

    test("lays in both tints, and the value stays", () => {
        const src = bumps()
        const out = huePatchesCPU(src, W, H, P({ tintA: "#8060c0", tintB: "#40a0a0", amount: 1 }))
        let violet = 0, teal = 0, worst = 0
        for (let i = 0; i < out.length; i += 4) {
            if (out[i + 2] > out[i + 1] + 8 && out[i] > out[i + 1] + 4) violet++
            if (out[i + 1] > out[i] + 8 && out[i + 2] > out[i] + 8) teal++
            worst = Math.max(worst, Math.abs(lum(out, i) - lum(src, i)))
        }
        expect(violet).toBeGreaterThan(100)
        expect(teal).toBeGreaterThan(100)
        expect(worst).toBeLessThanOrEqual(2)
    })

    test("Amount 0 leaves the picture", () => {
        const src = bumps()
        const out = huePatchesCPU(src, W, H, P({ amount: 0 }))
        let worst = 0
        for (let i = 0; i < src.length; i++) worst = Math.max(worst, Math.abs(out[i] - src[i]))
        expect(worst).toBeLessThanOrEqual(1)
    })

    test("the patches join round the edge, and a tiling input stays tiling", async () => {
        const out = huePatchesCPU(grey(() => 0.5), W, H, P({ amount: 1 }))
        // Blue tells the two tints apart on a flat grey.
        const blue = new Uint8Array(out.length)
        for (let i = 0; i < out.length; i += 4) blue[i] = out[i + 2]
        const { seam, inside } = seamAndInside(blue)
        expect(seam).toBeLessThanOrEqual(inside * 2 + 1)
        expect(getNodeRegistry().get("huePatches")?.keepsTiles).toBe(true)
    })

    test("each control changes the pixels", () => {
        const src = bumps()
        const base = huePatchesCPU(src, W, H, P())
        for (const p of [{ tintA: "#c04040" }, { tintB: "#c0c040" }, { amount: 0.8 }, { scale: 9 }, { seed: 9 }]) {
            expect(differs(base, huePatchesCPU(src, W, H, P(p)))).toBeGreaterThan(200)
        }
    })
})

describeIf(isGPUAvailable(), "the painted-texture nodes: the GPU", () => {
    test("Paint Planes draws what its CPU twin draws, and tiles only when it wraps", async () => {
        for (const p of [{}, { levels: 3, smooth: 0, soften: 2 }, { edges: "wrap", smooth: 3 }] as Partial<PaintPlanesParams>[]) {
            // The blur is 32-bit floats on both sides, so a narrow border no
            // longer amplifies a stored rounding step (Win parity, 3 Dec 2026).
            const r = await gpuVsCpu(paintPlanesNode as unknown as AnyNode, bumps(), p)
            expect(r.off).toBeLessThan(0.001)
            expect(r.worst).toBeLessThanOrEqual(2)
            expect(r.tiles).toEqual([p.edges === "wrap", p.edges === "wrap"])
        }
    })

    test("Paint Planes keeps an 8-bit input 8-bit: the float blur stays inside", async () => {
        const gpu = createGPUContext()!
        const src = magerie.gpu!.createTextureFromRGBA(bumps(), W, H)
        const input = { type: "image", handle: { id: "src", isGPU: true, textureId: src, width: W, height: H } } as NodeOutput
        const ctx = createMockContext({ nodeId: "paint", gpu, getInput: (id: string) => id === "in-image" ? input : null })
        const [r] = await paintPlanesNode.execute(paintPlanesNode.getDefaultParams!() as never, ctx)
        const h = r.output.type === "image" ? r.output.handle : undefined
        expect(h?.isGPU).toBe(true)
        const out = h && h.isGPU ? h.textureId : ""
        expect(magerie.gpu!.getTextureFormat(out)).toBe(ShaderOutputFormat.RGBA8)
        gpu.releaseTexture(out)
        magerie.gpu!.releaseTexture(src)
    })

    test("Paint Mottle draws what its CPU twin draws, and tiles only when it wraps", async () => {
        for (const p of [{}, { amount: 0.8, smear: 0, levels: 3 }, { edges: "wrap", smear: 6, seed: 5 }] as Partial<PaintMottleParams>[]) {
            const r = await gpuVsCpu(paintMottleNode as unknown as AnyNode, bumps(), p)
            expect(r.off).toBeLessThan(0.001)
            expect(r.worst).toBeLessThanOrEqual(4)
            expect(r.tiles).toEqual([p.edges === "wrap", p.edges === "wrap"])
        }
    })

    test("Hue Patches draws what its CPU twin draws", async () => {
        for (const p of [{}, { amount: 1, scale: 9, seed: 3, tintA: "#c04040", tintB: "#40c0c0" }] as Partial<HuePatchesParams>[]) {
            const r = await gpuVsCpu(huePatchesNode as unknown as AnyNode, bumps(), p)
            expect(r.off).toBeLessThan(0.001)
            expect(r.worst).toBeLessThanOrEqual(2)
        }
    })
})
