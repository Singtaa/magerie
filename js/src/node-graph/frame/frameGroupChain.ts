// The board's side of Frame groups as real parents (#993): fold each
// element's group chain into the one override the board already draws, so
// both lanes (React and the native playback lane), images, text, gradient
// ramps and masks follow a turning group with no code of their own. A Frame
// whose groups are all folders gets no resolver and keeps its exact path.

import { groupIndex, groupAnimationPivots, frameHasGroupTransforms, parentChainAffine, parentChainOpacity, parentChainVisible, isIdentityAffine, affineMultiply, trsAffine, affineToPivotTRS, affineApply, affineApplyVector, anchorBoxCentre, IDENTITY_AFFINE } from "../../pipeline-core"
import type { Affine } from "../../pipeline-core"
import type { VectorAnchor, VectorGroup } from "../../graph-model"
import type { FrameStateOverride } from "../../node-types"

export interface ChainedOverride {
    /** What to draw: the chain composed into the element's own override. */
    override: FrameStateOverride | undefined
    /** Set when the composed transform skews: a path bakes this Frame-local
     *  affine into its geometry (and `override.transform` is dropped); an
     *  image or text draws `override.transform`, the nearest TRS. */
    affine?: Affine
    /** True when a group moves, scales, rotates or fades the element. */
    chained?: boolean
}

type FrameBox = { x: number; y: number; width: number; height: number }

export type ChainResolver = (el: { id: string; parentId?: string }) => ChainedOverride

/** Null when no group of the Frame moves, scales, rotates or fades. */
export function makeFrameChainResolver(
    frameId: string,
    groups: readonly VectorGroup[] | undefined,
    overrides: Readonly<Record<string, FrameStateOverride>> | undefined,
): ChainResolver | null {
    const own = (groups ?? []).filter(g => g.frameId === frameId)
    if (own.length === 0) return null
    const resolved = new Map(Object.entries(overrides ?? {}))
    if (!frameHasGroupTransforms(own, resolved)) return null
    const index = groupIndex(own)
    return el => {
        const o = overrides?.[el.id]
        const parentId = el.parentId !== undefined && index.has(el.parentId) ? el.parentId : undefined
        const chain = parentChainAffine(index, parentId, resolved)
        const opacity = parentChainOpacity(index, parentId, resolved)
        const visible = parentChainVisible(index, parentId, resolved)
        if (isIdentityAffine(chain) && opacity === 1 && visible) return { override: o }
        const m = o?.transform ? affineMultiply(chain, trsAffine(o.transform)) : chain
        const { trs, exact } = affineToPivotTRS(m, o?.transform?.pivot ?? { x: 0, y: 0 })
        const override: FrameStateOverride = {
            ...o,
            transform: trs,
            opacity: (o?.opacity ?? 1) * opacity,
            visible: o?.visible !== false && visible,
        }
        return exact ? { override, chained: true } : { override, affine: m, chained: true }
    }
}

/**
 * A path's rest rotation (VectorPath.rotation) composed UNDER what the chain
 * resolved for it, so the turn joins the one override the board draws: a TRS
 * while it stays one (a gradient's wrapper turns with it), else the affine
 * baked into the geometry. `origin` is the override's space: the Frame's
 * corner, or (0, 0) for world-space items.
 */
export function withRestRotation(
    co: ChainedOverride,
    path: { rotation?: number; anchors: readonly { x: number; y: number }[] },
    origin: { x: number; y: number },
): ChainedOverride {
    if (!path.rotation) return co
    const c = anchorBoxCentre(path.anchors)
    const pivot = { x: c.x - origin.x, y: c.y - origin.y }
    const rest = trsAffine({ pivot, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: path.rotation })
    const o = co.override
    const above = co.affine ?? (o?.transform ? trsAffine(o.transform) : IDENTITY_AFFINE)
    const m = affineMultiply(above, rest)
    const { trs, exact } = affineToPivotTRS(m, o?.transform?.pivot ?? pivot)
    const override: FrameStateOverride = { ...o, transform: trs }
    return exact ? { ...co, override, affine: undefined } : { ...co, override, affine: m }
}

/** A Frame-local affine applied to anchors (handles are vectors). */
export function affineAnchors(anchors: readonly VectorAnchor[], m: Affine): VectorAnchor[] {
    return anchors.map(a => {
        const p = affineApply(m, a.x, a.y)
        const i = affineApplyVector(m, a.inDx, a.inDy)
        const o = affineApplyVector(m, a.outDx, a.outDy)
        return { ...a, x: p.x, y: p.y, inDx: i.x, inDy: i.y, outDx: o.x, outDy: o.y }
    })
}

/**
 * What a resolve needs to animate a Frame's groups: their ids (kept out of
 * the States stagger) and the pivot each turns about, filling in for a track
 * with no stored pivot: the rest pivot where the rest transform put it, or
 * the bounds centre of the members under the group.
 */
export function frameGroupResolveInputs(
    frameId: string,
    groups: readonly VectorGroup[] | undefined,
    members: ReadonlyArray<{ id?: string; bounds?: FrameBox; image?: { rect: FrameBox } }>,
    parentOf: ReadonlyMap<string, string | undefined>,
): { groupIds: string[]; pivots: Map<string, { x: number; y: number }> } {
    const own = (groups ?? []).filter(g => g.frameId === frameId)
    if (own.length === 0) return { groupIds: [], pivots: new Map() }
    const pivots = groupAnimationPivots(own, members.map(m => ({ parentId: m.id ? parentOf.get(m.id) : undefined, bounds: m.bounds ?? m.image?.rect })))
    return { groupIds: own.map(g => g.id), pivots }
}
