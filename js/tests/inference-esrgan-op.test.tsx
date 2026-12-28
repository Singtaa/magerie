// On-device upscale op tests (mock model).
//
// Drives upscaleImageESRGAN with a fake CoreML model that does an exact nearest
// upscale, so tiling + pre/post + stitch are verified deterministically (no real
// model). Real ESRGAN quality is verified by the runnable demo + the spike.

import { describe, describeIf, test, expect, beforeEach, stubNative } from "./framework"
import { upscaleImageESRGAN } from "../src/inference"

declare const magerie: { inference?: Record<string, unknown> } | undefined

const HAS_MAGERIE = typeof magerie !== "undefined"
const TILE = 4
const SCALE = 2

// Fake model: describe reports a TILE-square input at SCALE; predict returns an
// exact nearest-neighbor SCALE upscale of the NCHW input.
function installFakeModel(): void {
    stubNative(magerie as Record<string, unknown>, "inference", {
        isAvailable: () => true,
        describe: (_id: number) => ({
            ok: true,
            inputs: [{ name: "input", shape: [1, 3, TILE, TILE] }],
            outputs: [{ name: "output", shape: [1, 3, TILE * SCALE, TILE * SCALE] }],
        }),
        predict: (
            _id: number,
            inputs: Array<{ name: string; shape: number[]; data: Float32Array }>,
            cb: (r: { ok: boolean; outputs: Array<{ name: string; shape: number[]; data: ArrayBuffer }> }) => void,
        ) => {
            const inp = inputs[0]
            const C = inp.shape[1]
            const T = inp.shape[3]
            const TS = T * SCALE
            const out = new Float32Array(C * TS * TS)
            for (let c = 0; c < C; c++) {
                for (let Y = 0; Y < TS; Y++) {
                    for (let X = 0; X < TS; X++) {
                        const r = Math.floor(Y / SCALE)
                        const col = Math.floor(X / SCALE)
                        out[c * TS * TS + Y * TS + X] = inp.data[c * T * T + r * T + col]
                    }
                }
            }
            cb({ ok: true, outputs: [{ name: "output", shape: [1, C, TS, TS], data: out.buffer.slice(0) }] })
        },
    })
}

describeIf(HAS_MAGERIE, "inference/esrgan upscale op", () => {
    beforeEach(() => {
        installFakeModel()
    })

    function makeImage(w: number, h: number): { data: Uint8Array; width: number; height: number } {
        const data = new Uint8Array(w * h * 4)
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const i = (y * w + x) * 4
                data[i] = x * 10 // R encodes x
                data[i + 1] = y * 10 // G encodes y
                data[i + 2] = x + y // B encodes x+y
                data[i + 3] = 255
            }
        }
        return { data, width: w, height: h }
    }

    test("upscales dimensions by the model scale (multi-tile)", async () => {
        // 8x4 with TILE=4 -> 2x1 tiles -> 16x8 out.
        const src = makeImage(8, 4)
        const out = await upscaleImageESRGAN(1, src)
        expect(out.width).toBe(16)
        expect(out.height).toBe(8)
        expect(out.data.length).toBe(16 * 8 * 4)
    })

    test("pixels map by nearest across the tile boundary, alpha opaque", async () => {
        const src = makeImage(8, 4)
        const out = await upscaleImageESRGAN(1, src)
        const px = (X: number, Y: number) => {
            const i = (Y * out.width + X) * 4
            return { r: out.data[i], g: out.data[i + 1], b: out.data[i + 2], a: out.data[i + 3] }
        }
        // out (X,Y) should equal src(floor(X/2), floor(Y/2))
        expect(px(0, 0)).toEqual({ r: 0, g: 0, b: 0, a: 255 })
        expect(px(2, 0)).toEqual({ r: 10, g: 0, b: 1, a: 255 }) // src(1,0)
        // X=10 lands in the SECOND tile (tile covers src x4..7); src(5,3)
        expect(px(10, 6)).toEqual({ r: 50, g: 30, b: 8, a: 255 })
        // bottom-right corner -> src(7,3)
        expect(px(15, 7)).toEqual({ r: 70, g: 30, b: 10, a: 255 })
    })

    test("handles non-tile-multiple sizes via edge-clamped tiling", async () => {
        // 5x3 -> ceil(5/4)=2, ceil(3/4)=1 tiles -> 10x6 out, no crash, opaque.
        const src = makeImage(5, 3)
        const out = await upscaleImageESRGAN(1, src)
        expect(out.width).toBe(10)
        expect(out.height).toBe(6)
        // a pixel in the clamped region still maps to a real source pixel
        const i = (5 * out.width + 9) * 4 // (X=9,Y=5) -> src(4,2)
        expect(out.data[i]).toBe(40)
        expect(out.data[i + 3]).toBe(255)
    })
})
