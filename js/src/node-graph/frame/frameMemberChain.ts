// Editing a member INSIDE a transformed group (#993): the board shows it
// through its group chain, and gestures measure on screen (world space), so a
// drag goes back through the inverse chain into the space its stored values
// live in (its parent group's, before that group's transform). Identity for a
// top-level member and for a group that is still a folder.

import type { GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import type { FrameStateTransform } from "../../node-types"
import { worldDeltaToLocal, worldToParentMatrix, type FrameScene, type Affine } from "../../frame-hierarchy"
import { affineInvert, affineMultiply, trsAffine, affineToPivotTRS } from "../../pipeline-core"

export interface MemberChainSources {
    nodes: readonly GraphNode[]
    paths: readonly VectorPath[]
    groups: readonly VectorGroup[]
    images: readonly FrameImageElement[]
    texts: readonly TextObject[]
}

function hasTransformedAncestor(groups: readonly VectorGroup[], parentId: string | undefined): boolean {
    for (let id = parentId, guard = 0; id && guard < 64; guard++) {
        const g = groups.find(x => x.id === id)
        if (!g) return false
        if (g.transform) return true
        id = g.parentId
    }
    return false
}

/** The member's scene when a group chain moves it; null for the identity
 *  (a top-level member, a folder-only chain with no animation). */
function chainScene(src: MemberChainSources, element: { frameId?: string; parentId?: string }): FrameScene | null {
    // A keyed group moves too, so any ancestor with a transform OR a track
    // needs the chain.
    if (!element.parentId || !element.frameId) return null
    const frame = src.nodes.find(n => n.id === element.frameId && n.type === "vectorFrame")
    if (!frame) return null
    const params = (frame.params ?? {}) as { keyframes?: { tracks?: Record<string, unknown> }; states?: unknown[] }
    const animated = !!params.states?.length || Object.keys(params.keyframes?.tracks ?? {}).length > 0
    if (!animated && !hasTransformedAncestor(src.groups, element.parentId)) return null
    return {
        frame,
        paths: src.paths.filter(p => p.frameId === frame.id),
        groups: src.groups.filter(g => g.frameId === frame.id),
        images: src.images.filter(i => i.frameId === frame.id),
        texts: src.texts.filter(t => t.frameId === frame.id),
    }
}

/** A world-space delta as the member's stored values take it. */
export function memberDeltaToStored(
    src: MemberChainSources,
    element: { id: string; frameId?: string; parentId?: string },
    dx: number,
    dy: number,
): { dx: number; dy: number } {
    const scene = chainScene(src, element)
    return scene ? worldDeltaToLocal(scene, element.id, dx, dy) : { dx, dy }
}

/** Stored world units to where the board draws them: the member's parent
 *  chain in world units. Null for the identity. */
export function memberChainDisplay(
    src: MemberChainSources,
    element: { id: string; frameId?: string; parentId?: string },
): Affine | null {
    const scene = chainScene(src, element)
    return scene ? affineInvert(worldToParentMatrix(scene, element.id)) : null
}

/** A box TRS drawn through the chain `G`: the nearest TRS of G * T. The
 *  pivot stays put, in the box's local space (the stored rect's), and the
 *  translate carries the chain. Exact unless the chain squashes across a
 *  turn (a skew). */
export function composeChain(G: Affine, T: FrameStateTransform): FrameStateTransform {
    return affineToPivotTRS(affineMultiply(G, trsAffine(T)), T.pivot).trs
}

/** The inverse: a box result `next` back in stored world units. */
export function stripChain(G: Affine, next: FrameStateTransform): FrameStateTransform {
    return composeChain(affineInvert(G), next)
}
