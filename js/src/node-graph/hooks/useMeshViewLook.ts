// A Mesh node's look (mesh's viewLook) as React state, for the node's
// preview and the 3D editor's views.

import { useCallback, useSyncExternalStore } from "react"
import { meshViewLook, onMeshViewLook } from "../../mesh"
import type { MeshViewLook } from "../../mesh"

/** The node's look, re-rendering the caller when it changes. */
export function useMeshViewLook(nodeId: string): MeshViewLook {
    const subscribe = useCallback((changed: () => void) => onMeshViewLook(id => { if (id === nodeId) changed() }), [nodeId])
    const get = useCallback(() => meshViewLook(nodeId), [nodeId])
    return useSyncExternalStore(subscribe, get)
}
