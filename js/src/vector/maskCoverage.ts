// Mask coverage (#637 P6a, #638)
//
// ONE implementation of the mask semantics, shared by the two things that need
// it: the Frame's RASTER (`nodes/io/vectorFrame`) and the BOARD's layer mask
// (a `maskTexture` style prop on a View, `docs/archive/design/ui-layer-masks-design.md`).
// Keeping it in one place is the point - a mask that clips differently on the
// board than in the exported image is the exact drift this module exists to
// prevent.

import { vectorPathToSvgPath } from "./pathData"
import { morphAnchors } from "./morph"
import type { AnimatableMask, MaskAnimationState, MaskCoverageGPU, ResolvedMask } from "./types"

// GPU blend-mode codes (IRenderer.h BlendTextures) used by the mask combiner.
const BLEND_SUBTRACT = 5
const BLEND_LIGHTEN = 12
const BLEND_DIFFERENCE = 13

/**
 * Build the combined mask coverage for one masked group (#637 P6a) as a
 * PREMULTIPLIED coverage texture: `rgb = a = coverage`, antialiased edges
 * included.
 *
 * That one representation is read natively by everything that consumes it,
 * with no conversion pass (#638):
 *   - `gpu.applyMask` / the Metal + D3D11 mask kernel compute
 *     `lum(rgb / a) * a`, which is `lum(1) * coverage` = coverage.
 *   - D2D's layer `opacityBrush` uses a brush's ALPHA, which is coverage.
 * A mask shape therefore rasters as WHITE at the mask's own opacity: the
 * rasteriser premultiplies, so `rgb = a = opacity x coverage` falls out.
 *
 * Masks combine in list order. The two modes that must act OUTSIDE the mask
 * being combined - intersect and subtract, which have to CLEAR what the
 * accumulator holds there - go through `applyMask`, a per-pixel multiply that
 * runs everywhere. The rest are `blendTextures` calls, whose source-over
 * semantics already do the right thing outside the top mask (union and
 * difference both leave the accumulator alone where the top is empty). Using a
 * blend mode for intersect is the bug this shape avoids: source-over would
 * leave the accumulator untouched outside the second mask instead of clearing
 * it.
 *
 * The accumulator starts empty (coverage 0) unless the FIRST mask subtracts or
 * intersects, which in After Effects and lottie-web operates against the whole
 * layer, so it starts at full coverage.
 *
 * Returns a +1 texture id the caller must release, or undefined when no mask
 * had usable geometry.
 */
export function buildMaskCoverage(
    gpu: MaskCoverageGPU,
    masks: ReadonlyArray<ResolvedMask>,
    w: number,
    h: number,
    scale: number,
): string | undefined {
    if (typeof gpu.renderVectorPathsToTexture !== "function") return undefined
    const usable = masks.filter(m => m.anchors.length >= 2)
    if (usable.length === 0) return undefined

    /** Full coverage everywhere: premultiplied white. */
    const full = () => gpu.createBlankTexture(w, h, 1, 1, 1, 1)

    /** One mask as its own premultiplied coverage texture, inversion applied. */
    const coverage = (m: ResolvedMask): string | undefined => {
        const op = Math.max(0, Math.min(1, m.opacity ?? 1))
        const rendered = gpu.renderVectorPathsToTexture!([{
            d: vectorPathToSvgPath({ id: "", anchors: m.anchors, closed: m.closed, style: MASK_PATH_STYLE }),
            // White at the mask's opacity: premultiplication gives rgb = a.
            fill: { r: 1, g: 1, b: 1, a: op },
            fillRule: "nonzero",
            ...(m.transform ? { transform: m.transform } : {}),
        }], w, h, scale)
        if (!rendered) return undefined
        if (!m.inverted) return rendered.textureId
        // full - cov: outside the shape source-over leaves full coverage, inside
        // it subtracts, which is exactly the inversion.
        const base = full()
        if (!base) return rendered.textureId
        const inv = gpu.blendTextures(base, rendered.textureId, BLEND_SUBTRACT, 1)
        gpu.releaseTexture(base)
        gpu.releaseTexture(rendered.textureId)
        return inv
    }

    let acc: string | undefined
    for (const m of usable) {
        const cov = coverage(m)
        if (!cov) continue
        if (acc === undefined) {
            if (m.mode === "subtract" || m.mode === "intersect") {
                const base = full()
                if (!base) { acc = cov; continue }
                // Against the whole layer: 1 - cov, or 1 * cov.
                acc = gpu.applyMask(base, cov, m.mode === "subtract")
                gpu.releaseTexture(base)
                gpu.releaseTexture(cov)
            } else {
                acc = cov
            }
            continue
        }
        let next: string
        if (m.mode === "intersect" || m.mode === "darken") next = gpu.applyMask(acc, cov, false)
        else if (m.mode === "subtract") next = gpu.applyMask(acc, cov, true)
        else if (m.mode === "difference") next = gpu.blendTextures(acc, cov, BLEND_DIFFERENCE, 1)
        else next = gpu.blendTextures(acc, cov, BLEND_LIGHTEN, 1)  // add / lighten union
        gpu.releaseTexture(acc)
        gpu.releaseTexture(cov)
        acc = next
    }
    return acc
}

/** Geometry-only style for `vectorPathToSvgPath`, which needs a style to read
 *  the fill RULE from and ignores the paint. The coverage fill is stated on the
 *  raster spec itself, so there is deliberately no colour here. */
const MASK_PATH_STYLE = { fill: "none", stroke: "none", strokeWidth: 0 } as const

/** The 2x3 affine of a resolved TRS: M = T(pivot + translate) . R . S . T(-pivot). */
function trsAffine(rt: NonNullable<MaskAnimationState["transform"]>): [number, number, number, number, number, number] {
    const cos = Math.cos(rt.rotation), sin = Math.sin(rt.rotation)
    const a = cos * rt.scale.x, b = sin * rt.scale.x
    const c = -sin * rt.scale.y, d = cos * rt.scale.y
    const e = rt.pivot.x + rt.translate.x - (a * rt.pivot.x + c * rt.pivot.y)
    const f = rt.pivot.y + rt.translate.y - (b * rt.pivot.x + d * rt.pivot.y)
    return [a, b, c, d, e, f]
}

/**
 * Resolve a group's masks at one instant (#637 P6a, #638).
 *
 * A mask is animated geometry like a member: the morph delta rewrites its
 * anchors and the owning layer's TRS rides along as the raster spec's
 * transform, so an animated layer carries its mask with it. Opacity and
 * visibility are deliberately NOT applied - a mask is coverage, not content.
 *
 * Shared by the Frame's raster and the board overlay so the two cannot drift.
 */
export function resolveMasksAt(
    masks: ReadonlyArray<AnimatableMask>,
    stateFor: (id: string) => MaskAnimationState | undefined,
): ResolvedMask[] {
    return masks.map(mk => {
        const r = stateFor(mk.id)
        const anchors = r?.anchors ? morphAnchors(mk.anchors, r.anchors) : mk.anchors
        const rt = r?.transform
        const moved = rt !== undefined && (
            rt.translate.x !== 0 || rt.translate.y !== 0 || rt.rotation !== 0 ||
            rt.scale.x !== 1 || rt.scale.y !== 1
        )
        return {
            anchors,
            closed: mk.closed,
            mode: mk.mode,
            ...(mk.inverted ? { inverted: true } : {}),
            ...(mk.opacity !== undefined ? { opacity: mk.opacity } : {}),
            ...(moved && rt ? { transform: trsAffine(rt) } : {}),
        }
    })
}

/**
 * Coverage for ONE path's own fill or stroke, in `box`'s space (#639 phase A4).
 *
 * The board draws a gradient paint as a ramp `<Image>` masked by this, since
 * `PathElement` fills with a COLOUR and has no textured fill. Same
 * premultiplied `rgb = a = coverage` representation `buildMaskCoverage`
 * produces, from the same rasteriser, so the ramp's edge is the path's edge
 * with the path's own antialiasing.
 *
 * Returns a +1 texture id the caller must release, or undefined when the
 * platform has no native raster or the box is degenerate.
 */
export function buildPathCoverage(
    gpu: MaskCoverageGPU,
    path: {
        d: string
        fillRule?: "nonzero" | "evenodd"
        strokeWidth?: number
        strokeCap?: "butt" | "round" | "square"
        strokeJoin?: "miter" | "round" | "bevel"
        strokeDash?: number[]
        /** Line-end heads (#847), filled: part of the STROKE's coverage. */
        heads?: string
    },
    kind: "fill" | "stroke",
    box: { x: number; y: number; width: number; height: number },
    scale: number,
): string | undefined {
    if (typeof gpu.renderVectorPathsToTexture !== "function") return undefined
    if (!path.d || !(box.width > 0) || !(box.height > 0) || !(scale > 0)) return undefined
    const w = Math.max(1, Math.round(box.width * scale))
    const h = Math.max(1, Math.round(box.height * scale))
    const white = { r: 1, g: 1, b: 1, a: 1 }
    // The raster applies a spec's own transform BEFORE its uniform scale, so
    // this shifts the path into the box's space exactly.
    const transform: [number, number, number, number, number, number] = [1, 0, 0, 1, -box.x, -box.y]
    const spec = kind === "fill"
        ? { d: path.d, fill: white, ...(path.fillRule ? { fillRule: path.fillRule } : {}), transform }
        : {
            d: path.d,
            stroke: white,
            strokeWidth: path.strokeWidth ?? 1,
            ...(path.strokeCap ? { strokeCap: path.strokeCap } : {}),
            ...(path.strokeJoin ? { strokeJoin: path.strokeJoin } : {}),
            ...(path.strokeDash && path.strokeDash.length > 0 ? { strokeDash: path.strokeDash } : {}),
            transform,
        }
    const specs = kind === "stroke" && path.heads ? [spec, { d: path.heads, fill: white, transform }] : [spec]
    return gpu.renderVectorPathsToTexture(specs, w, h, scale)?.textureId
}
