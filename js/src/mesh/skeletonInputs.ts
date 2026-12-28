// The Skeleton node's Mesh inputs (docs/design/3d-skeleton-wiring.md): the
// Mesh nodes that wear it wire in, in-mesh-1 to in-mesh-16, one spare
// showing past the highest wired, as the Scene's Objects do.

import { growingInputsChange } from "../graph-model"

/** The most Mesh nodes one Skeleton takes by wire. */
export const SKELETON_MAX_MESHES = 16

/** Mesh n's input (1-based). */
export function skeletonMeshPort(n: number): string {
    return `in-mesh-${n}`
}

/** The Skeleton node's `meshes` param for its wires: one past the highest
 *  wired input, undefined for the lone first. Null when the param already
 *  says so. */
export function skeletonMeshesChange(
    params: { meshes?: number } | undefined,
    connections: ReadonlyArray<{ toNodeId: string; toPortId: string }>,
    nodeId: string,
): { value: number | undefined } | null {
    return growingInputsChange(params?.meshes, connections, nodeId, { param: "meshes", prefix: "in-mesh-", max: SKELETON_MAX_MESHES })
}
