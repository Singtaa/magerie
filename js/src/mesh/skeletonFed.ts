// A Skeleton node's Skeleton input (as an Image node feeds
// another Image node). The wired Skeleton (a body part's, another Skeleton
// node's) becomes the node's rig and mesh by a wired Mesh node's rule
// (followMeshInput, #1449): unedited it follows, an edit holds it and the
// input waits for Take Input, the wire gone it keeps what it has. A Skeleton
// arrives as its rig plus its meshes; the node holds one mesh, so a Skeleton
// with one mesh is followed as that mesh (the rig rides in it), with several
// as their merge (each a folder, joined by joint name), held here until the
// input changes, with none as its bare rig.

import { followMeshInput, forgetMeshInput, onMeshChange } from "./meshDirectory"
import type { FedSkeleton, SkeletonFedAnswer } from "./types"

// The merge each node follows, by node id, with the input it was made from.
const merges = new Map<string, { key: string; snapshot: string; slotOf: number[][] }>()
let watching = false

function drop(nodeId: string): void {
    const held = merges.get(nodeId)
    if (!held) return
    merges.delete(nodeId)
    magerie.mesh?.releaseSnapshot(held.snapshot)
}

/** The node's run with `fed` on its Skeleton input. */
export function followSkeletonInput(nodeId: string, fed: FedSkeleton): SkeletonFedAnswer {
    if (!watching) {
        watching = true
        // A mesh gone for good takes its merge; with the document they all go.
        onMeshChange((changed, how) => {
            if (changed === "*") for (const id of [...merges.keys()]) drop(id)
            else if (how.gone) drop(changed)
        })
    }
    if (fed.meshes.length <= 1) {
        drop(nodeId)
        const one = fed.meshes[0]
        followMeshInput(nodeId, one ? one.snapshot : fed.rig, "skeleton")
        return { slotOf: one ? [one.pictures.map((_, s) => s)] : [] }
    }
    const key = fed.meshes.map(m => `${m.snapshot}:${m.pictures.join(",")}`).join("|")
    let held = merges.get(nodeId)
    if (held?.key !== key) {
        const merged = magerie.mesh!.merge(fed.meshes.map((m, i) => ({ snapshot: m.snapshot, name: `Mesh ${i + 1}`, pictures: [...m.pictures] })))
        if (!merged) return { error: magerie.mesh!.lastError() || "The Skeleton's meshes could not be merged" }
        drop(nodeId)
        held = { key, snapshot: merged.snapshot, slotOf: merged.slotOf }
        merges.set(nodeId, held)
    }
    followMeshInput(nodeId, held.snapshot, "skeleton")
    return { slotOf: held.slotOf }
}

/** The wire into the node's Skeleton input gone: it keeps its rig and mesh. */
export function forgetSkeletonInput(nodeId: string): void {
    drop(nodeId)
    forgetMeshInput(nodeId)
}
