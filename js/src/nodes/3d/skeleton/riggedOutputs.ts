// The two outputs of a node that holds bones and a mesh that wears them
// (docs/design/3d-skeleton-mesh-ports.md section 1): the Skeleton node and
// the body parts. Mesh is the mesh, weights in it; Skeleton is the bones and
// the meshes that wear them, one object in a Scene. One place, so each such
// node gets the same ports and the same references.

import type { PortDefinition } from "../../types"
import type { PortOutput } from "../../../pipeline"

export const MESH_OUTPUT: PortDefinition = { id: "out-mesh", name: "Mesh", type: "mesh" }
export const SKELETON_OUTPUT: PortDefinition = { id: "out-skeleton", name: "Skeleton", type: "skeleton" }

/** A rigged part's outputs, Mesh first (its main product). */
export const RIGGED_OUTPUTS: PortDefinition[] = [MESH_OUTPUT, SKELETON_OUTPUT]

/** Both outputs of one rigged mesh: `snapshot` (one reference, which the
 *  Mesh output takes) and, holding references of its own, the Skeleton
 *  output with that mesh as its one wearer. `bytes` is the mesh's size. */
export function riggedOutputs(snapshot: string, bytes: number): PortOutput[] {
    const mesh: PortOutput = { portId: MESH_OUTPUT.id, output: { type: "mesh", handle: snapshot, bytes } }
    const engine = magerie.mesh
    if (!engine || !engine.retainSnapshot(snapshot)) return [mesh, { portId: SKELETON_OUTPUT.id, output: { type: "empty" } }]
    if (!engine.retainSnapshot(snapshot)) {
        engine.releaseSnapshot(snapshot)
        return [mesh, { portId: SKELETON_OUTPUT.id, output: { type: "empty" } }]
    }
    return [mesh, { portId: SKELETON_OUTPUT.id, output: { type: "skeleton", handle: snapshot, bytes, meshes: [{ handle: snapshot, albedos: [] }] } }]
}

/** Both outputs empty, or both the same error: a rigged node that could not build. */
export function riggedFailure(output: { type: "empty" } | { type: "error"; message: string }): PortOutput[] {
    return [{ portId: MESH_OUTPUT.id, output }, { portId: SKELETON_OUTPUT.id, output }]
}
