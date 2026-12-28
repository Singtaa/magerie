// `PathElement` fills with a COLOUR and has no textured fill, so a gradient
// path draws as a ramp `<Image>` inside a View masked by the path's own
// coverage (`maskTexture`): one existing primitive on both backends, and live
// under a stop drag.
//
// Per paint it owns the coverage texture and the `gradient` prop object, on
// one key. The reconciler diffs props by REFERENCE and regenerates the ramp on
// any change, so a fresh object would be a GPU gradient per render. Lifecycle
// as useFrameMaskTextures.

import { useEffect, useMemo, useRef } from "react"
import { buildPathCoverage, rampToImageGradient } from "../../vector"
import type { GradientRampSpec, ImageGradientProp } from "../../vector"
import type { PathGradients } from "./frameRenderItems"
import { quantizeCoverageScale } from "./useFrameMaskTextures"

/** The mask coverage's cap, for the same reason (deep zoom). */
const MAX_COVERAGE_SIDE = 4096

export interface PathRampPaint {
    coverage: string
    /** Reference-stable. */
    gradient: ImageGradientProp
}

export interface VectorGradientTextures {
    get(pathId: string, kind: "fill" | "stroke"): PathRampPaint | undefined
}

/** The style fields the coverage rasteriser needs; a subset of the item's
 *  own `<Path>` style, whose paints are already blanked. */
export interface RampCoverStyle {
    fillRule?: "nonzero" | "evenodd"
    strokeWidth?: number
    strokeCap?: "butt" | "round" | "square"
    strokeJoin?: "miter" | "round" | "bevel"
    strokeDasharray?: number[]
}

export interface GradientPathItem {
    id: string
    grad: PathGradients
    style: RampCoverStyle
}

/** Changes only when the result would. */
function paintKey(it: GradientPathItem, kind: "fill" | "stroke", ramp: GradientRampSpec, scale: number): string {
    const b = it.grad.box
    return `${it.id}|${kind}|${scale}|${b.x.toFixed(2)},${b.y.toFixed(2)},${b.width.toFixed(2)},${b.height.toFixed(2)}`
        + `|${ramp.type},${ramp.angle ?? 0},${ramp.centerX ?? 0.5},${ramp.centerY ?? 0.5},${ramp.stops.join(",")}`
        + `|${it.style.strokeWidth ?? 0},${it.style.fillRule ?? ""}|${it.grad.d}`
        + (kind === "stroke" && it.grad.heads ? `|${it.grad.heads}` : "")
}

export function useVectorGradientTextures(
    items: readonly GradientPathItem[],
    deviceScale: number,
): VectorGradientTextures {
    const scale = quantizeCoverageScale(deviceScale)

    const key = useMemo(() => {
        if (items.length === 0) return ""
        let out = ""
        for (const it of items) {
            if (it.grad.fill) out += paintKey(it, "fill", it.grad.fill, scale) + "\n"
            if (it.grad.stroke) out += paintKey(it, "stroke", it.grad.stroke, scale) + "\n"
        }
        return out
    }, [items, scale])

    const built = useMemo(() => {
        const map = new Map<string, PathRampPaint>()
        if (!key) return map
        const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
        if (!gpu || typeof gpu.renderVectorPathsToTexture !== "function") return map
        for (const it of items) {
            const box = it.grad.box
            if (!(box.width > 0) || !(box.height > 0)) continue
            // The ramp texture matches, so both sample one grid.
            const s = Math.min(scale, MAX_COVERAGE_SIDE / Math.max(1, box.width), MAX_COVERAGE_SIDE / Math.max(1, box.height))
            const texW = Math.max(1, Math.round(box.width * s))
            const texH = Math.max(1, Math.round(box.height * s))
            for (const kind of ["fill", "stroke"] as const) {
                const ramp = it.grad[kind]
                if (!ramp) continue
                const cover = buildPathCoverage(gpu as never, {
                    d: it.grad.d,
                    fillRule: it.style.fillRule,
                    strokeWidth: it.style.strokeWidth,
                    strokeCap: it.style.strokeCap,
                    strokeJoin: it.style.strokeJoin,
                    strokeDash: it.style.strokeDasharray,
                    heads: it.grad.heads,
                }, kind, box, s)
                if (!cover) continue
                // The raster's own converter.
                const gradient = rampToImageGradient(ramp, texW, texH)
                if (!gradient) { gpu.releaseTexture(cover); continue }
                map.set(`${it.id}|${kind}`, { coverage: cover, gradient })
            }
        }
        return map
        // `items` is read at build time; `key` is what decides a rebuild.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key])

    const prev = useRef<Map<string, PathRampPaint> | null>(null)
    useEffect(() => {
        const old = prev.current
        prev.current = built
        if (old && old !== built) {
            const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
            for (const paint of old.values()) gpu?.releaseTexture?.(paint.coverage)
        }
    }, [built])
    useEffect(() => () => {
        const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
        for (const paint of prev.current?.values() ?? []) gpu?.releaseTexture?.(paint.coverage)
        prev.current = null
    }, [])

    return useMemo(() => ({ get: (id, kind) => built.get(`${id}|${kind}`) }), [built])
}
