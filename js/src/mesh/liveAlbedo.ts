// The picture a Mesh node's views draw while a stroke runs
// (docs/design/3d-hand-paint-workflow.md, item 1): the Image node wired
// straight into its Material's Albedo (Image, Material, Mesh, nothing
// between). The canvas that node paints on is canvas's liveCanvasOf. With a
// node between, the live picture would skip it: nothing is live, and the
// settled output shows at pointer-up as before.

import { isSamePortId } from "../graph-model"
import type { Connection } from "../graph-model"
import { meshMaterialPort } from "./slots"

function wiredInto(nodeId: string, localPortId: string, connections: readonly Connection[]): string | undefined {
    return connections.find(c => c.toNodeId === nodeId && isSamePortId(nodeId, c.toPortId, localPortId))?.fromNodeId
}

/** The Image node wired straight into the Albedo of the Mesh node's
 *  material (slot `slot`'s, 0 the first), or null. `typeOf` answers a node's type. */
export function albedoImageNode(meshNodeId: string, typeOf: (nodeId: string) => string | undefined, connections: readonly Connection[], slot = 0): string | null {
    const material = wiredInto(meshNodeId, meshMaterialPort(slot), connections)
    if (!material || typeOf(material) !== "material") return null
    const image = wiredInto(material, "in-albedo", connections)
    return image && typeOf(image) === "image" ? image : null
}
