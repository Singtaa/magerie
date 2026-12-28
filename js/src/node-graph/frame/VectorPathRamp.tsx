// One gradient paint on the board (#639 phase A4).
//
// `PathElement` fills with a COLOUR and has no textured fill, so a gradient
// draws as an `<Image gradient>` inside a View masked by the path's own
// coverage - the `maskTexture` #638 gave every View. One existing primitive on
// both backends, no new native surface, and it is the surface where a stop
// drag has to be live.
//
// Two consumers, which is why it lives here rather than inside either:
// BoardVectorContent (every committed member) and VectorEditOverlay (the ONE
// selected path, which that overlay draws itself). A gradient that vanished
// the moment you selected its path would be the same board-vs-raster drift
// this phase exists to remove.

import * as React from "react"
import { View, Image } from "../../components"
import type { TransformOperation } from "../../styles"
import type { VectorPath } from "../../graph-model"
import { useVectorGradientTextures, type PathRampPaint, type GradientPathItem } from "./useVectorGradientTextures"
import { pathRamps, pathGradientBox, type PathTransform } from "./frameRenderItems"

/**
 * The flat transform ops for a TRS about a pixel pivot on a ZERO-SIZE wrapper.
 *
 * `transformOrigin` is a FRACTION of the element's own rect, so a pixel pivot
 * on a zero-size View is silently its corner (every rotated or scaled member
 * flew off during play). The pivot folds into the translation
 * instead: M(x) = RS(x - o) + o + t = RS x + (o + t - RS o), origin (0, 0).
 */
export function pivotTransform(xf: PathTransform): TransformOperation[] {
    const { originX, originY, tx, ty, sx, sy, rot } = xf
    const c = Math.cos(rot), sn = Math.sin(rot)
    const rsx = sx * originX * c - sy * originY * sn
    const rsy = sx * originX * sn + sy * originY * c
    return [{ translateX: originX + tx - rsx }, { translateY: originY + ty - rsy }, { rotate: `${rot}rad` }, { scaleX: sx }, { scaleY: sy }]
}

/**
 * The View covers the paint BOX and its mask covers it exactly, so the ramp's
 * edge is the path's edge with the path's own antialiasing, and the box is the
 * one the raster spans (`gradientPaintBox`).
 *
 * `xf` is present when the member's override transform is BAKED into the
 * sibling `<Path>`'s geometry: the ramp carries it here instead, so a rotated
 * member's gradient rotates with it the way the raster's CTM rotates it.
 */
export const VectorPathRamp = React.memo(function VectorPathRamp({ id, kind, box, paint, xf, opacity }: {
    id: string
    kind: "fill" | "stroke"
    box: { x: number; y: number; width: number; height: number }
    paint: PathRampPaint
    xf?: PathTransform
    /** The member's resolved opacity - the `<Path>` gets it through its style,
     *  and a ramp that ignored it would stay solid while the member faded. */
    opacity?: number
}) {
    const ramp = (
        <View
            testID={`vector-path-ramp-${kind}-${id}`}
            style={{
                position: "absolute",
                left: box.x, top: box.y, width: box.width, height: box.height,
                maskTexture: paint.coverage,
                ...(opacity !== undefined ? { opacity } : {}),
                pointerEvents: "none",
            }}
        >
            <Image gradient={paint.gradient} style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} />
        </View>
    )
    if (!xf) return ramp
    return (
        <View style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0, pointerEvents: "none", transform: pivotTransform(xf), transformOrigin: [0, 0] as [number, number] }}>
            {ramp}
        </View>
    )
})

/**
 * The ONE selected path's gradient paint, for `VectorEditOverlay`.
 *
 * That overlay draws the selected path itself (the committed layer skips it),
 * so it has to draw the ramp too - otherwise a gradient flipped to its
 * flattened first stop the moment you selected it, which is also the state
 * A3's stop editing would be authored in.
 *
 * One paint per instance because the two sit on opposite sides of the body
 * `<Path>`: the fill ramp under it, the stroke ramp over it - the order one
 * `<Path>` would have drawn them in. An instance whose paint is a colour
 * renders nothing and asks the GPU for nothing.
 */
export const SelectedPathRamp = React.memo(function SelectedPathRamp({ path, d, heads, kind, scale }: {
    path: VectorPath | null
    /** The body `<Path>`'s d-string: the ramp's coverage must be that shape. */
    d: string
    /** Its line-end heads, which a STROKE ramp paints too. */
    heads?: string
    kind: "fill" | "stroke"
    scale: number
}) {
    const items = React.useMemo<GradientPathItem[]>(() => {
        if (!path || !d) return []
        const ramps = pathRamps(path, undefined)
        const ramp = ramps?.[kind]
        if (!ramp) return []
        // The SAME box the committed layer and the raster span.
        const box = pathGradientBox(path, ramps)
        if (!box) return []
        return [{
            id: path.id,
            grad: {
                [kind]: ramp, box, d,
                ...(kind === "stroke" && heads ? { heads } : {}),
                // This overlay draws the selected path itself, so the flattened
                // paints stay on ITS own <Path> - nothing here needs the twin.
                flat: { fill: "none", stroke: "none" },
            },
            style: path.style,
        }]
    }, [path, d, heads, kind])
    const textures = useVectorGradientTextures(items, scale)
    const it = items[0]
    const paint = it ? textures.get(it.id, kind) : undefined
    if (!it || !paint) return null
    return <VectorPathRamp id={it.id} kind={kind} box={it.grad.box} paint={paint} />
})
