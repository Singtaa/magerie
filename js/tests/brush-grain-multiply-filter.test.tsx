// Multiply-mode grain is band-limited like height mode: shrunk below one
// texel per pixel it averages, so its contrast falls instead of aliasing
// into the same full-contrast speckle at every scale (Paint study: a point
// fetch made Paint 1 "uniformly grainy"). At native size it still reads the
// grain texel for texel, so the shipped brushes (Grain Scale 25%) keep it.

import { describeIf, test, expect } from "./framework"
import { brushSettingsToCanvasStrokeOpts, resolveGrainTextureForNative } from "../src/canvas"

describeIf(typeof magerie !== "undefined" && !!magerie.canvas && !!magerie.gpu, "multiply grain: band-limited sampling", () => {
    const SIZE = 96
    const C = SIZE / 2
    // The dab's flat middle, well inside its edge fade.
    const CORE = 14

    function grain(): string {
        // Synthetic textures are single-level; the file loader builds mips.
        const id = resolveGrainTextureForNative("assets/brush-grains/paper.png")
        if (!id) throw new Error("paper.png did not resolve: no mipped grain to test")
        return id
    }

    /** One hard dab at the centre; the layer's alpha. `grainScale` is the
     *  native multiplier (1 = one texel per canvas px). */
    function dab(grainTextureId: string | undefined, grainScale: number, grainDetail?: number): Uint8Array {
        const opts = brushSettingsToCanvasStrokeOpts({
            size: 80, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.1, blendMode: "normal",
            grainApply: "multiply", grainMode: "texturized", grainDepth: 1, grainScale: 0.25, grade: 0,
        })
        const handle = magerie.canvas!.create(SIZE, SIZE)!
        const layer = handle.addLayer()
        const tex = handle.layerTextureId(layer)
        handle.beginStroke(layer, { ...opts, hardness: 1, grainTextureId, grainScale, ...(grainDetail === undefined ? {} : { grainDetail }) })
        handle.dab(C, C, 40, 1, 0)
        handle.commitStroke()
        const out = magerie.gpu!.readbackTexture(tex)!.data
        handle.release()
        return out
    }

    /** The grain the dab took on: its alpha over the same dab's without grain. */
    function taken(id: string, grainScale: number, grainDetail?: number): number[] {
        const plain = dab(undefined, grainScale)
        const grained = dab(id, grainScale, grainDetail)
        const out: number[] = []
        for (let y = C - CORE; y < C + CORE; y++) for (let x = C - CORE; x < C + CORE; x++) {
            const i = (y * SIZE + x) * 4 + 3
            out.push(grained[i] / plain[i])
        }
        return out
    }

    const sd = (v: number[]) => {
        const m = v.reduce((s, x) => s + x, 0) / v.length
        return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length)
    }

    test("shrunk 16x, the grain's contrast falls", () => {
        const id = grain()
        const native = sd(taken(id, 1))
        const shrunk = sd(taken(id, 1 / 16))
        // Liveness: the grain shows at native size.
        expect(native).toBeGreaterThan(0.1)
        expect(shrunk / native).toBeLessThan(0.5)
    })

    test("Detail keeps the tooth: shrunk 16x, a sharper bias keeps more contrast", () => {
        // What the point fetch guarded (#309: "mip-averaging noise washes the
        // tooth out"): Detail biases the fetch up to 2 mips sharper. paper.png
        // is coarse, so 2 mips cost little at 4x (1.12 offline); at 16x, mip 2
        // over mip 4 is 1.93 offline.
        const id = grain()
        const exact = sd(taken(id, 1 / 16, 0))
        const sharp = sd(taken(id, 1 / 16, 1))
        expect(sharp / exact).toBeGreaterThan(1.5)
    })

    test("at native size, texel for texel", () => {
        const id = grain()
        const paper = magerie.gpu!.readbackTexture(id)!
        const g = taken(id, 1)
        let worst = 0
        let k = 0
        for (let y = C - CORE; y < C + CORE; y++) for (let x = C - CORE; x < C + CORE; x++, k++) {
            const texel = paper.data[((y % paper.height) * paper.width + (x % paper.width)) * 4] / 255
            worst = Math.max(worst, Math.abs(g[k] - texel))
        }
        expect(worst).toBeLessThan(3 / 255)
    })
})
