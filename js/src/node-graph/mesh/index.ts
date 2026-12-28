// node-graph's mesh domain (docs/design/3d-mesh.md): the Mesh node's body,
// its primitive chip and the replace prompt. The engine and the directory of
// meshes are the mesh module's (js/src/mesh); the rest of node-graph reaches
// this folder through this file only.

import { registerNodeBody } from "../nodeBodyRegistry"
import { registerGraphWatcher } from "../graphWatchers"
import { MeshBody } from "./MeshNode"
import { settleWires, wearForWires } from "./meshHistory"

export { meshStep, takeMeshInput } from "./meshHistory"
export { TakeInputChip } from "./TakeInputChip"

/** The Mesh node's body, and wearing: a Mesh node wired into a Skeleton wears it
 *  in the graph's step, and a graph opened wears every wired mesh. */
export function registerMeshNodeBody(): void {
    registerNodeBody("mesh", MeshBody)
    registerGraphWatcher({ step: wearForWires, settle: settleWires })
}
