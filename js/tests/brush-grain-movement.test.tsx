// Moving grain's Movement (Paint study E2): 0 = the grain stays on the canvas
// (a per-stroke offset only), 1 = it rides the dab, between = it travels that
// share of the dab's travel, which smears the tooth along the stroke.
//
// Each case: the same stroke on two fresh canvases (same per-stroke offset),
// one dab at x 48, the other 8 px right. Hard 40 px dabs; the window sits in
// their flat middle, so alpha is the grain.

import { describeIf, test, expect } from "./framework"
import { brushSettingsToCanvasStrokeOpts, resolveGrainTextureForNative } from "../src/canvas"

describeIf(typeof magerie !== "undefined" && !!magerie.canvas && !!magerie.gpu, "moving grain: Movement", () => {
    const W = 128
    const H = 96
    const Y = 48
    const SHIFT = 8

    function grain(): string {
        const id = resolveGrainTextureForNative("assets/brush-grains/paper.png")
        if (!id) throw new Error("paper.png did not resolve")
        return id
    }

    interface Path { textured: boolean; batched: boolean }

    /** One stroke's layer alpha, a dab at (cx, Y). */
    function stroke(cx: number, grainMovement: number, path: Path, grainTextureId: string, tip?: string): Uint8Array {
        const opts = brushSettingsToCanvasStrokeOpts({
            size: 80, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.1, blendMode: "normal",
            grainApply: "multiply", grainMode: "moving", grainDepth: 1, grainScale: 0.25, grade: 0,
        })
        const handle = magerie.canvas!.create(W, H)!
        const layer = handle.addLayer()
        const tex = handle.layerTextureId(layer)
        handle.beginStroke(layer, { ...opts, hardness: 1, grainTextureId, grainScale: 1, grainMovement, ...(tip ? { brushShapeTextureId: tip } : {}) })
        if (path.batched) handle.beginDabBatch()
        // Batched: two dabs on one spot run the fused kernel; max-alpha keeps
        // the second a no-op.
        handle.dab(cx, Y, 40, 1, 0)
        if (path.batched) {
            handle.dab(cx, Y, 40, 1, 0)
            handle.endDabBatch()
        }
        handle.commitStroke()
        const out = magerie.gpu!.readbackTexture(tex)!.data
        handle.release()
        return out
    }

    /** Alpha over a 24 px window whose left edge is `x0`, as 0..1. */
    function crop(alpha: Uint8Array, x0: number): number[] {
        const out: number[] = []
        for (let y = Y - 12; y < Y + 12; y++) for (let x = x0; x < x0 + 24; x++) out.push(alpha[(y * W + x) * 4 + 3] / 255)
        return out
    }

    const worst = (a: number[], b: number[]) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0)
    const sd = (v: number[]) => {
        const m = v.reduce((s, x) => s + x, 0) / v.length
        return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length)
    }

    /** How far the grain moved for the dab's 8 px: the shift whose windows
     *  match, among 0, 4 and 8. */
    function travel(grainMovement: number, path: Path): { moved: number[]; contrast: number } {
        const g = grain()
        const tip = path.textured ? magerie.gpu!.createBlankTexture(64, 64, 1, 1, 1, 1) : undefined
        const a = stroke(48, grainMovement, path, g, tip)
        const b = stroke(48 + SHIFT, grainMovement, path, g, tip)
        if (tip) magerie.gpu!.releaseTexture(tip)
        const base = crop(a, 40)
        const moved = [0, 4, 8].filter(s => worst(base, crop(b, 40 + s)) < 1.5 / 255)
        return { moved, contrast: sd(base) }
    }

    const PATHS: [string, Path][] = [
        ["round", { textured: false, batched: false }],
        ["round, fused batch", { textured: false, batched: true }],
        ["textured", { textured: true, batched: false }],
        ["textured, fused batch", { textured: true, batched: true }],
    ]

    for (const [name, path] of PATHS) {
        test(`${name}: Movement 1 rides the dab`, () => {
            const r = travel(1, path)
            // Liveness: the grain shows.
            expect(r.contrast).toBeGreaterThan(0.1)
            expect(r.moved).toEqual([8])
        })
    }

    test("Movement 0.5 travels half the dab's travel", () => {
        expect(travel(0.5, { textured: false, batched: false }).moved).toEqual([4])
    })

    test("Movement 0 stays on the canvas", () => {
        const r = travel(0, { textured: false, batched: false })
        expect(r.contrast).toBeGreaterThan(0.1)
        expect(r.moved).toEqual([0])
    })
})
