// Make It Tile: any picture made seamless. Pinned here: the output joins
// round the wrap as smoothly as the picture joins inside itself, the middle
// is left as it was, it says it tiles, the GPU draws what the CPU twin draws,
// and each control changes the pixels.

import { describe, describeIf, test, expect, readTexture } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { NodeOutput } from "../src/pipeline"
import type { MakeItTileParams } from "../src/node-types"
import { getNodeRegistry } from "../src/nodes"
import { makeItTileNode } from "../src/nodes/filters/makeItTile"
import { makeItTileCPU, tileMask } from "../src/nodes/filters/makeItTile/core"
import { createCPUImageHandle } from "../src/nodes/imageHandles"

const W = 96, H = 64

/** A picture that does not tile: a ramp across, another down, and a hashed
 *  speckle, so a seam shows as a jump and the copy differs from the original. */
function picture(): Uint8Array {
    const px = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            const speck = ((x * 73856093) ^ (y * 19349663)) >>> 0
            px[i] = Math.round(255 * x / (W - 1))
            px[i + 1] = Math.round(255 * y / (H - 1))
            px[i + 2] = 96 + (speck % 64)
            px[i + 3] = 255
        }
    }
    return px
}

const defaults = (): MakeItTileParams => makeItTileNode.getDefaultParams!()

/** Mean step between neighbouring columns (or rows) i and j, over RGB. */
function step(px: Uint8Array, w: number, h: number, axis: "x" | "y", i: number, j: number): number {
    let sum = 0
    const n = axis === "x" ? h : w
    for (let k = 0; k < n; k++) {
        const a = axis === "x" ? (k * w + i) * 4 : (i * w + k) * 4
        const b = axis === "x" ? (k * w + j) * 4 : (j * w + k) * 4
        for (let c = 0; c < 3; c++) sum += Math.abs(px[a + c] - px[b + c])
    }
    return sum / (n * 3)
}

async function runNode(p: Partial<MakeItTileParams>, gpu: boolean): Promise<{ bytes: Uint8Array; tiles: boolean }> {
    const src = picture()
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
        const ctx = createMockContext({ nodeId: "mit", gpu: g, getInput: (id: string) => id === "in-image" ? input : null })
        const [out] = await makeItTileNode.execute({ ...defaults(), ...p }, ctx)
        if (out.output.type !== "image") throw new Error(`Make It Tile gave ${out.output.type}: ${JSON.stringify(out.output)}`)
        const h = out.output.handle
        const bytes = h.isGPU ? new Uint8Array(readTexture(h.textureId).data) : new Uint8Array(h.data)
        if (h.isGPU) g!.releaseTexture(h.textureId)
        return { bytes, tiles: h.tiles === true }
    } finally {
        if (texture) magerie.gpu!.releaseTexture(texture)
    }
}

describe("Make It Tile: the mix", () => {
    test("is registered under its name", () => {
        expect(getNodeRegistry().get("makeItTile")?.displayName).toBe("Make It Tile")
    })

    test("the mask is 0 in the middle and 1 at the edge, for every setting", () => {
        for (const band of [0.1, 0.4, 0.9]) {
            for (const soft of [0, 0.5, 1]) {
                for (const rag of [0, 1]) {
                    for (const along of [0, 0.37, 0.99]) {
                        expect(tileMask(0, along, band, soft, rag, 3, 2 / 64)).toBe(0)
                        expect(tileMask(1 - 1 / 64, along, band, soft, rag, 3, 2 / 64)).toBe(1)
                    }
                }
            }
        }
    })

    test("the wrap joins as smoothly as the picture does inside, and the middle is untouched", () => {
        const src = picture()
        const out = makeItTileCPU(src, W, H, defaults())
        // Before: the wrap is the picture's biggest jump (the whole ramp).
        expect(step(src, W, H, "x", W - 1, 0)).toBeGreaterThan(60)
        expect(step(src, W, H, "y", H - 1, 0)).toBeGreaterThan(60)
        // After: no bigger than a step inside the picture.
        const inside = Math.max(step(src, W, H, "x", 10, 11), step(src, W, H, "y", 10, 11))
        expect(step(out, W, H, "x", W - 1, 0)).toBeLessThanOrEqual(inside + 2)
        expect(step(out, W, H, "y", H - 1, 0)).toBeLessThanOrEqual(inside + 2)
        // The middle: exactly the picture.
        for (const [x, y] of [[W / 2, H / 2], [W / 2 - 4, H / 2 + 3]]) {
            const i = (y * W + x) * 4
            expect([...out.subarray(i, i + 4)].join(",")).toBe([...src.subarray(i, i + 4)].join(","))
        }
    })

    test("each control changes the pixels", () => {
        const src = picture()
        const base = makeItTileCPU(src, W, H, defaults())
        const differs = (p: Partial<MakeItTileParams>) => {
            const out = makeItTileCPU(src, W, H, { ...defaults(), ...p })
            let n = 0
            for (let i = 0; i < out.length; i++) if (out[i] !== base[i]) n++
            return n
        }
        expect(differs({ width: 0.7 })).toBeGreaterThan(100)
        expect(differs({ softnessX: 0 })).toBeGreaterThan(100)
        expect(differs({ softnessY: 0 })).toBeGreaterThan(100)
        expect(differs({ raggedness: 0 })).toBeGreaterThan(100)
        expect(differs({ seed: 7 })).toBeGreaterThan(100)
    })

    test("Raggedness 0 blends along straight lines: every row's left and right blend alike", () => {
        const src = picture()
        const out = makeItTileCPU(src, W, H, { ...defaults(), raggedness: 0, softnessY: 1 })
        // With straight lines the x mask is the same on every row, so a
        // column's change from the source is the same share on every row
        // whose y blend is 0 (the middle rows).
        const share = (x: number, y: number) => {
            const i = (y * W + x) * 4, j = (y * W + (x + W / 2) % W) * 4
            return src[j] === src[i] ? NaN : (out[i] - src[i]) / (src[j] - src[i])
        }
        const x = 6
        const a = share(x, H / 2), b = share(x, H / 2 + 2)
        expect(Math.abs(a - b)).toBeLessThan(0.02)
    })
})

describeIf(isGPUAvailable(), "Make It Tile: the GPU", () => {
    test("draws what the CPU twin draws, within one level, and says it tiles", async () => {
        for (const p of [{}, { softnessX: 0, softnessY: 0.2, raggedness: 1, seed: 42 }, { width: 0.9, softnessX: 1 }]) {
            const g = await runNode(p, true)
            const c = await runNode(p, false)
            let worst = 0
            for (let i = 0; i < g.bytes.length; i++) worst = Math.max(worst, Math.abs(g.bytes[i] - c.bytes[i]))
            expect(worst).toBeLessThanOrEqual(1)
            expect(g.tiles).toBe(true)
            expect(c.tiles).toBe(true)
        }
    })
})
