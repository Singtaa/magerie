// Native imaging helpers vs their JS twins (#355).
//
// src/core/imaging/ImagingOps.cpp is a 1:1 port of the inpaint op's JS
// per-pixel loops (dilate / crop-pack / feather-composite). This test runs
// the SAME fill twice through the public op - once with `magerie.imaging`
// present (native path), once with it hidden (JS fallback) - and pins the
// outputs equal within +-1/channel (float rounding). Fails if either side
// drifts without the other.

import { describeIf, test, expect, stubNative } from "./framework"
import { inpaintImage } from "../src/inference"

declare const magerie: Record<string, unknown> | undefined

const HAS_IMAGING = typeof magerie !== "undefined" && !!magerie.imaging

describeIf(HAS_IMAGING, "imaging native/JS parity (#355)", () => {
    const S = 16
    function mockLamaModel(): void {
        stubNative(magerie!, "inference", {
            isAvailable: () => true,
            loadModel: (_p: string, cb: (r: { ok: boolean; id: number }) => void) => cb({ ok: true, id: 5 }),
            describe: () => ({
                ok: true,
                inputs: [
                    { name: "image", shape: [1, 3, S, S] },
                    { name: "mask", shape: [1, 1, S, S] },
                ],
                outputs: [{ name: "output", shape: [1, 3, S, S] }],
            }),
            predict: (
                _id: number,
                inputs: Array<{ name: string; data: Float32Array }>,
                cb: (r: { ok: boolean; outputs: Array<{ name: string; shape: number[]; data: ArrayBuffer }> }) => void,
            ) => {
                // Deterministic pred derived from the packed image so the
                // parity check also covers the PACK stage: shift each channel.
                const img = inputs.find(i => i.name === "image")!.data
                const pred = new Float32Array(3 * S * S)
                for (let i = 0; i < pred.length; i++) {
                    pred[i] = Math.min(1, img[i] * 0.5 + 0.25)
                }
                cb({ ok: true, outputs: [{ name: "output", shape: [1, 3, S, S], data: pred.buffer.slice(0) }] })
            },
            unloadModel: () => {},
        })
    }

    // Deterministic pseudo-random RGBA + a mask blob.
    function fixtures(W: number, H: number): { src: { width: number; height: number; data: Uint8Array }; mask: Uint8Array } {
        const data = new Uint8Array(W * H * 4)
        let seed = 1234567
        const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 256
        for (let i = 0; i < W * H; i++) {
            data[i * 4] = next()
            data[i * 4 + 1] = next()
            data[i * 4 + 2] = next()
            data[i * 4 + 3] = 255
        }
        const mask = new Uint8Array(W * H)
        for (let y = 20; y < 34; y++) for (let x = 18; x < 30; x++) mask[y * W + x] = 255
        return { src: { width: W, height: H, data }, mask }
    }

    test("full inpaint via native helpers matches the JS fallback within +-1", async () => {
        mockLamaModel()
        const { src, mask } = fixtures(56, 48)

        const nativeOut = await inpaintImage(5, src, mask)

        stubNative(magerie!, "imaging", undefined) // force the JS twins
        const jsOut = await inpaintImage(5, src, mask)

        expect(nativeOut.data.length).toBe(jsOut.data.length)
        let maxDiff = 0
        let changed = 0
        for (let i = 0; i < nativeOut.data.length; i++) {
            const d = Math.abs(nativeOut.data[i] - jsOut.data[i])
            if (d > maxDiff) maxDiff = d
            if (nativeOut.data[i] !== src.data[i]) changed++
        }
        expect(maxDiff <= 1).toBe(true)
        // Sanity: the fill actually rewrote the hole region on both paths.
        expect(changed > 100).toBe(true)
    })
})
