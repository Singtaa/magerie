// Light From Height: a height map lit from one direction. Pinned here: a flat
// height lights to the plain Lambert of the elevation, a slope is brighter
// facing the light than turned away (on both axes, so the angle counts as
// the README says), Wrap reads round the edge so a rolled height gives the
// rolled light, alpha is kept, each control changes the pixels, and the GPU
// draws what the CPU twin draws.

import { describe, describeIf, test, expect, readTexture } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { NodeOutput } from "../src/pipeline"
import type { LightFromHeightParams } from "../src/node-types"
import { getNodeRegistry } from "../src/nodes"
import { lightFromHeightNode } from "../src/nodes/filters/lightFromHeight"
import { lightFromHeightCPU } from "../src/nodes/filters/lightFromHeight/core"
import { createCPUImageHandle } from "../src/nodes/imageHandles"

const W = 64, H = 48

const defaults = (): LightFromHeightParams => lightFromHeightNode.getDefaultParams!()

/** A grey height from a function of (x, y) in 0..1, opaque. */
function height(f: (x: number, y: number) => number, w = W, h = H): Uint8Array {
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

/** A soft bumpy height that tiles: whole sine periods across both axes. */
const bumps = () => height((x, y) => 0.5 + 0.25 * Math.sin(2 * Math.PI * x / W * 2) * Math.cos(2 * Math.PI * y / H * 3))

/** Mean red over the inside (away from the clamped border). */
function insideMean(px: Uint8Array, w = W, h = H): number {
    let sum = 0, n = 0
    for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) { sum += px[(y * w + x) * 4]; n++ }
    return sum / n
}

async function runNode(src: Uint8Array, p: Partial<LightFromHeightParams>, gpu: boolean): Promise<{ bytes: Uint8Array; tiles: boolean }> {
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
        const ctx = createMockContext({ nodeId: "lfh", gpu: g, getInput: (id: string) => id === "in-image" ? input : null })
        const [out] = await lightFromHeightNode.execute({ ...defaults(), ...p }, ctx)
        if (out.output.type !== "image") throw new Error(`Light From Height gave ${out.output.type}: ${JSON.stringify(out.output)}`)
        const h = out.output.handle
        const bytes = h.isGPU ? new Uint8Array(readTexture(h.textureId).data) : new Uint8Array(h.data)
        if (h.isGPU) g!.releaseTexture(h.textureId)
        return { bytes, tiles: h.tiles === true }
    } finally {
        if (texture) magerie.gpu!.releaseTexture(texture)
    }
}

describe("Light From Height: the shading", () => {
    test("is registered under its name, in Height & Normal", () => {
        const def = getNodeRegistry().get("lightFromHeight")
        expect(def?.displayName).toBe("Light From Height")
        expect(def?.family).toBe("heightNormal")
    })

    test("a flat height lights to ambient + (1 - ambient) x sin(elevation) everywhere", () => {
        const flat = height(() => 0.5)
        for (const [elevation, ambient] of [[35, 0.3], [90, 0], [10, 0.5]]) {
            const out = lightFromHeightCPU(flat, W, H, { ...defaults(), elevation, ambient }, false)
            const want = Math.round((ambient + (1 - ambient) * Math.sin(elevation * Math.PI / 180)) * 255)
            for (const i of [0, (H / 2 * W + W / 2) * 4, (W * H - 1) * 4]) expect(Math.abs(out[i] - want)).toBeLessThanOrEqual(1)
        }
    })

    test("a slope is lit facing the light and shaded turned away, across and down", () => {
        // Rising to the right: its face looks left.
        const across = height((x) => x / (W - 1))
        const fromLeft = insideMean(lightFromHeightCPU(across, W, H, { ...defaults(), angle: 180 }, false))
        const fromRight = insideMean(lightFromHeightCPU(across, W, H, { ...defaults(), angle: 0 }, false))
        expect(fromLeft).toBeGreaterThan(fromRight + 20)
        // Rising downward: its face looks up the picture.
        const down = height((_x, y) => y / (H - 1))
        const fromTop = insideMean(lightFromHeightCPU(down, W, H, { ...defaults(), angle: 270 }, false))
        const fromBelow = insideMean(lightFromHeightCPU(down, W, H, { ...defaults(), angle: 90 }, false))
        expect(fromTop).toBeGreaterThan(fromBelow + 20)
    })

    test("Wrap reads round the edge: a rolled height gives the rolled light; Clamp does not", () => {
        const src = bumps()
        const roll = (px: Uint8Array, dx: number) => {
            const out = new Uint8Array(px.length)
            for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out.set(px.subarray((y * W + x) * 4, (y * W + x) * 4 + 4), (y * W + (x + dx) % W) * 4)
            return out
        }
        const p = { ...defaults(), strength: 40 }
        const wrapped = lightFromHeightCPU(roll(src, W / 2), W, H, p, true)
        expect([...wrapped].join(",")).toBe([...roll(lightFromHeightCPU(src, W, H, p, true), W / 2)].join(","))
        const clamped = lightFromHeightCPU(roll(src, W / 2), W, H, p, false)
        expect([...clamped].join(",")).not.toBe([...roll(lightFromHeightCPU(src, W, H, p, false), W / 2)].join(","))
    })

    test("keeps the height's alpha, premultiplied: a clear pixel stays clear", () => {
        const src = bumps()
        for (let x = 0; x < W; x++) src[(10 * W + x) * 4 + 3] = 0
        const out = lightFromHeightCPU(src, W, H, defaults(), false)
        expect([...out.subarray((10 * W + 5) * 4, (10 * W + 5) * 4 + 4)].join(",")).toBe("0,0,0,0")
        expect(out[(20 * W + 5) * 4 + 3]).toBe(255)
    })

    test("each control changes the pixels", () => {
        const src = bumps()
        const base = lightFromHeightCPU(src, W, H, defaults(), false)
        const differs = (p: Partial<LightFromHeightParams>, wrap = false) => {
            const out = lightFromHeightCPU(src, W, H, { ...defaults(), ...p }, wrap)
            let n = 0
            for (let i = 0; i < out.length; i++) if (out[i] !== base[i]) n++
            return n
        }
        expect(differs({ angle: 30 })).toBeGreaterThan(200)
        expect(differs({ elevation: 70 })).toBeGreaterThan(200)
        expect(differs({ strength: 60 })).toBeGreaterThan(200)
        expect(differs({ ambient: 0.6 })).toBeGreaterThan(200)
        expect(differs({}, true)).toBeGreaterThan(20)
    })
})

describeIf(isGPUAvailable(), "Light From Height: the GPU", () => {
    test("draws what the CPU twin draws, within one level, and tiles only when it wraps", async () => {
        const src = bumps()
        for (const p of [{}, { angle: 30, elevation: 15, strength: 60, ambient: 0 }, { edges: "wrap" as const, strength: 40 }]) {
            const g = await runNode(src, p, true)
            const c = await runNode(src, p, false)
            let worst = 0
            for (let i = 0; i < g.bytes.length; i++) worst = Math.max(worst, Math.abs(g.bytes[i] - c.bytes[i]))
            expect(worst).toBeLessThanOrEqual(1)
            expect(g.tiles).toBe(p.edges === "wrap")
            expect(c.tiles).toBe(p.edges === "wrap")
        }
    })
})
