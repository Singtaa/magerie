// A Skeleton node's live pose (src/core/mesh/anim/LivePose.h): the pose the
// rig shows now, set by whoever poses it (Animate, an IK drag). Every view
// of a body wearing that node skins with it: the 3D editor and the Scene
// read it natively each frame; the board preview redraws on onLivePose.
// Not saved, not undone.

import { skeletonForNode } from "./meshDirectory"

const listeners = new Set<(skeletonNodeId: string) => void>()

/** Sets the Skeleton node's live pose: each joint's world matrix, 16
 *  numbers a joint (column-major, poseLayers' `joints` shape) in its rig's
 *  joint order; null back to rest. False when it does not fit the rig. */
export function setLivePose(skeletonNodeId: string, world: ArrayLike<number> | null): boolean {
    const id = skeletonForNode(skeletonNodeId)
    if (id === null || !magerie.mesh!.setLivePose(id, skeletonNodeId, world)) return false
    for (const fn of listeners) fn(skeletonNodeId)
    return true
}

/** Calls `fn` with the Skeleton node id after each setLivePose. Returns
 *  the unsubscribe. */
export function onLivePose(fn: (skeletonNodeId: string) => void): () => void {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
}
