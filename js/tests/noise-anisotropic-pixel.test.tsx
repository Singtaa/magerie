// Anisotropic noise: end-to-end pixel verification (#173).
//
// The unit test in `noise-anisotropic.test.tsx` covers the JS-side
// contract via a mock GPU. This file exercises the real native
// binding + shader: creates two noise textures (one isotropic, one
// strongly anisotropic) and reads back pixels to assert the
// anisotropic one actually has the stretched-along-Y structure we
// expect. Catches the failure mode where the JS surface is correct
// but the C++ binding or the MSL kernel isn't using `scaleY`.
//
// Method: for anisotropic perlin with scale >> scaleY, columns
// (fixed X, varying Y) should be much more coherent than rows
// (fixed Y, varying X) because features are tall and narrow.
// The isotropic case compares std-deviation along columns vs rows (ratio
// near 1); the anisotropic one compares the mean neighbour difference
// along X vs along Y over the whole image (far apart when stretched).

import { describeIf, test, expect } from "./framework"
import { isGPUAvailable } from "../src/pipeline"

const PERLIN = 0

function stdDev(values: number[]): number {
    const mean = values.reduce((a, b) => a + b, 0) / values.length
    const variance = values.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / values.length
    return Math.sqrt(variance)
}

function readPixels(textureId: string): { data: Uint8Array; width: number; height: number } | undefined {
    return magerie.gpu.readbackTexture?.(textureId)
}

function columnLuminances(data: Uint8Array, width: number, height: number, x: number): number[] {
    const out: number[] = []
    for (let y = 0; y < height; y++) {
        const i = (y * width + x) * 4
        out.push((data[i] + data[i + 1] + data[i + 2]) / 3)
    }
    return out
}

/** Mean |difference| between neighbours along X and along Y, luminance. */
function neighbourDiffs(data: Uint8Array, width: number, height: number): { alongX: number; alongY: number } {
    const lum = (x: number, y: number) => {
        const i = (y * width + x) * 4
        return (data[i] + data[i + 1] + data[i + 2]) / 3
    }
    let sx = 0, sy = 0
    for (let y = 0; y < height - 1; y++) {
        for (let x = 0; x < width - 1; x++) {
            const c = lum(x, y)
            sx += Math.abs(lum(x + 1, y) - c)
            sy += Math.abs(lum(x, y + 1) - c)
        }
    }
    const n = (width - 1) * (height - 1)
    return { alongX: sx / n, alongY: sy / n }
}

function rowLuminances(data: Uint8Array, width: number, height: number, y: number): number[] {
    const out: number[] = []
    for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        out.push((data[i] + data[i + 1] + data[i + 2]) / 3)
    }
    return out
}

describeIf(isGPUAvailable(), "anisotropic noise: end-to-end pixel verification", () => {
    test("isotropic noise (scaleY == scale) has roughly equal column / row variance", () => {
        const W = 256, H = 256
        // scaleY omitted -> defaults to scale at the wrapper layer
        const tex = magerie.gpu.createNoiseTexture(W, H, PERLIN, 8, 7, 3, 0.5)
        expect(tex).toBeTruthy()
        if (!tex) return

        try {
            const rb = readPixels(tex)
            expect(rb).toBeTruthy()
            if (!rb) return

            const cols = [64, 128, 192].map(x => stdDev(columnLuminances(rb.data, rb.width, rb.height, x)))
            const rows = [64, 128, 192].map(y => stdDev(rowLuminances(rb.data, rb.width, rb.height, y)))
            const colAvg = cols.reduce((a, b) => a + b, 0) / cols.length
            const rowAvg = rows.reduce((a, b) => a + b, 0) / rows.length

            // Random seeds can skew one direction slightly more variant.
            // Wide tolerance: ratio between 0.5 and 2.0 confirms isotropy
            // within reasonable bounds.
            const ratio = colAvg / Math.max(rowAvg, 1)
            expect(ratio).toBeGreaterThan(0.5)
            expect(ratio).toBeLessThan(2.0)
        } finally {
            magerie.gpu.releaseTexture(tex)
        }
    })

    test("anisotropic noise (scaleY << scale) has rows much more variant than columns", () => {
        const W = 256, H = 256
        // scale=32, scaleY=2: 16x ratio → tall thin vertical features.
        // The scaleY arg is the 10th createNoiseTexture argument.
        const tex = magerie.gpu.createNoiseTexture(W, H, PERLIN, 32, 7, 3, 0.5, 0, 0, 2)
        expect(tex).toBeTruthy()
        if (!tex) return

        try {
            const rb = readPixels(tex)
            expect(rb).toBeTruthy()
            if (!rb) return

            // For strongly anisotropic noise (16x ratio) the features are
            // tall and narrow, so neighbours differ far more along X than
            // along Y. If scaleY is being ignored, the texture is isotropic
            // at scale=32 and the two are about equal: exactly the failure
            // mode we're catching. Measured over the whole image, not a few
            // lines' std-dev, which moved with the hash's draw (#1251).
            const d = neighbourDiffs(rb.data, rb.width, rb.height)
            console.log(`[anisotropic-pixel] neighbour diff along X ${d.alongX.toFixed(2)}, along Y ${d.alongY.toFixed(2)}`)
            expect(d.alongX).toBeGreaterThan(d.alongY * 4)
        } finally {
            magerie.gpu.releaseTexture(tex)
        }
    })
})
