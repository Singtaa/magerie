// On-device content-aware fill (inpaint) op tests (mock models) - #360.
//
// inpaintImage is model-agnostic: it detects the model's input signature and
// feeds it accordingly. Covered here with two mock models that each return a
// constant white field, so mask handling, crop->resize->composite, feathered
// seam, dilation, and out-of-mask preservation are verified deterministically
// for BOTH the LaMa (2-input) and MI-GAN (1x4-channel) signatures. Real model
// quality is validated by the conversion spike (#360), not here.

import { describe, describeIf, test, expect, beforeEach, stubNative } from "./framework"
import { inpaintImage } from "../src/inference"

declare const magerie: { inference?: Record<string, unknown> } | undefined

const HAS_MAGERIE = typeof magerie !== "undefined"
const S = 8

// MI-GAN signature: one [1,4,S,S] input; output [-1,1] (+1 -> white after
// (o*0.5+0.5)*255).
function miganModel() {
    return {
        isAvailable: () => true,
        describe: () => ({
            ok: true,
            inputs: [{ name: "input", shape: [1, 4, S, S] }],
            outputs: [{ name: "output", shape: [1, 3, S, S] }],
        }),
        predict: (_id: number, inputs: Array<{ data: Float32Array }>, cb: (r: { ok: boolean; outputs: Array<{ name: string; shape: number[]; data: ArrayBuffer }> }) => void) => {
            expect(inputs.length).toBe(1)
            expect(inputs[0].data.length).toBe(4 * S * S)
            cb({ ok: true, outputs: [{ name: "output", shape: [1, 3, S, S], data: new Float32Array(3 * S * S).fill(1).buffer.slice(0) }] })
        },
    }
}

// LaMa signature: two inputs (image [1,3,S,S], mask [1,1,S,S]); output [0,1]
// (1.0 -> white after o*255).
function lamaModel() {
    return {
        isAvailable: () => true,
        describe: () => ({
            ok: true,
            inputs: [{ name: "image", shape: [1, 3, S, S] }, { name: "mask", shape: [1, 1, S, S] }],
            outputs: [{ name: "output", shape: [1, 3, S, S] }],
        }),
        predict: (_id: number, inputs: Array<{ name: string; data: Float32Array }>, cb: (r: { ok: boolean; outputs: Array<{ name: string; shape: number[]; data: ArrayBuffer }> }) => void) => {
            expect(inputs.length).toBe(2)
            const img = inputs.find(i => i.data.length === 3 * S * S)
            const msk = inputs.find(i => i.data.length === S * S)
            expect(img && msk).toBeTruthy()
            cb({ ok: true, outputs: [{ name: "output", shape: [1, 3, S, S], data: new Float32Array(3 * S * S).fill(1).buffer.slice(0) }] })
        },
    }
}

const makeImage = (W: number, H: number) => {
    const data = new Uint8Array(W * H * 4)
    for (let i = 0; i < W * H; i++) {
        data[i * 4] = 50; data[i * 4 + 1] = 100; data[i * 4 + 2] = 150; data[i * 4 + 3] = 255
    }
    return { data, width: W, height: H }
}

function runSignatureTests(label: string, model: () => Record<string, unknown>) {
    describeIf(HAS_MAGERIE, `inference/inpaint op (${label} signature)`, () => {
        beforeEach(() => {
            stubNative(magerie as Record<string, unknown>, "inference", model())
        })

        test("fills the masked region, preserves pixels outside it, keeps dims", async () => {
            // Large enough that the corner sits well outside the hole's dilation
            // (~4-24px) + feather; the op grows the hole before inpainting.
            const W = 64, H = 64
            const src = makeImage(W, H)
            const mask = new Uint8Array(W * H)
            for (let y = 28; y < 36; y++) for (let x = 28; x < 36; x++) mask[y * W + x] = 255

            const out = await inpaintImage(1, src, mask)
            expect(out.width).toBe(W)
            expect(out.height).toBe(H)

            const px = (X: number, Y: number) => {
                const i = (Y * W + X) * 4
                return { r: out.data[i], g: out.data[i + 1], b: out.data[i + 2], a: out.data[i + 3] }
            }
            // Inside the hole -> model output (white).
            expect(px(32, 32).r).toBeGreaterThan(200)
            expect(px(32, 32).g).toBeGreaterThan(200)
            expect(px(32, 32).a).toBe(255)
            // Far outside the hole + feather -> original color untouched.
            expect(px(0, 0).r).toBe(50)
            expect(px(0, 0).g).toBe(100)
            expect(px(0, 0).b).toBe(150)
        })

        test("empty mask is a no-op (verbatim copy)", async () => {
            const W = 12, H = 10
            const src = makeImage(W, H)
            const out = await inpaintImage(1, src, new Uint8Array(W * H))
            expect(Array.from(out.data)).toEqual(Array.from(src.data))
        })

        test("rejects a mask whose length doesn't match the image", async () => {
            let threw = false
            try {
                await inpaintImage(1, makeImage(8, 8), new Uint8Array(10))
            } catch {
                threw = true
            }
            expect(threw).toBe(true)
        })
    })
}

runSignatureTests("LaMa", lamaModel)
runSignatureTests("MI-GAN", miganModel)
