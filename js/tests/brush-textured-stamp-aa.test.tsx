// Textured-stamp shape anti-aliasing (#309).
//
// brushStampTextured used to point-sample the shape texture with
// texture.read() at truncated integer coords — no filtering, no mips. A
// clean hard-edged shape (hard.png, the Inker) stamped at a typical
// 20-40px dab is 25-50x minification, so a pixel's alpha snapped to
// whichever source texel truncation happened to hit: pixels with nearly
// identical true edge coverage came out 0 or 255 depending on angle —
// the jagged, shimmering stroke edge from the owner report. The kernel
// now mip-samples the pixel footprint (2x2 stratified taps, one level
// sharper than the footprint LOD).
//
// The assertion is geometric, not cosmetic: hard.png is a centered
// circle (measured: 50% crossing at 408.1/512 = 0.797 of half-width),
// so a dab of radius R paints an analytic disc of radius 0.797*R. For
// every pixel in the edge annulus, alpha/255 must match the disc's
// box-filtered coverage at that pixel's distance. Point sampling fails
// this by construction (errors up to ~1.0 at some angles); a filtered
// kernel tracks it within a fraction. This pins correctness around the
// FULL circumference — rays alone can miss angle-dependent jags.

import { describeIf, test, expect } from "./framework"

// Runs on BOTH platforms as of the #309 Windows port (#503): D2D image loads
// now build a real mip chain (CreateMippedBitmapFromWIC) and
// csBrushStampTextured takes the same filtered 2x2-stratified sample at
// footprint LOD-1 that MetalRenderer.mm does, so the edge-AA contract this
// file pins is no longer Mac-only.
const HAS_NATIVE_GPU = typeof magerie !== "undefined" && !!magerie.gpu
    && typeof magerie.gpu.brushStampTextured === "function"

const CANVAS = 64
const CENTER = CANVAS / 2   // 32: dab center sits on the corner between px 31|32
const RADIUS = 16
// hard.png's white-circle radius as a fraction of the half-texture, from
// the asset itself (50% alpha crossing at texel ~919.6 of 1024, center
// 511.5): (919.6 - 511.5) / 512.
const SHAPE_EDGE_FRAC = 0.797

/** Locate hard.png across run contexts: app bundle Resources (test mode
 *  runs with CWD=build/), project root (run.sh from the repo), build dir. */
function hardShapePath(): string | null {
    const rel = "assets/brush-shapes/hard.png"
    const candidates = [
        magerie.fs.bundleResourceDir ? magerie.fs.join(magerie.fs.bundleResourceDir, rel) : "",
        rel,
        magerie.fs.join("..", rel),
    ]
    for (const p of candidates) {
        if (p && magerie.fs.exists(p)) return p
    }
    return null
}

/** Stamp hard.png once at full opacity and return the canvas RGBA bytes. */
function stampHardShape(): { data: Uint8Array | number[]; width: number } {
    const gpu = magerie.gpu!
    const path = hardShapePath()
    // Fail loudly rather than skip: a silent skip here would mask the
    // regression this file exists to pin.
    if (!path) throw new Error("hard.png not found (bundle Resources, CWD, ..)")
    const shape = gpu.loadImageFromFile(path)
    if (!shape) throw new Error(`hard.png exists at ${path} but loadImageFromFile failed`)
    const canvas = gpu.createBlankTexture(CANVAS, CANVAS, 0, 0, 0, 0)
    try {
        // hardness 0 = raw shape alpha (the textured-path convention from
        // brushSettingsToCanvasStrokeOpts), blendMode 0 = normal, rotation 0.
        gpu.brushStampTextured(canvas, shape.textureId, CENTER, CENTER, RADIUS,
            0, 1, 0, 0, 1, 1, 0, 0)
        const tex = gpu.readbackTexture(canvas)
        if (!tex) throw new Error("readbackTexture failed")
        return { data: tex.data, width: tex.width }
    } finally {
        gpu.releaseTexture(canvas)
        gpu.releaseTexture(shape.textureId)
    }
}

function alphaAt(img: { data: Uint8Array | number[]; width: number }, x: number, y: number): number {
    return img.data[(y * img.width + x) * 4 + 3]
}

describeIf(HAS_NATIVE_GPU, "textured stamp shape edge AA (#309)", () => {
    test("edge alpha matches analytic disc coverage around the full circumference", () => {
        const img = stampHardShape()
        const edgeR = RADIUS * SHAPE_EDGE_FRAC // ~12.75px

        // 1px-box coverage of a disc edge: full inside, linear ramp of
        // width ~1px straddling the edge, empty outside. The kernel's
        // effective filter is slightly wider than 1px, so the tolerance
        // absorbs filter-shape mismatch — but stays far below the ~1.0
        // errors point sampling produces.
        let worst = 0
        let worstAt = ""
        for (let y = 0; y < CANVAS; y++) {
            for (let x = 0; x < CANVAS; x++) {
                const d = Math.hypot(x + 0.5 - CENTER, y + 0.5 - CENTER)
                // Stay clear of the quad-boundary AA fringe (cuts in at
                // d >= 15): shape coverage is 0 well before it.
                if (d > 14.8) continue
                const ideal = Math.min(1, Math.max(0, 0.5 - (d - edgeR)))
                const err = Math.abs(alphaAt(img, x, y) / 255 - ideal)
                if (err > worst) {
                    worst = err
                    worstAt = `(${x},${y}) d=${d.toFixed(2)} a=${alphaAt(img, x, y)} ideal=${Math.round(ideal * 255)}`
                }
            }
        }
        // Measured: fixed kernel 0.098, truncating kernel 0.504.
        if (worst > 0.3) {
            throw new Error(`edge alpha diverges from disc coverage: max |err|=` +
                `${worst.toFixed(3)} at ${worstAt} (expected <= 0.3; point ` +
                `sampling scores ~1.0)`)
        }
    })

    test("edge profile is monotone along axis rays; interior solid, exterior empty", () => {
        const img = stampHardShape()
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            const alphas: number[] = []
            let x = dx >= 0 ? CENTER : CENTER - 1
            let y = dy >= 0 ? CENTER : CENTER - 1
            for (let i = 0; i < RADIUS; i++) {
                alphas.push(alphaAt(img, x, y))
                x += dx
                y += dy
            }
            const label = `ray(${dx},${dy}) [${alphas.join(",")}]`
            if (alphas[0] < 250) throw new Error(`${label}: dab interior not opaque`)
            if (alphas[RADIUS - 1] > 5) throw new Error(`${label}: dab exterior not empty`)
            // Radially monotone shape stays monotone under any sane filter
            // (small tolerance for quantization). Truncation jitter can
            // re-brighten past the edge.
            for (let i = 1; i < alphas.length; i++) {
                if (alphas[i] > alphas[i - 1] + 4) {
                    throw new Error(`${label}: alpha re-brightens at step ${i}`)
                }
            }
        }
    })
// No longer platformGated — the condition above is a pure capability check
// (does this build have a native GPU + the binding), which is the #437 guard's
// intended shape. The Windows carve-out it used to declare closed with #309.
})
