// Tile Grid: one general brick and tile generator. Pinned here:
//   - the layout: running bond by default, Row Offset 0 stacks, the joint and
//     the face where they belong;
//   - seamless by construction, with every jitter on: a piece cut by the
//     right edge carries on at the left with the same Random, and the UV
//     carries on with it;
//   - one Random per piece, UV across each face;
//   - the GPU kernel against its JS twin (core.ts), each output;
//   - Bit Depth 32-bit float writes float;
//   - the node: three outputs, each marked as tiling.

import { describe, test, expect, describeIf, readTexture } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { getNodeRegistry, tileGridPixel, type TileGridOutput } from "../src/nodes"
import type { TileGridParams } from "../src/node-types"
import { createMockContext } from "./test-helpers"

type Gpu = NonNullable<ReturnType<typeof createGPUContext>>

/** Every jitter on, an odd stagger: the hardest case for the wrap. */
const ROUGH: Partial<TileGridParams> = {
    columns: 5, rows: 7, rowOffset: 0.37, offsetJitter: 0.8, lengthJitter: 0.9,
    sizeJitter: 0.6, jointWidth: 0.08, bevel: 0.12, round: 0.5, heightJitter: 0.5, seed: 1234,
}

function px(p: Partial<TileGridParams>, out: TileGridOutput, w: number, h: number, x: number, y: number): number[] {
    return tileGridPixel(p, out, w, h, x, y).map(v => Math.round(v * 255))
}

function defaults(): TileGridParams {
    return getNodeRegistry().get("tileGrid")!.getDefaultParams() as TileGridParams
}

describe("tile grid - layout and seams (the JS twin)", () => {
    test("the node is registered with Height, Random and UV", () => {
        const def = getNodeRegistry().get("tileGrid")
        expect(def?.displayName).toBe("Tile Grid")
        expect(def!.ports.outputs.map(o => [o.id, o.name])).toEqual([
            ["out-image", "Height"], ["out-random", "Random"], ["out-uv", "UV"],
        ])
        // No image in: the only inputs are the wired-param ports every generator gets.
        expect(def!.ports.inputs.filter(p => p.type === "image").length).toBe(0)
    })

    test("defaults are running bond: row 1's joints sit over the middle of row 0's bricks", () => {
        // 256 square, 4 x 8: bricks 64 x 32.
        const p = defaults()
        const hAt = (x: number, y: number) => px(p, "height", 256, 256, x, y)[0]
        // A joint is 6% of 32 px, under 2 px on pixel centres, so it reads a
        // few levels above 0 (anti-aliased), not exactly 0.
        const joint = (v: number) => v <= 12
        // Row 0 (y 16): a joint at x 0 and x 64, a face at x 32.
        expect([joint(hAt(0, 16)), joint(hAt(64, 16)), hAt(32, 16)]).toEqual([true, true, 255])
        // Row 1 (y 48): shifted half a brick, so the face is at x 0 and x 64.
        expect([hAt(0, 48), hAt(64, 48), joint(hAt(32, 48))]).toEqual([255, 255, true])
        // Between the rows (y 32) is a joint everywhere.
        expect(joint(hAt(10, 32))).toBe(true)
        // Row Offset 0 stacks them.
        expect(joint(px({ ...p, rowOffset: 0 }, "height", 256, 256, 0, 48)[0])).toBe(true)
    })

    test("seamless with every jitter on: the image repeats across the right edge, cutting through pieces", () => {
        const W = 200, H = 140
        let sameAcross = 0
        for (let y = 0; y < H; y++) {
            const right = px(ROUGH, "random", W, H, W - 1, y)[0]
            const left = px(ROUGH, "random", W, H, 0, y)[0]
            const jointBoth = px(ROUGH, "height", W, H, W - 1, y)[0] <= 24 && px(ROUGH, "height", W, H, 0, y)[0] <= 24
            // Either one piece spans the edge (same Random) or a joint does.
            expect(right === left || jointBoth).toBe(true)
            if (right === left && !jointBoth) sameAcross++
            // Periodic: the pixels just past the right edge are the first
            // ones, on every output, so the wrap is the next column over.
            for (let k = 0; k < 3; k++) {
                for (const out of ["height", "random", "uv"] as const) {
                    const past = px(ROUGH, out, W, H, W + k, y), first = px(ROUGH, out, W, H, k, y)
                    expect({ y, k, out, d: Math.max(...past.map((v, i) => Math.abs(v - first[i]))) <= 1 }).toEqual({ y, k, out, d: true })
                }
            }
        }
        // Liveness: the edge does cut through pieces, on most rows.
        expect(sameAcross).toBeGreaterThan(H / 2)
        // Top and bottom: every row ends in its own joint (a few levels of
        // anti-aliasing), so the vertical wrap meets joint to joint.
        for (let x = 0; x < W; x += 7) {
            expect(px(ROUGH, "height", W, H, x, 0)[0]).toBeLessThanOrEqual(24)
            expect(px(ROUGH, "height", W, H, x, H - 1)[0]).toBeLessThanOrEqual(24)
        }
    })

    test("one Random per piece; UV runs 0 to 1 across each face", () => {
        const p = { ...defaults(), rowOffset: 0 }
        // The brick at column 1, row 2 spans x 64..128, y 64..96.
        const inBrick = new Set<number>()
        for (let y = 66; y < 94; y += 3) for (let x = 66; x < 126; x += 5) inBrick.add(px(p, "random", 256, 256, x, y)[0])
        expect(inBrick.size).toBe(1)
        const values = new Set<number>()
        for (let r = 0; r < 8; r++) for (let c = 0; c < 4; c++) values.add(px(p, "random", 256, 256, c * 64 + 32, r * 32 + 16)[0])
        expect(values.size).toBeGreaterThan(20)
        // UV: red rises left to right, green top to bottom, centred mid-face.
        const left = px(p, "uv", 256, 256, 70, 80), mid = px(p, "uv", 256, 256, 96, 80), right = px(p, "uv", 256, 256, 122, 80)
        expect(left[0]).toBeLessThan(40)
        expect(Math.abs(mid[0] - 128)).toBeLessThanOrEqual(4)
        expect(right[0]).toBeGreaterThan(215)
        expect(px(p, "uv", 256, 256, 96, 67)[1]).toBeLessThan(40)
        expect(px(p, "uv", 256, 256, 96, 93)[1]).toBeGreaterThan(215)
    })

    test("Joint 0 and Bevel 0 fill every cell; Height Jitter sinks some faces", () => {
        const flat = { ...defaults(), jointWidth: 0, bevel: 0 }
        for (let y = 0; y < 64; y += 5) for (let x = 0; x < 64; x += 5) expect(px(flat, "height", 64, 64, x, y)[0]).toBe(255)
        const sunk = { ...defaults(), heightJitter: 0.6, rowOffset: 0 }
        const faces = new Set<number>()
        for (let r = 0; r < 8; r++) for (let c = 0; c < 4; c++) faces.add(px(sunk, "height", 256, 256, c * 64 + 32, r * 32 + 16)[0])
        expect(faces.size).toBeGreaterThan(10)
        expect(Math.min(...faces)).toBeGreaterThanOrEqual(Math.floor(255 * 0.4))
    })
})

// Both platforms held to one oracle, the JS twin. @js-twin generators/tileGrid/core
describeIf(isGPUAvailable(), "tile grid - the GPU kernel matches its JS twin", () => {
    async function render(p: Partial<TileGridParams>, w: number, h: number) {
        const def = getNodeRegistry().get("tileGrid")!
        const gpu = createGPUContext() as Gpu
        const ctx = createMockContext({ gpu, outputSize: { width: w, height: h } })
        const outs = await def.execute({ ...def.getDefaultParams(), ...p, width: w, height: h } as never, ctx)
        return { gpu, outs }
    }

    for (const [name, p] of [["defaults", {}], ["every jitter on", ROUGH]] as const) {
        test(`${name}: each output within the +-1 tier of the twin`, async () => {
            const W = 160, H = 120
            const { gpu, outs } = await render(p, W, H)
            for (const [portId, out] of [["out-image", "height"], ["out-random", "random"], ["out-uv", "uv"]] as const) {
                const o = outs.find(x => x.portId === portId)!.output
                if (o.type !== "image" || !o.handle.isGPU) throw new Error(`${portId}: no GPU image`)
                expect(o.handle.tiles).toBe(true)
                const tex = readTexture(o.handle.textureId)
                let off = 0
                for (let y = 0; y < H; y++) {
                    for (let x = 0; x < W; x++) {
                        const want = px({ ...defaults(), ...p }, out, W, H, x, y)
                        const got = tex.at(x, y)
                        const d = Math.max(Math.abs(got.r - want[0]), Math.abs(got.g - want[1]), Math.abs(got.b - want[2]), Math.abs(got.a - want[3]))
                        if (d > 1) off++
                    }
                }
                // A pixel right on a piece's boundary may land in the next
                // piece in float32; that is all that may differ.
                expect({ portId, offShare: off / (W * H) < 0.005 }).toEqual({ portId, offShare: true })
                gpu.releaseTexture(o.handle.textureId)
            }
        })
    }

    test("Bit Depth 32-bit float writes float: the bevel holds values between 8-bit steps", async () => {
        const W = 128, H = 128
        const { gpu, outs } = await render({ bitDepth: "32", bevel: 0.4 }, W, H)
        const o = outs[0].output
        if (o.type !== "image" || !o.handle.isGPU) throw new Error("no GPU image")
        const f = magerie.gpu!.readbackTextureFloat(o.handle.textureId)!
        let between = 0
        for (let i = 0; i < f.data.length; i += 4) {
            const v = f.data[i] * 255
            if (Math.abs(v - Math.round(v)) > 0.05) between++
        }
        expect(between).toBeGreaterThan(100)
        // 8-bit, the same ramp sits on whole steps.
        const eight = await render({ bitDepth: "8", bevel: 0.4 }, W, H)
        const e = eight.outs[0].output
        if (e.type !== "image" || !e.handle.isGPU) throw new Error("no GPU image")
        const f8 = magerie.gpu!.readbackTextureFloat(e.handle.textureId)!
        let between8 = 0
        for (let i = 0; i < f8.data.length; i += 4) {
            const v = f8.data[i] * 255
            if (Math.abs(v - Math.round(v)) > 0.05) between8++
        }
        expect(between8).toBe(0)
        for (const x of [...outs, ...eight.outs]) if (x.output.type === "image" && x.output.handle.isGPU) gpu.releaseTexture(x.output.handle.textureId)
    })
})
