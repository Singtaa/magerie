// On-device background-removal op tests (mock model).
//
// Drives bgRemoveBiRefNet with a fake model that returns a known left/right
// matte, so resize + sigmoid-detect + alpha compositing are verified
// deterministically. Real BiRefNet quality is verified once a CoreML model is
// available (conversion is tracked on #359).

import { describe, describeIf, test, expect, beforeEach, stubNative } from "./framework"
import { bgRemoveBiRefNet } from "../src/inference"

declare const magerie: { inference?: Record<string, unknown> } | undefined

const HAS_MAGERIE = typeof magerie !== "undefined"
const S = 8

describeIf(HAS_MAGERIE, "inference/birefnet bg-removal op", () => {
    beforeEach(() => {
        // Mask: left half = foreground (1), right half = background (0).
        stubNative(magerie as Record<string, unknown>, "inference", {
            isAvailable: () => true,
            describe: () => ({ ok: true, inputs: [{ name: "input_image", shape: [1, 3, S, S] }], outputs: [{ name: "output_image", shape: [1, 1, S, S] }] }),
            predict: (_id: number, _inputs: unknown, cb: (r: { ok: boolean; outputs: Array<{ name: string; shape: number[]; data: ArrayBuffer }> }) => void) => {
                const mask = new Float32Array(S * S)
                for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) mask[y * S + x] = x < S / 2 ? 1 : 0
                cb({ ok: true, outputs: [{ name: "output_image", shape: [1, 1, S, S], data: mask.buffer.slice(0) }] })
            },
        })
    })

    test("foreground RGB preserved, background premultiplied-transparent, dims kept", async () => {
        const W = 16, H = 12
        const data = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            data[i] = 200; data[i + 1] = 100; data[i + 2] = 50; data[i + 3] = 255
        }
        const out = await bgRemoveBiRefNet(1, { data, width: W, height: H })
        expect(out.width).toBe(W)
        expect(out.height).toBe(H)

        const px = (X: number, Y: number) => {
            const i = (Y * out.width + X) * 4
            return { r: out.data[i], g: out.data[i + 1], b: out.data[i + 2], a: out.data[i + 3] }
        }
        // foreground (left, alpha 1): premultiplied RGB == original
        expect(px(0, 0).r).toBe(200)
        expect(px(0, 6).a).toBeGreaterThan(200)
        // background (right, alpha 0): premultiplied -> fully transparent, RGB 0
        expect(px(15, 6).a).toBeLessThan(40)
        expect(px(15, 6).r).toBeLessThan(40)
        expect(px(15, 6).g).toBeLessThan(40)
    })
})
