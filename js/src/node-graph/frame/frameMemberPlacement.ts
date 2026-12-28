// Image and text members resolve into layout (position, box, opacity,
// transform), and two consumers need the same answer: the React views and the
// native playback lane that rewrites them per tick without a render. One
// function each, so a playing Frame and an idle one place members alike.

import type { TransformOperation } from "../../styles"
import type { FrameImageElement, TextObject } from "../../graph-model"
import type { FrameStateOverride } from "../../node-types"
import { affineApply, affineMultiply, elementDrawnOpacity } from "../../pipeline-core"
import type { Affine } from "../../pipeline-core"

/** The frame-state render data's entry. */
export interface MemberOverride {
    transform?: FrameStateOverride["transform"]
    opacity?: number
    visible?: boolean
    /** Frame-local: the group chain composed with the element's own override
     *  (#993), set when it skews, which `transform` can't hold. When present
     *  it is drawn exactly and `transform` is not read. */
    affine?: Affine
}

/**
 * A linear map as the ops a native view draws: Transform2D applies
 * R * skewX * S about its origin, whatever the op order, and any 2x2 splits
 * that way. A degenerate map (zero area) keeps its rotation and x scale.
 */
function affineOps(m: Affine): TransformOperation[] {
    const [a, b, c, d] = m
    const sx = Math.hypot(a, b)
    const rotation = sx > 1e-12 ? Math.atan2(b, a) : 0
    const sy = sx > 1e-12 ? (a * d - b * c) / sx : Math.hypot(c, d)
    // Column 2 along column 1, over sy: tan of the skew.
    const along = sx > 1e-12 ? (a * c + b * d) / sx : 0
    const skew = Math.abs(sy) > 1e-12 ? Math.atan(along / sy) : 0
    const ops: TransformOperation[] = []
    if (rotation !== 0) ops.push({ rotate: `${rotation}rad` })
    if (skew !== 0) ops.push({ skewX: `${skew}rad` })
    if (sx !== 1) ops.push({ scaleX: sx })
    if (sy !== 1) ops.push({ scaleY: sy })
    return ops
}

/** A mirror in x about the line x = `x`, as an affine. */
function mirrorXAbout(x: number): Affine {
    return [-1, 0, 0, 1, 2 * x, 0]
}

/** A rotation about a point, as an affine. */
function rotationAbout(rotation: number, x: number, y: number): Affine {
    const cos = Math.cos(rotation), sin = Math.sin(rotation)
    return [cos, sin, -sin, cos, x - (cos * x - sin * y), y - (sin * x + cos * y)]
}

export interface MemberPlacement {
    /** In the space `localX/localY` + the offsets live in. */
    left: number
    top: number
    /** Images only: text is sized by its glyphs. */
    width?: number
    height?: number
    opacity: number
    transform?: TransformOperation[]
    transformOrigin?: [number, number]
    /** Images only: own rotation, on a view UNDER the state transform. 0 = no
     *  inner view. */
    innerRotation: number
    /** Images only: the own mirror rides that inner view too. */
    innerFlipX?: boolean
    /** The view still MOUNTS in the native playback lane (which can bring it
     *  back) and paints nothing. */
    hidden: boolean
}

/**
 * Own rotation is radians about the rect centre, UNDER any state TRS: the
 * composition `paintImageMember` uses in the raster. Keep the two in step or
 * bake stops matching preview.
 */
export function imageMemberPlacement(
    el: FrameImageElement,
    localX: number,
    localY: number,
    offsetX: number,
    offsetY: number,
    override: MemberOverride | undefined,
): MemberPlacement {
    if (override?.affine) {
        // The base box about its centre, carried to where the affine puts the
        // centre; the own rotation folds into the one linear map.
        const cx = localX + el.width / 2
        const cy = localY + el.height / 2
        const own = rotationAbout(el.rotation ?? 0, cx, cy)
        const m = affineMultiply(override.affine, el.flipX ? affineMultiply(own, mirrorXAbout(cx)) : own)
        const c = affineApply(m, cx, cy)
        const ops = affineOps(m)
        return {
            left: c.x - el.width / 2 + offsetX,
            top: c.y - el.height / 2 + offsetY,
            width: el.width,
            height: el.height,
            opacity: elementDrawnOpacity(el, override.opacity) ?? 1,
            ...(ops.length > 0 ? { transform: ops, transformOrigin: [0.5, 0.5] as [number, number] } : {}),
            innerRotation: 0,
            hidden: override.visible === false,
        }
    }
    let x = localX
    let y = localY
    let w = el.width
    let h = el.height
    const baseRot = el.rotation ?? 0
    const flip = !!el.flipX
    let transform: TransformOperation[] | undefined
    let innerRotation = 0
    let innerFlipX = false
    const t = override?.transform
    if (t) {
        // The centre is a fixed point of the own rotation, so mapping it through
        // the TRS is exact rotated or not.
        const cx0 = x + w / 2
        const cy0 = y + h / 2
        const lx = (cx0 - t.pivot.x) * t.scale.x
        const ly = (cy0 - t.pivot.y) * t.scale.y
        const cos = Math.cos(t.rotation)
        const sin = Math.sin(t.rotation)
        const cx = lx * cos - ly * sin + t.pivot.x + t.translate.x
        const cy = lx * sin + ly * cos + t.pivot.y + t.translate.y
        if (baseRot === 0) {
            // Fast path: scale baked into the box, state rotation on the
            // wrapper; a negative scale (with the own mirror) mirrors it.
            const sx = flip ? -t.scale.x : t.scale.x
            w = el.width * Math.abs(sx)
            h = el.height * Math.abs(t.scale.y)
            x = cx - w / 2
            y = cy - h / 2
            const ops: TransformOperation[] = []
            if (t.rotation !== 0) ops.push({ rotate: `${t.rotation}rad` })
            if (sx < 0) ops.push({ scaleX: -1 })
            if (t.scale.y < 0) ops.push({ scaleY: -1 })
            if (ops.length > 0) transform = ops
        } else {
            // Target R_state * S_state * R_own can't be one flat transform under
            // non-uniform scale, so the box stays BASE size, the wrapper carries
            // the state R*S (Transform2D composes that about the centre), and the
            // own rotation rides an inner view UNDERNEATH.
            x = cx - w / 2
            y = cy - h / 2
            transform = [{ rotate: `${t.rotation}rad` }, { scaleX: t.scale.x }, { scaleY: t.scale.y }]
            innerRotation = baseRot
            innerFlipX = flip
        }
    } else if (baseRot !== 0 || flip) {
        transform = [...(baseRot !== 0 ? [{ rotate: `${baseRot}rad` }] : []), ...(flip ? [{ scaleX: -1 }] : [])]
    }
    return {
        left: x + offsetX,
        top: y + offsetY,
        width: w,
        height: h,
        opacity: elementDrawnOpacity(el, override?.opacity) ?? 1,
        transform,
        innerRotation,
        ...(innerFlipX ? { innerFlipX } : {}),
        hidden: override?.visible === false,
    }
}

/**
 * Own rotation (degrees about the top-left) composes UNDER the state TRS, in
 * the raster's ctx order:
 *   stateTRS * translate(origin) * R(own)
 * The op list reads outermost-first, which is that product.
 */
export function textMemberPlacement(
    t: TextObject,
    localX: number | undefined,
    localY: number | undefined,
    offsetX: number,
    offsetY: number,
    override: MemberOverride | undefined,
): MemberPlacement {
    if (override?.affine) {
        // About the top-left, as below: the origin goes where the affine puts
        // it, the own rotation folds into the linear map.
        const x = localX ?? t.x
        const y = localY ?? t.y
        const own = rotationAbout(((t.rotation ?? 0) * Math.PI) / 180, x, y)
        const m = affineMultiply(override.affine, t.flipX ? affineMultiply(own, mirrorXAbout(x)) : own)
        const o = affineApply(m, x, y)
        const ops = affineOps(m)
        return {
            left: o.x + offsetX,
            top: o.y + offsetY,
            opacity: elementDrawnOpacity(t, override.opacity) ?? 1,
            ...(ops.length > 0 ? { transform: ops, transformOrigin: [0, 0] as [number, number] } : {}),
            innerRotation: 0,
            hidden: override.visible === false,
        }
    }
    let left = localX ?? t.x
    let top = localY ?? t.y
    let rotation = 0
    let scale = 1
    const tr = override?.transform
    if (tr) {
        const lx = (left - tr.pivot.x) * tr.scale.x
        const ly = (top - tr.pivot.y) * tr.scale.y
        const cos = Math.cos(tr.rotation)
        const sin = Math.sin(tr.rotation)
        left = lx * cos - ly * sin + tr.pivot.x + tr.translate.x
        top = lx * sin + ly * cos + tr.pivot.y + tr.translate.y
        rotation = tr.rotation
        // No independent width/height: a non-uniform scale renders its
        // VERTICAL component (what the eye reads on glyphs), as the raster
        // does.
        scale = tr.scale.y
    }
    const ops: TransformOperation[] = []
    if (rotation !== 0) ops.push({ rotate: `${rotation}rad` })
    if (scale !== 1) ops.push({ scale })
    if (t.rotation) ops.push({ rotate: `${t.rotation}deg` })
    if (t.flipX) ops.push({ scaleX: -1 })
    return {
        left: left + offsetX,
        top: top + offsetY,
        opacity: elementDrawnOpacity(t, override?.opacity) ?? 1,
        ...(ops.length > 0 ? { transform: ops, transformOrigin: [0, 0] as [number, number] } : {}),
        innerRotation: 0,
        hidden: override?.visible === false,
    }
}
